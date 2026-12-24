from collections.abc import Awaitable, Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from functools import partial
from math import ceil, inf
from typing import Annotated, Any, Literal, NamedTuple
from uuid import UUID

import anyio
import anyio.to_process
import msgspec
from litestar import Controller, Request, delete, get, post, put
from litestar.datastructures import State, UploadFile
from litestar.di import NamedDependency
from litestar.enums import RequestEncodingType
from litestar.exceptions import (
    ClientException,
    HTTPException,
    NotFoundException,
    ServiceUnavailableException,
)
from litestar.params import Body, FromPath, FromQuery, JSONBody, SkipValidation
from msgspec import Meta, Struct
from sqlalchemy import delete as sql_delete
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.analytics import Analytics, capture_receipt_imported
from speis.barcodes.resolution import Known, Resolution, Suggested, Unknown
from speis.barcodes.rules import SUGGESTIONS
from speis.db.models import (
    EventRow,
    FailedReceiptMail,
    Membership,
    ReceiptAlias,
    User,
    WaitingReceipt,
)
from speis.domain import DateKind, LocationKind, LocationName, Variant
from speis.foods.catalog import built_in_food_id, catalog_food_ids
from speis.foods.product_names import receipt_match, ruled_out
from speis.foods.terms import search_foods
from speis.foods.till import COUNTER_FOODS
from speis.households.service import lock_member_household
from speis.receipts import collect
from speis.receipts.collect import Collector, OcrRead, ReviewIn, ocr_read, pdf_read
from speis.receipts.identify import NewFoodAnswer, NotCovered
from speis.receipts.identifying import (
    Answer,
    FoodAnswer,
    Identifier,
    identify_lines,
    stored_answers,
)
from speis.receipts.lines import (
    MAX_SEARCH_KEYS,
    AmountMissing,
    ItemsMissing,
    NotAReceipt,
    NotGrocery,
    ParsedReceipt,
    fits_search_budget,
)
from speis.receipts.pdf import NotAPdf, PdfContent, pdf_content, pdf_texts
from speis.receipts.photo import OCR_LIMITER, NotAnImage, Photo, TooLarge, photo_read
from speis.receipts.relevance import Channel, admit
from speis.receipts.stores import (
    OTHER,
    ReceiptTooLarge,
    StoreReceipt,
    read_text,
)
from speis.receipts.waiting import (
    Kept,
    WaitingReceiptSummary,
    keep_waiting,
    log_step,
    summary,
    take_waiting,
    upload_digest,
    waiting_upload,
)
from speis.receipts.worker import WorkerUnavailable, WorkTime, run_timed
from speis.receipts.zugferd import parse_zugferd_attachments
from speis.stock.apply import MAX_UNIT_PRICE_CENTS, Units
from speis.stock.commands import ReceiptText, StoreKey

KEEP_WAITING = timedelta(days=14)
MAX_BYTES = 2 * 1024 * 1024
# Counts from when a worker process begins the read. A normal receipt takes milliseconds.
READ_SECONDS = 10
# The phone sends each image shrunk to 2000 px as JPEG, well under 1 MB: a photo, or the
# screenshots of a receipt that a store app shows only on screen, 3 to 5 of them.
MAX_PHOTO_BYTES = 16 * 1024 * 1024
MAX_IMAGES = 8
# OCR of an upright image takes about 2 s on one core, and one taken sideways or upside down
# is read up to three times.
OCR_SECONDS = 90
# An upload is answered this long after it began, whatever a model still says about its lines.
# Cloudflare ends the request after 100 s.
ANSWER_SECONDS = 98
# Not the receipt's fault, so the phone says to try again.
READER_UNAVAILABLE = "receipt_reader_unavailable"


@dataclass
class ReceiptUpload:
    file: UploadFile


@dataclass
class PhotoUpload:
    """Every image in one `file` field, in the order the user picked them."""

    file: list[UploadFile]


class NotFood(Struct, tag="not_food"):
    """The household marked this line as not food."""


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


