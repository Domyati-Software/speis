"""Receipts that wait until someone adds them or throws them away.

Every receipt Speis reads for a household waits here: one read in the app, mailed, or sent by
the shortcut. Adding it takes it off the list through the `take_receipt` command, so it is added
once; throwing it away deletes it. Each step logs one `waiting_receipt` record without lines,
prices or store, so the log drain can count how many were saved, opened, added or thrown away.

A photo that was read incompletely waits with its receipt, so that whoever opens it, on any
device, can check items and prices. After an add only undo can bring it back, for 24 hours.
"""

import hashlib
import logging
from collections.abc import Sequence
from datetime import date, datetime, timedelta
from typing import Annotated, Any, Literal, NamedTuple, Protocol
from uuid import UUID

import msgspec
from msgspec import Meta, Struct
from sqlalchemy import and_, delete, false, func, or_, select, true
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import WaitingReceipt
from speis.domain import DateKind, LocationKind, LocationName, Variant
from speis.households.service import lock_household
from speis.receipts.lines import AmountMissing, ItemsMissing, PriceNote, ReceiptLine
from speis.receipts.waiting_photos import PhotoPage, keep_for_undo, replace_photos, restore_photos
from speis.stock.apply import MAX_UNIT_PRICE_CENTS, Units
from speis.stock.commands import ReceiptText
from speis.stock.state import WaitingBefore

logger = logging.getLogger(__name__)

# The same lines read again this soon are the same receipt uploaded twice, such as a second
# photo of it. Two purchases that print exactly the same lines are rarely this close.
REPEAT_WINDOW = timedelta(hours=1)

Via = Literal["pdf", "photo", "mail", "shortcut", "park"]
Step = Literal["saved", "repeated", "opened", "added", "undone", "thrown_away", "gone"]


class WaitingReceiptSummary(Struct):
    id: UUID
    store: str
    received_at: datetime
    lines: int


class Kept(NamedTuple):
    receipt: WaitingReceipt
    # False when the receipt already waited, so nobody hears of it twice.
    new: bool


class ReviewEdits(Struct, omit_defaults=True):
    """Only explicit choices travel. The destination still matches the printed line itself."""

    choice: Literal["food", "not_food", "needs_food"] | None = None
    food_id: UUID | None = None
    checked: bool | None = None
    units_changed: bool = False
    variant: Variant | None = None
    pack_size: Annotated[int, Meta(ge=1, le=99)] | None = None
    location_kind: LocationKind | None = None
    location_name: LocationName | None = None
    date_kind: DateKind | None = None
    expires_on: date | None = None
    barcode: Annotated[str, Meta(max_length=32)] | None = None


PrintedName = Annotated[str, Meta(min_length=1, max_length=500)]
UnitPriceCents = Annotated[int, Meta(ge=1, le=MAX_UNIT_PRICE_CENTS)]


class ParkReceiptLine(Struct, frozen=True):
    text: ReceiptText | None
    name: PrintedName
    units: Units
    unit_price_cents: UnitPriceCents | None = None
    edits: ReviewEdits | None = None
    # An item the member added by hand. These follow the lines that were read.
    manual: bool = False


class WaitingReceiptSource(Protocol):
    @property
    def store(self) -> str: ...

    @property
    def lines(self) -> Sequence[Struct]: ...

    @property
    def missing(self) -> ItemsMissing | AmountMissing | None: ...

    @property
    def total_cents(self) -> int | None: ...

    @property
    def price_note(self) -> PriceNote | None: ...


def log_step(step: Step, household_id: UUID, receipt_id: UUID, **fields: object) -> None:
    logger.info(
        "Waiting receipt %s",
        step,
        extra={
            "waiting_receipt": step,
            "household_id": household_id,
            "receipt_id": receipt_id,
            **fields,
        },
    )


def upload_digest(parts: Sequence[bytes]) -> bytes:
    """The uploaded file, or the photos in order."""
    digest = hashlib.sha256()
    for part in parts:
        digest.update(len(part).to_bytes(8, "big"))
        digest.update(part)
    return digest.digest()


def waiting_receipt(
    household_id: UUID,
    receipt: WaitingReceiptSource,
    capture_id: UUID | None = None,
    upload: bytes | None = None,
) -> WaitingReceipt:
    lines = msgspec.to_builtins(receipt.lines)
    missing = msgspec.to_builtins(receipt.missing)
    note = msgspec.to_builtins(receipt.price_note)
    fingerprint = [receipt.store, lines, missing]
    if note:
        fingerprint.append(note)
    return WaitingReceipt(
        household_id=household_id,
        store=receipt.store,
        lines=lines,
        missing=missing,
        price_note=note,
        total_cents=receipt.total_cents,
        capture_id=capture_id,
        upload_digest=upload,
        content_digest=hashlib.sha256(msgspec.json.encode(fingerprint)).digest(),
    )


def summary(receipt: WaitingReceipt) -> WaitingReceiptSummary:
    return WaitingReceiptSummary(receipt.id, receipt.store, receipt.received_at, len(receipt.lines))


