"""Receipts that wait until someone adds them or throws them away.

Every receipt Speis reads for a household waits here: one read in the app, mailed, or sent by
the shortcut. Adding it takes it off the list through the `take_receipt` command, so it is added
once; throwing it away deletes it. Each step logs one `waiting_receipt` record without lines,
prices or store, so the log drain can count how many were saved, opened, added or thrown away.

A photo that was read incompletely waits with its receipt, so that whoever opens it, on any
device, can find what is missing. A photo and the places of the lines on it are saved and replaced
together, and both go when the receipt goes. Undoing an add brings back only the receipt.
"""

import hashlib
import logging
from collections.abc import Sequence
from datetime import datetime, timedelta
from typing import Literal, NamedTuple, Protocol
from uuid import UUID

import msgspec
from msgspec import Struct
from sqlalchemy import and_, delete, false, func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import WaitingReceipt, WaitingReceiptPhoto
from speis.households.service import lock_household
from speis.receipts.lines import AmountMissing, ItemsMissing
from speis.receipts.locate import PhotoBox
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
    # Whether the photos it waits with, if any, are the ones uploaded now.
    same_photos: bool = True


class PhotoPage(NamedTuple):
    """A JPEG to keep, and where each line of the receipt is on it."""

    content: bytes
    boxes: list[list[PhotoBox]]


class WaitingReceiptSource(Protocol):
    @property
    def store(self) -> str: ...

    @property
    def lines(self) -> Sequence[Struct]: ...

    @property
    def missing(self) -> ItemsMissing | AmountMissing | None: ...

    @property
    def total_cents(self) -> int | None: ...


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
    return WaitingReceipt(
        household_id=household_id,
        store=receipt.store,
        lines=lines,
        missing=missing,
        total_cents=receipt.total_cents,
        capture_id=capture_id,
        upload_digest=upload,
        content_digest=hashlib.sha256(
            msgspec.json.encode([receipt.store, lines, missing])
        ).digest(),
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
    same lines read within REPEAT_WINDOW. Then its photos give way to these. Arrivals of one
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
        row = repeat
    same_upload = upload is not None and row.upload_digest == upload
    if photos and (repeat is None or not same_upload):
        await _replace_photos(db, row.id, photos)
        # The same photo again has to find the boxes that belong to it.
        row.upload_digest = upload
        same_upload = True
    step: Step = "saved" if repeat is None else "repeated"
    log_step(step, household_id, row.id, via=via, lines=len(row.lines))
    return Kept(row, new=repeat is None, same_photos=same_upload)


async def _replace_photos(db: AsyncSession, receipt_id: UUID, photos: Sequence[PhotoPage]) -> None:
    await db.execute(
        delete(WaitingReceiptPhoto).where(WaitingReceiptPhoto.receipt_id == receipt_id)
    )
    db.add_all(
        WaitingReceiptPhoto(
            receipt_id=receipt_id,
            page=page,
            content=photo.content,
            boxes=[msgspec.to_builtins([box.corners for box in line]) for line in photo.boxes],
        )
        for page, photo in enumerate(photos)
    )
    await db.flush()


async def take_waiting(
    db: AsyncSession, household_id: UUID, receipt_id: UUID
) -> WaitingBefore | None:
    """Takes the receipt off the list, and answers it as it was. None when it is no longer there."""
    fields = [getattr(WaitingReceipt, field) for field in WaitingBefore.__struct_fields__]
    taken = (
        await db.execute(
            delete(WaitingReceipt)
            .where(WaitingReceipt.id == receipt_id, WaitingReceipt.household_id == household_id)
            .returning(*fields)
        )
    ).one_or_none()
    return None if taken is None else WaitingBefore(**taken._asdict())


async def untake_waiting(db: AsyncSession, household_id: UUID, before: WaitingBefore) -> None:
    """Puts a taken receipt back on the list, as it was."""
    await db.execute(
        insert(WaitingReceipt)
        .values(household_id=household_id, **msgspec.structs.asdict(before))
        .on_conflict_do_nothing()
    )