class ReceiptItem(Struct):
    """`text` is the key to link, `name` what the receipt printed. A line without a key, such as
    a category of counter goods, can have a suggestion but never a saved link."""

    text: str | None
    name: str
    units: int
    match: Resolution | NotFood
    unit_price_cents: int | None = None
    edits: ReviewEdits | msgspec.UnsetType = msgspec.UNSET


class RecentAdd(Struct):
    food_id: UUID
    variant: str | None
    units: int
    added_at: datetime
    added_by: str


class MailFailure(Struct):
    id: UUID
    reason: str
    received_at: datetime


class Receipt(Struct):
    """`missing` says what the receipt itself shows was not read. `store` is the key of the store
    that printed it: rewe, aldi, ..., or `other` for a store without rules of its own."""

    items: list[ReceiptItem]
    missing: ItemsMissing | AmountMissing | None
    store: str
    # The photo's capture when receipt collection kept it: send the review there once added.
    capture_id: UUID | None = None
    recent_adds: list[RecentAdd] | None = None
    # The waiting receipt it is saved as. Adding it takes it off the list with `take_receipt`.
    waiting_id: UUID | None = None


class ReceiptLink(Struct):
    """What a receipt line is for this household: `food_id` None means not food. `name` is the
    line as printed, None for an Aldi article number with no name known, and `store` where, as
    last linked. `linked_by` is None for a member who is
    gone. `picked` is false when the member kept the food Speis guessed."""

    text: str
    name: str | None
    store: str | None
    food_id: UUID | None
    variant: str | None
    linked_by: UUID | None
    linked_at: datetime
    picked: bool


type ReadUpload = Callable[[], Awaitable[tuple[StoreReceipt, UUID | None]]]
type UploadKind = Literal["pdf", "photo"]


class ScannedReceipt(Exception):
    pass


def _parse_pdf_job(content: bytes, plain_text: str, channel: Channel) -> OcrRead:
    first: OcrRead | None = None
    for candidate in pdf_texts(content, plain=plain_text):
        parsed = pdf_read(candidate, channel=channel)
        if first is None:
            first = parsed
        if parsed.receipt is not None or parsed.error in (
            "not_a_grocery_receipt",
            "receipt_too_large",
            "scanned_receipt",
        ):
            return parsed
        if parsed.error != "unsupported_receipt":
            return first
    return first if first is not None else OcrRead(plain_text, None, "unsupported_receipt")


def _photo_job(images: list[bytes]) -> StoreReceipt:
    scanned = photo_read(images)
    return read_text(scanned.text, "photo", rows=scanned.rows)


def _capture_job(images: list[bytes]) -> OcrRead:
    """Collection needs both bounded OCR text and the store parser's result."""
    scanned = photo_read(images)
    return ocr_read(scanned.text, rows=scanned.rows)


def _refusal(code: str | None, *, default: str) -> HTTPException:
    detail = code or default
    if detail == READER_UNAVAILABLE:
        return ServiceUnavailableException(detail)
    return ClientException(detail, status_code=413 if detail == "receipt_too_large" else 422)


PrintedName = Annotated[str, Meta(min_length=1, max_length=500)]
UnitPriceCents = Annotated[int, Meta(ge=1, le=MAX_UNIT_PRICE_CENTS)]


class ParkReceiptLine(Struct, frozen=True):
    text: ReceiptText | None
    name: PrintedName
    units: Units
    unit_price_cents: UnitPriceCents | None = None
    edits: ReviewEdits | None = None


class MoveReceipt(Struct):
    destination_id: UUID
    lines: list[ParkReceiptLine] | None = None


class ParkReceipt(Struct):
    store: StoreKey
    lines: list[ParkReceiptLine]
    missing: ItemsMissing | AmountMissing | None = None
    capture_id: UUID | None = None


@contextmanager
def _job_errors() -> Iterator[None]:
    """Turns what a worker job raises into the route's answer."""
    try:
        yield
    except ScannedReceipt as error:
        raise ClientException("scanned_receipt", status_code=422) from error
    except NotGrocery as error:
        raise ClientException("not_a_grocery_receipt", status_code=422) from error
    except NotAReceipt as error:
        raise ClientException("unsupported_receipt", status_code=422) from error
    except NotAPdf as error:
        raise ClientException("not_a_pdf", status_code=422) from error
    except NotAnImage as error:
        raise ClientException("not_an_image", status_code=422) from error
    except (TooLarge, ReceiptTooLarge, TimeoutError) as error:
        raise ClientException("receipt_too_large", status_code=413) from error
    except WorkerUnavailable as error:
        raise ServiceUnavailableException(READER_UNAVAILABLE) from error