async def waiting_upload(
    db: AsyncSession, household_id: UUID, upload: bytes
) -> WaitingReceipt | None:
    """The receipt still waiting from this very upload, so a retry need not read it again."""
    return await db.scalar(
        select(WaitingReceipt)
        .where(WaitingReceipt.household_id == household_id, WaitingReceipt.upload_digest == upload)
        .order_by(WaitingReceipt.received_at.desc())
        .limit(1)
    )


async def keep_waiting(
    db: AsyncSession,
    household_id: UUID,
    receipt: WaitingReceiptSource,
    *,
    via: Via,
    capture_id: UUID | None = None,
    upload: bytes | None = None,
    photos: Sequence[PhotoPage] = (),
) -> Kept:
    """Saves the receipt to wait, or finds it already waiting from the same upload, or with the
    same lines read within REPEAT_WINDOW. Two totals that differ are two receipts, and one that
    waits without a total takes this one. Then its photos give way to these. Arrivals of one
    household take turns, so two at once cannot both miss each other."""
    row = waiting_receipt(household_id, receipt, capture_id, upload)
    await lock_household(db, household_id, resource="waiting-receipts")
    repeat = await db.scalar(
        select(WaitingReceipt)
        .where(
            WaitingReceipt.household_id == household_id,
            or_(
                WaitingReceipt.upload_digest == upload if upload is not None else false(),
                and_(
                    WaitingReceipt.content_digest == row.content_digest,
                    WaitingReceipt.received_at > func.now() - REPEAT_WINDOW,
                    or_(
                        WaitingReceipt.total_cents.is_(None),
                        WaitingReceipt.total_cents == row.total_cents,
                    )
                    if row.total_cents is not None
                    else true(),
                ),
            ),
        )
        .order_by(WaitingReceipt.received_at.desc())
        .limit(1)
    )
    if repeat is None:
        db.add(row)
        await db.flush()
    else:
        if repeat.total_cents is None:
            repeat.total_cents = row.total_cents
        row = repeat
    if photos and (repeat is None or row.upload_digest != upload):
        # The places on a photo are shown to its own upload only.
        row.upload_digest = upload
        await replace_photos(db, row.id, photos)
    step: Step = "saved" if repeat is None else "repeated"
    log_step(step, household_id, row.id, via=via, lines=len(row.lines))
    return Kept(row, new=repeat is None)


class ReceiptChanged(Exception):
    """The review shows other lines than the receipt has by now."""


def reviewed_lines(
    saved: Sequence[dict[str, Any]],
    sent: Sequence[ParkReceiptLine],
    opened: list[str | ParkReceiptLine] | None,
) -> list[dict[str, Any]]:
    """The saved lines with what a review made of them. The lines that were read stay, with the
    parser's own fields. The items added by hand are replaced by the review's, as long as it was
    `opened` with the ones that are saved. An app from before it sent their names knows of no items
    by hand, so it has to send every saved line."""
    read, added = list(sent), []
    if opened is not None:
        manual = [line for line in saved if line.get("manual")]
        # Installed versions sent just the names. Compare all fields on newer reviews.
        if all(isinstance(item, str) for item in opened):
            same = opened == [line["name"] for line in manual]
        else:
            same = opened == msgspec.convert(manual, list[ParkReceiptLine])
        if not same:
            raise ReceiptChanged
        saved = [line for line in saved if not line.get("manual")]
        read = [line for line in sent if not line.manual]
        added = [line for line in sent if line.manual]
    if [(line.text, line.name) for line in read] != [(old["text"], old["name"]) for old in saved]:
        raise ReceiptChanged
    return [
        {
            **old,
            **msgspec.to_builtins(line),
            "manual": old.get("manual", False),
            "unit_price_cents": line.unit_price_cents or old.get("unit_price_cents"),
            "line_price_cents": msgspec.convert(old, ReceiptLine).amount_cents,
        }
        for old, line in zip(saved, read, strict=True)
    ] + msgspec.to_builtins(added)


async def take_waiting(
    db: AsyncSession, household_id: UUID, receipt_id: UUID, take_id: UUID | None = None
) -> WaitingBefore | None:
    """Takes the receipt off the list, and answers it as it was. None when it is no longer there."""
    if take_id is not None:
        await keep_for_undo(db, household_id, receipt_id, take_id)
    fields = [getattr(WaitingReceipt, field) for field in WaitingBefore.__struct_fields__]
    taken = (
        await db.execute(
            delete(WaitingReceipt)
            .where(WaitingReceipt.id == receipt_id, WaitingReceipt.household_id == household_id)
            .returning(*fields)
        )
    ).one_or_none()
    return None if taken is None else WaitingBefore(**taken._asdict())


async def untake_waiting(
    db: AsyncSession, household_id: UUID, before: WaitingBefore, take_id: UUID
) -> None:
    """Puts a taken receipt back on the list, as it was."""
    restored = await db.scalar(
        insert(WaitingReceipt)
        .values(household_id=household_id, **msgspec.structs.asdict(before))
        .on_conflict_do_nothing()
        .returning(WaitingReceipt.id)
    )
    if restored is not None:
        await restore_photos(db, household_id, restored, take_id)