async def in_worker[T](
    job: Callable[[], T],
    seconds: float,
    limiter: anyio.CapacityLimiter | None = None,
) -> T:
    """Bound the whole job, including capacity wait and the worker's start."""
    with _job_errors(), anyio.fail_after(seconds):
        return await anyio.to_process.run_sync(job, cancellable=True, limiter=limiter)


async def read_pdf_content(content: bytes, time: WorkTime) -> PdfContent:
    """The receipt's text and embedded XML attachments."""
    with _job_errors():
        return await run_timed(partial(pdf_content, content), time)


def _checked_zugferd(extracted: PdfContent, *, channel: Channel) -> StoreReceipt | None:
    receipt = parse_zugferd_attachments(extracted.xml_attachments)
    if receipt is None:
        return None
    if not fits_search_budget(receipt):
        raise ClientException("receipt_too_large", status_code=413)
    if receipt.store == OTHER:
        try:
            admit(receipt, extracted.text, channel=channel)
        except NotGrocery as error:
            raise ClientException("not_a_grocery_receipt", status_code=422) from error
    return receipt


async def _read_local_pdf(
    content: bytes,
    plain_text: str,
    *,
    kind: Channel,
    time: WorkTime,
) -> OcrRead:
    try:
        with _job_errors():
            return await run_timed(partial(_parse_pdf_job, content, plain_text, kind), time)
    except HTTPException as error:
        return OcrRead(plain_text, None, error.detail)


async def read_pdf_receipt(
    content: bytes,
    household_id: UUID,
    collector: Collector | None,
    *,
    kind: Channel,
    deadline: float | None = None,
) -> tuple[StoreReceipt, UUID | None]:
    """Read a PDF receipt locally, or concurrently with configured models when collection is on.
    Embedded ZUGFeRD XML with line items is structured, so it returns directly without visual or
    model parsing, while `other` sellers still pass the grocery relevance gate."""
    time = WorkTime(READ_SECONDS)
    extracted = await read_pdf_content(content, time)
    if (zugferd := _checked_zugferd(extracted, channel=kind)) is not None:
        return zugferd, None

    async def read_local() -> OcrRead:
        return await _read_local_pdf(content, extracted.text, kind=kind, time=time)

    if collector is None:
        ours = await read_local()
        if ours.receipt is not None:
            return ours.receipt, None
        raise _refusal(ours.error, default="unsupported_receipt")
    result = await collector.collect_pdf(
        household_id, content, read_local, kind=kind, deadline=deadline
    )
    if result.receipt is None:
        raise _refusal(result.error, default="unsupported_receipt")
    return result.receipt, result.capture_id


def check_photo(images: list[bytes]) -> list[Photo]:
    """Refuses too many images, or one that is no image or has more pixels than a phone photo,
    from their headers alone."""
    if len(images) > MAX_IMAGES:
        raise ClientException("receipt_too_large", status_code=413)
    try:
        return [Photo.checked(content) for content in images]
    except NotAnImage as error:
        raise ClientException("not_an_image", status_code=422) from error
    except TooLarge as error:
        raise ClientException("receipt_too_large", status_code=413) from error


async def read_ours(images: list[bytes]) -> OcrRead:
    try:
        return await in_worker(partial(_capture_job, images), OCR_SECONDS, OCR_LIMITER)
    except ClientException as error:
        return OcrRead("", None, error.detail)


async def _read_photo_receipt(
    images: list[bytes],
    household_id: UUID,
    collector: Collector | None,
    *,
    deadline: float,
) -> tuple[StoreReceipt, UUID | None]:
    checked = check_photo(images)
    if collector:
        result = await collector.collect(
            household_id, checked, partial(read_ours, images), deadline=deadline
        )
        if result.receipt is None:
            raise _refusal(result.error, default="unreadable_photo")
        return result.receipt, result.capture_id
    return await in_worker(partial(_photo_job, images), OCR_SECONDS, OCR_LIMITER), None


async def _open(
    db: AsyncSession,
    waiting: WaitingReceipt,
    identifier: Identifier | None,
    *,
    deadline: float = inf,
) -> Receipt:
    """The waiting receipt's items like a fresh read, matched now, so links made since it was
    saved count."""
    parsed = msgspec.convert({"lines": waiting.lines, "missing": waiting.missing}, ParsedReceipt)
    # Matching may commit, which expires `waiting`.
    capture_id, waiting_id, waiting_lines = waiting.capture_id, waiting.id, list(waiting.lines)
    receipt = await match_receipt(
        db, waiting.household_id, parsed, waiting.store, identifier, deadline=deadline
    )
    for item, line in zip(receipt.items, waiting_lines, strict=True):
        if line.get("edits") is not None:
            item.edits = msgspec.convert(line["edits"], ReviewEdits)
    receipt.capture_id = capture_id
    receipt.waiting_id = waiting_id
    return receipt


async def _read_and_keep(
    db: AsyncSession,
    household_id: UUID,
    parts: list[bytes],
    read: ReadUpload,
    *,
    via: UploadKind,
) -> Kept | Receipt:
    """Reads an upload and keeps the receipt waiting in the same request, so it survives a
    client that is gone before the answer arrives. An upload that still waits is not read
    again. A receipt without lines is not kept and comes back as the empty answer."""
    upload = upload_digest(parts)
    if (waiting := await waiting_upload(db, household_id, upload)) is not None:
        log_step("repeated", household_id, waiting.id, via=via, lines=len(waiting.lines))
        return Kept(waiting, new=False)
    receipt, capture_id = await read()
    if not receipt.lines:
        return Receipt([], receipt.missing, receipt.store, capture_id)
    return await keep_waiting(
        db, household_id, receipt, via=via, capture_id=capture_id, upload=upload
    )


async def _answer_upload(
    db: AsyncSession,
    household_id: UUID,
    parts: list[bytes],
    read: ReadUpload,
    *,
    via: UploadKind,
    save: bool,
    user_id: UUID,
    analytics: Analytics,
    identifier: Identifier | None,
    deadline: float,
) -> Receipt:
    """The upload's items by `deadline`, answered with `save` from the receipt that waits, new or
    not. A receipt that waited already does not count as imported again."""
    if save:
        kept = await _read_and_keep(db, household_id, parts, read, via=via)
        if isinstance(kept, Receipt):
            return kept
        answer, new = await _open(db, kept.receipt, identifier, deadline=deadline), kept.new
    else:
        receipt, capture_id = await read()
        answer = await match_receipt(
            db, household_id, receipt, receipt.store, identifier, deadline=deadline
        )
        answer.capture_id = capture_id
        new = True
    if new:
        capture_receipt_imported(
            analytics,
            user_id,
            household_id,
            kind=via,
            store=answer.store,
            item_count=len(answer.items),
        )
    return answer


class ReceiptsController(Controller):
    path = "/receipts"

    @post("", status_code=200, request_max_body_size=MAX_BYTES)
    async def read(
        self,
        household_id: FromPath[UUID],
        data: Annotated[ReceiptUpload, Body(media_type=RequestEncodingType.MULTI_PART)],
        request: Request[User, Any, State],
        db_session: NamedDependency[AsyncSession],
        collector: NamedDependency[SkipValidation[Collector | None]],
        analytics: NamedDependency[SkipValidation[Analytics]],
        identifier: NamedDependency[SkipValidation[Identifier | None]],
        save: FromQuery[bool] = False,
    ) -> Receipt:
        """The receipt's items, each with the food it most likely is. With `save`, a receipt
        with lines also waits for review as `waiting_id`, and the same file again finds it.
        A body over 2 MB answers 413 before it is read, and so does a PDF with more pages or
        distinct lines than a receipt, or one that takes too long to read."""
        began = anyio.current_time()
        deadline = began + collect.READ_SECONDS
        content = await data.file.read()
        read = partial(
            read_pdf_receipt, content, household_id, collector, kind="pdf", deadline=deadline
        )
        return await _answer_upload(
            db_session,
            household_id,
            [content],
            read,
            via="pdf",
            save=save,
            user_id=request.user.id,
            analytics=analytics,
            identifier=identifier,
            deadline=began + ANSWER_SECONDS,
        )

    @post("/photo", status_code=200, request_max_body_size=MAX_PHOTO_BYTES)
    async def photo(
        self,
        household_id: FromPath[UUID],
        data: Annotated[PhotoUpload, Body(media_type=RequestEncodingType.MULTI_PART)],
        request: Request[User, Any, State],
        db_session: NamedDependency[AsyncSession],
        collector: NamedDependency[SkipValidation[Collector | None]],
        analytics: NamedDependency[SkipValidation[Analytics]],
        identifier: NamedDependency[SkipValidation[Identifier | None]],
        save: FromQuery[bool] = False,
    ) -> Receipt:
        """Read up to eight photos or screenshots of one receipt (16 MB total), and with `save`
        keep it waiting like `POST /receipts`. Excess size or pixel count returns 413. Without
        collection, OCR errors pass through. With collection, wait for all readers and return
        the first usable read in configured order, or 422 unreadable_photo. Only a queued
        capture has a capture_id."""
        began = anyio.current_time()
        deadline = began + collect.READ_SECONDS
        images = [await file.read() for file in data.file]
        read = partial(_read_photo_receipt, images, household_id, collector, deadline=deadline)
        return await _answer_upload(
            db_session,
            household_id,
            images,
            read,
            via="photo",
            save=save,
            user_id=request.user.id,
            analytics=analytics,
            identifier=identifier,
            deadline=began + ANSWER_SECONDS,
        )

    @put("/captures/{capture_id:uuid}/review", status_code=204)
    async def review(
        self,
        household_id: FromPath[UUID],
        capture_id: FromPath[UUID],
        data: JSONBody[ReviewIn],
        collector: NamedDependency[SkipValidation[Collector | None]],
    ) -> None:
        """How the member left each line of a collected photo when they added it, kept next to
        the capture for training. 404 while receipt collection is off."""
        if not collector:
            raise NotFoundException()
        await collector.review(capture_id, household_id, data.lines)

    @get("/links")
    async def links(
        self, household_id: FromPath[UUID], db_session: NamedDependency[AsyncSession]
    ) -> list[ReceiptLink]:
        """Every receipt line the household linked, newest first."""
        rows = await db_session.execute(
            select(
                ReceiptAlias.text,
                ReceiptAlias.name,
                ReceiptAlias.store,
                ReceiptAlias.food_id,
                ReceiptAlias.variant,
                ReceiptAlias.linked_by,
                ReceiptAlias.linked_at,
                ReceiptAlias.picked,
            )
            .where(ReceiptAlias.household_id == household_id)
            .order_by(ReceiptAlias.linked_at.desc(), ReceiptAlias.text)
        )
        return [ReceiptLink(*row) for row in rows]

    @get("/failures")
    async def failures(
        self, household_id: FromPath[UUID], db_session: NamedDependency[AsyncSession]
    ) -> list[MailFailure]:
        rows = await db_session.scalars(
            select(FailedReceiptMail)
            .where(
                FailedReceiptMail.household_id == household_id,
                FailedReceiptMail.received_at > func.now() - KEEP_WAITING,
            )
            .order_by(FailedReceiptMail.received_at.desc(), FailedReceiptMail.id)
        )
        return [MailFailure(row.id, row.reason, row.received_at) for row in rows]

    @delete("/failures/{failure_id:uuid}", status_code=204)
    async def dismiss_failure(
        self,
        household_id: FromPath[UUID],
        failure_id: FromPath[UUID],
        db_session: NamedDependency[AsyncSession],
    ) -> None:
        await db_session.execute(
            sql_delete(FailedReceiptMail).where(
                FailedReceiptMail.household_id == household_id,
                FailedReceiptMail.id == failure_id,
            )
        )

    @get("/waiting")
    async def waiting(
        self, household_id: FromPath[UUID], db_session: NamedDependency[AsyncSession]
    ) -> list[WaitingReceiptSummary]:
        """The receipts waiting to be added or thrown away, newest first."""
        rows = await db_session.execute(
            select(
                WaitingReceipt.id,
                WaitingReceipt.store,
                WaitingReceipt.received_at,
                func.jsonb_array_length(WaitingReceipt.lines),
            )
            .where(WaitingReceipt.household_id == household_id)
            .order_by(WaitingReceipt.received_at.desc(), WaitingReceipt.id)
        )
        return [WaitingReceiptSummary(*row) for row in rows]

    # Clients cached before every read was saved still park a receipt they read, or photos
    # unread. Both routes stay out of the API description, so current clients cannot call them.
    @post("/waiting", status_code=201, include_in_schema=False)
    async def park(
        self,
        household_id: FromPath[UUID],
        data: JSONBody[ParkReceipt],
        db_session: NamedDependency[AsyncSession],
    ) -> WaitingReceiptSummary:
        if not data.lines:
            raise ClientException("empty_receipt", status_code=422)
        if len(data.lines) > MAX_SEARCH_KEYS:
            raise ClientException("receipt_too_large", status_code=413)
        kept = await keep_waiting(
            db_session, household_id, data, via="park", capture_id=data.capture_id
        )
        return summary(kept.receipt)

    @post(
        "/waiting/photo",
        status_code=201,
        request_max_body_size=MAX_PHOTO_BYTES,
        include_in_schema=False,
    )
    async def park_photo(
        self,
        household_id: FromPath[UUID],
        data: Annotated[PhotoUpload, Body(media_type=RequestEncodingType.MULTI_PART)],
        request: Request[User, Any, State],
        db_session: NamedDependency[AsyncSession],
        collector: NamedDependency[SkipValidation[Collector | None]],
        analytics: NamedDependency[SkipValidation[Analytics]],
    ) -> WaitingReceiptSummary:
        deadline = anyio.current_time() + collect.READ_SECONDS
        images = [await file.read() for file in data.file]
        read = partial(_read_photo_receipt, images, household_id, collector, deadline=deadline)
        kept = await _read_and_keep(db_session, household_id, images, read, via="photo")
        if isinstance(kept, Receipt):
            raise ClientException("empty_receipt", status_code=422)
        parked = summary(kept.receipt)
        if kept.new:
            capture_receipt_imported(
                analytics,
                request.user.id,
                household_id,
                kind="photo",
                store=parked.store,
                item_count=parked.lines,
                parked=True,
            )
        return parked

    @get("/waiting/{receipt_id:uuid}")
    async def open_waiting(
        self,
        household_id: FromPath[UUID],
        receipt_id: FromPath[UUID],
        db_session: NamedDependency[AsyncSession],
        identifier: NamedDependency[SkipValidation[Identifier | None]],
    ) -> Receipt:
        """The waiting receipt's items like `POST /receipts`, matched now, so links made since
        it arrived count."""
        waiting = await db_session.scalar(
            select(WaitingReceipt).where(
                WaitingReceipt.id == receipt_id, WaitingReceipt.household_id == household_id
            )
        )
        if waiting is None:
            raise NotFoundException()
        log_step("opened", household_id, receipt_id, lines=len(waiting.lines))
        return await _open(db_session, waiting, identifier)

    @post("/waiting/{receipt_id:uuid}/move", status_code=200)
    async def move_waiting(
        self,
        household_id: FromPath[UUID],
        receipt_id: FromPath[UUID],
        data: JSONBody[MoveReceipt],
        membership: NamedDependency[Membership],
        db_session: NamedDependency[AsyncSession],
    ) -> WaitingReceiptSummary:
        """Transfer the original lines. Opening them uses the destination's current aliases."""
        if household_id == data.destination_id:
            raise ClientException("same_household", status_code=422)
        # Both directions acquire locks in the same order, including Undo.
        for home in sorted((household_id, data.destination_id)):
            await lock_member_household(db_session, home, membership.user_id)
        row = await db_session.scalar(
            select(WaitingReceipt)
            .where(WaitingReceipt.id == receipt_id, WaitingReceipt.household_id == household_id)
            .with_for_update()
        )
        if row is None:
            raise NotFoundException()
        if data.lines is not None:
            # Preserve the original order and parser metadata (including fallback search names).
            if len(data.lines) != len(row.lines) or any(
                (line.text, line.name) != (saved["text"], saved["name"])
                for line, saved in zip(data.lines, row.lines, strict=True)
            ):
                raise ClientException("receipt_changed", status_code=409)
            row.lines = [
                {**saved, **msgspec.to_builtins(line)}
                for line, saved in zip(data.lines, row.lines, strict=True)
            ]
        row.household_id = data.destination_id
        # A capture belongs to the original household and cannot receive another home's edits.
        row.capture_id = None
        await db_session.flush()
        return summary(row)

    @delete("/waiting/{receipt_id:uuid}", status_code=204)
    async def throw_away(
        self,
        household_id: FromPath[UUID],
        receipt_id: FromPath[UUID],
        membership: NamedDependency[Membership],
        db_session: NamedDependency[AsyncSession],
    ) -> None:
        """Gone for everyone. A receipt that is already gone answers the same."""
        await lock_member_household(db_session, household_id, membership.user_id)
        if await take_waiting(db_session, household_id, receipt_id):
            log_step("thrown_away", household_id, receipt_id)


def _counter_match(store: str, name: str) -> Suggested | Unknown:
    if key := COUNTER_FOODS.get((store, name)):
        return Suggested([built_in_food_id(key)], product=None)
    return Unknown(product=None)


class _Guess(NamedTuple):
    """Our own match of a name. A food we are `sure` of only gets its variety from a model."""

    match: Suggested | Unknown
    sure: bool


async def _match_candidate(
    db: AsyncSession, household_id: UUID, name: str, store: str
) -> _Guess | None:
    """Only an empty catalog search permits trying a translation."""
    hints = receipt_match(name, store)
    if hints is None:
        return _Guess(Unknown(product=None), sure=True)
    shelf = Unknown(
        product=None,
        suggested_category=hints.suggested_category,
        suggested_name=hints.suggested_name or name,
        suggested_variant=hints.suggested_variant,
    )
    if hints.suggested_category is not None and hints.preferred is None and hints.suggested_name:
        return _Guess(shelf, sure=False)
    ids = await search_foods(
        db, household_id, name, SUGGESTIONS, preferred=hints.preferred, excluded=hints.excluded
    )
    if ids:
        # A rule named the food, or the household did: the search finds only its own foods besides
        # the catalog's.
        sure = hints.preferred is not None or ids[0] not in catalog_food_ids()
        return _Guess(Suggested(food_ids=ids, product=None), sure)
    if hints.suggested_category is not None:
        return _Guess(shelf, sure=False)
    return None


def _identified_match(
    answer: Answer, own: _Guess, ruled_out: frozenset[UUID]
) -> Suggested | Unknown:
    """A model's answer in place of a match of our `own` that we were unsure of. Our hits stay as
    further suggestions behind the food it named. A variety counts only for the food it was given
    with."""
    hits = own.match.food_ids if isinstance(own.match, Suggested) else []
    match answer:
        case FoodAnswer(food_id, variant):
            if food_id in ruled_out or (own.sure and hits[:1] != [food_id]):
                return own.match
            foods = list(dict.fromkeys([food_id, *hits]))
            return Suggested(food_ids=foods[:SUGGESTIONS], product=None, variant=variant)
        case _ if own.sure:
            return own.match
        case NotCovered():
            return Unknown(product=None)
        case NewFoodAnswer(category, name, variant):
            return Unknown(
                product=None,
                suggested_category=category,
                suggested_name=name,
                suggested_variant=variant or None,
            )


async def recent_adds(db: AsyncSession, household_id: UUID, food_ids: set[UUID]) -> list[RecentAdd]:
    # Lot timestamps lose earlier additions when identical lots merge.
    recent = await db.execute(
        select(
            EventRow.food_id,
            EventRow.payload["command"]["variant"].astext,
            EventRow.units,
            EventRow.payload["command"]["pack_size"].as_integer(),
            EventRow.occurred_at,
            User.display_name,
        )
        .join(User, User.id == EventRow.user_id)
        .where(
            EventRow.household_id == household_id,
            EventRow.kind == "add",
            EventRow.food_id.in_(food_ids),
            EventRow.undone_by.is_(None),
            EventRow.occurred_at.between(func.now() - timedelta(hours=24), func.now()),
        )
        .order_by(EventRow.occurred_at.desc(), EventRow.seq.desc())
    )
    return [
        # Receipt quantities count packs. Stock events can count individual pieces.
        RecentAdd(food_id, variant, ceil(units / (pack or 1)), at, name)
        for food_id, variant, units, pack, at, name in recent
        if food_id is not None
    ]


async def match_receipt(
    db: AsyncSession,
    household_id: UUID,
    parsed: ParsedReceipt,
    store: str,
    identifier: Identifier | None = None,
    *,
    deadline: float = inf,
) -> Receipt:
    """The receipt's items, each with the food its alias links or a search on its name finds. With
    an `identifier`, a model writes out the foods' varieties and decides the lines this is unsure
    of, for the answers there are by `deadline`. Asking commits `db` first, see `identify_lines`."""
    by_text = {line.text: line for line in parsed.lines if line.text is not None}
    rows = await db.execute(
        select(ReceiptAlias.text, ReceiptAlias.food_id, ReceiptAlias.variant).where(
            ReceiptAlias.household_id == household_id,
            ReceiptAlias.text.in_(by_text),
        )
    )
    aliases = {text: (food_id, variant) for text, food_id, variant in rows}
    matches: dict[str, Resolution | NotFood] = {}
    for text, (food_id, variant) in aliases.items():
        matches[text] = NotFood() if food_id is None else Known(food_id, variant)
    cache: dict[str, _Guess | None] = {}
    guesses: dict[str, _Guess] = {}
    for text, line in by_text.items():
        if text in aliases:
            continue
        candidates = [line.name]
        if (
            isinstance(line.search_name, str)
            and line.search_name.casefold() != line.name.casefold()
        ):
            candidates.append(line.search_name)
        for candidate in candidates:
            if candidate not in cache:
                cache[candidate] = await _match_candidate(db, household_id, candidate, store)
            if (guess := cache[candidate]) is not None:
                break
        else:
            guess = _Guess(Unknown(product=None), sure=False)
        matches[text] = guess.match
        guesses[text] = guess
    if identifier is not None:
        # A link keeps no variety when the member left it empty, so say it was meant that way.
        bare = [text for text, (food_id, variant) in aliases.items() if food_id and not variant]
        stored = await stored_answers(db, store, [by_text[text].name for text in bare])
        for text in bare:
            answer = stored.get(by_text[text].name)
            if isinstance(answer, FoodAnswer) and answer.food_id == aliases[text][0]:
                matches[text] = Known(answer.food_id, answer.variant)
        answers = await identify_lines(
            db,
            identifier,
            store,
            [
                by_text[text].name
                for text, guess in guesses.items()
                if not guess.sure or isinstance(guess.match, Suggested)
            ],
            lines=len(parsed.lines),
            sure=len(parsed.lines) - sum(not guess.sure for guess in guesses.values()),
            deadline=deadline,
        )
        for text, own in guesses.items():
            name = by_text[text].name
            if (answer := answers.get(name)) is not None:
                excluded = ruled_out(name, store)
                if isinstance(search_name := by_text[text].search_name, str):
                    excluded |= ruled_out(search_name, store)
                matches[text] = _identified_match(answer, own, excluded)
    items = [
        ReceiptItem(
            text=line.text,
            name=line.name,
            units=line.units,
            match=_counter_match(store, line.name) if line.text is None else matches[line.text],
            unit_price_cents=line.unit_price_cents,
        )
        for line in parsed.lines
    ]
    food_ids: set[UUID] = set()
    for item in items:
        if isinstance(item.match, Known):
            food_ids.add(item.match.food_id)
        elif isinstance(item.match, Suggested):
            food_ids.update(item.match.food_ids)
    return Receipt(
        items=items,
        recent_adds=await recent_adds(db, household_id, food_ids) or None,
        missing=parsed.missing,
        store=store,
    )
