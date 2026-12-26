from collections.abc import Awaitable, Callable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta
from functools import partial
from math import inf
from typing import Annotated, Any, Literal, NamedTuple
from uuid import UUID

import anyio
import anyio.to_process
import msgspec
from litestar import Controller, Request, Response, delete, get, post, put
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
from msgspec import Struct
from sqlalchemy import delete as sql_delete
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.analytics import Analytics, capture_receipt_imported
from speis.db.models import (
    FailedReceiptMail,
    Membership,
    ReceiptAlias,
    User,
    WaitingReceipt,
)
from speis.households.service import lock_member_household
from speis.receipts import collect
from speis.receipts.collect import Collector, OcrRead, ReviewIn, ocr_read, pdf_read
from speis.receipts.identifying import (
    Identifier,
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
from speis.receipts.matching import Receipt, match_receipt
from speis.receipts.pdf import NotAPdf, PdfContent, pdf_content, pdf_texts
from speis.receipts.photo import (
    OCR_LIMITER,
    NotAnImage,
    Photo,
    TooLarge,
    Word,
    photo_read,
)
from speis.receipts.relevance import Channel, admit
from speis.receipts.stores import (
    OTHER,
    ReceiptTooLarge,
    StoreReceipt,
    read_text,
)
from speis.receipts.waiting import (
    Kept,
    ParkReceiptLine,
    PrintedName,
    ReceiptChanged,
    ReviewEdits,
    WaitingReceiptSummary,
    keep_waiting,
    log_step,
    reviewed_lines,
    summary,
    take_waiting,
    upload_digest,
    waiting_upload,
)
from speis.receipts.waiting_photos import (
    PhotoPage,
    pages_to_keep,
    photo_content,
    saved_photos,
)
from speis.receipts.worker import WorkerUnavailable, WorkTime, run_timed
from speis.receipts.zugferd import parse_zugferd_attachments
from speis.stock.commands import StoreKey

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


class MailFailure(Struct):
    id: UUID
    reason: str
    received_at: datetime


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


class UploadRead(NamedTuple):
    receipt: StoreReceipt
    capture_id: UUID | None
    # The pages worth keeping while the receipt waits.
    photos: Sequence[PhotoPage] = ()


type ReadUpload = Callable[[], Awaitable[UploadRead]]
type Rows = list[list[Word]]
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


def _photo_job(images: list[bytes]) -> tuple[StoreReceipt, Rows]:
    scanned = photo_read(images)
    return read_text(scanned.text, "photo", rows=scanned.rows), scanned.rows


def _capture_job(images: list[bytes]) -> tuple[OcrRead, Rows]:
    """Collection needs both bounded OCR text and the store parser's result."""
    scanned = photo_read(images)
    return ocr_read(scanned.text, rows=scanned.rows), scanned.rows


def _refusal(code: str | None, *, default: str) -> HTTPException:
    detail = code or default
    if detail == READER_UNAVAILABLE:
        return ServiceUnavailableException(detail)
    return ClientException(detail, status_code=413 if detail == "receipt_too_large" else 422)


class MoveReceipt(Struct):
    destination_id: UUID
    lines: list[ParkReceiptLine] | None = None
    # The items added by hand that the receipt had when the review of `lines` was opened.
    opened_by_hand: list[PrintedName | ParkReceiptLine] | None = None


class ParkReceipt(Struct):
    store: StoreKey
    lines: list[ParkReceiptLine]
    missing: ItemsMissing | AmountMissing | None = None
    # The clients that park a receipt know no total.
    total_cents: None = None
    price_note: None = None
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


async def _read_photo_receipt(
    images: list[bytes],
    household_id: UUID,
    collector: Collector | None,
    *,
    deadline: float,
) -> UploadRead:
    checked = check_photo(images)
    if collector is None:
        receipt, rows = await in_worker(partial(_photo_job, images), OCR_SECONDS, OCR_LIMITER)
        return UploadRead(receipt, None, await pages_to_keep(receipt, rows, checked))
    rows: Rows = []

    async def read_ours() -> OcrRead:
        nonlocal rows
        try:
            ours, rows = await in_worker(partial(_capture_job, images), OCR_SECONDS, OCR_LIMITER)
        except ClientException as error:
            return OcrRead("", None, error.detail)
        return ours

    result = await collector.collect(household_id, checked, read_ours, deadline=deadline)
    if result.receipt is None:
        raise _refusal(result.error, default="unreadable_photo")
    photos = await pages_to_keep(result.receipt, rows, checked)
    return UploadRead(result.receipt, result.capture_id, photos)


async def _open(
    db: AsyncSession,
    waiting: WaitingReceipt,
    identifier: Identifier | None,
    *,
    deadline: float = inf,
    upload: bytes | None = None,
) -> Receipt:
    """The waiting receipt's items like a fresh read, matched now, so links made since it was
    saved count. An answer to an `upload` shows its photo only if that is the one saved."""
    parsed = msgspec.convert(
        {
            "lines": waiting.lines,
            "missing": waiting.missing,
            "total_cents": waiting.total_cents,
            "price_note": waiting.price_note,
        },
        ParsedReceipt,
    )
    # Matching may commit, which expires `waiting`.
    capture_id, waiting_id, waiting_lines = waiting.capture_id, waiting.id, list(waiting.lines)
    receipt = await match_receipt(
        db, waiting.household_id, parsed, waiting.store, identifier, deadline=deadline
    )
    photos = await saved_photos(db, waiting_id, len(receipt.items), upload=upload)
    for item, line, boxes in zip(receipt.items, waiting_lines, photos.boxes, strict=True):
        if line.get("edits") is not None:
            item.edits = msgspec.convert(line["edits"], ReviewEdits)
        if line.get("manual"):
            item.manual = True
        if boxes:
            item.boxes = boxes
    if photos.ids:
        receipt.photos = photos.ids
    receipt.capture_id = capture_id
    receipt.waiting_id = waiting_id
    return receipt


async def _read_and_keep(
    db: AsyncSession,
    household_id: UUID,
    upload: bytes,
    read: ReadUpload,
    *,
    via: UploadKind,
) -> Kept | Receipt:
    """Reads an upload and keeps the receipt waiting in the same request, so it survives a
    client that is gone before the answer arrives. An upload that still waits is not read
    again. A receipt without lines is not kept and comes back as the empty answer."""
    if (waiting := await waiting_upload(db, household_id, upload)) is not None:
        log_step("repeated", household_id, waiting.id, via=via, lines=len(waiting.lines))
        return Kept(waiting, new=False)
    receipt, capture_id, photos = await read()
    if not receipt.lines:
        return Receipt(
            [], receipt.missing, receipt.store, receipt.total_cents, capture_id=capture_id
        )
    return await keep_waiting(
        db, household_id, receipt, via=via, capture_id=capture_id, upload=upload, photos=photos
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
        upload = upload_digest(parts)
        kept = await _read_and_keep(db, household_id, upload, read, via=via)
        if isinstance(kept, Receipt):
            return kept
        answer = await _open(db, kept.receipt, identifier, deadline=deadline, upload=upload)
        new = kept.new
    else:
        receipt, capture_id, _ = await read()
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

        async def read() -> UploadRead:
            return UploadRead(
                *await read_pdf_receipt(
                    content, household_id, collector, kind="pdf", deadline=deadline
                )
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
        kept = await _read_and_keep(
            db_session, household_id, upload_digest(images), read, via="photo"
        )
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

    @get("/waiting/{receipt_id:uuid}/photos/{photo_id:uuid}", media_type="image/jpeg")
    async def waiting_photo(
        self,
        household_id: FromPath[UUID],
        receipt_id: FromPath[UUID],
        photo_id: FromPath[UUID],
        db_session: NamedDependency[AsyncSession],
    ) -> Response[bytes]:
        """One page of the photo of an incompletely read receipt. 404 once another photo of the
        receipt replaced it, so boxes are never drawn on a photo they do not belong to."""
        content = await photo_content(db_session, household_id, receipt_id, photo_id)
        if content is None:
            raise NotFoundException()
        return Response(content, headers={"Cache-Control": "private, no-store"})

    @post("/waiting/{receipt_id:uuid}/move", status_code=200)
    async def move_waiting(
        self,
        household_id: FromPath[UUID],
        receipt_id: FromPath[UUID],
        data: JSONBody[MoveReceipt],
        membership: NamedDependency[Membership],
        db_session: NamedDependency[AsyncSession],
    ) -> WaitingReceiptSummary:
        """Transfer the original lines, what the member added by hand and the photo. Opening them
        uses the destination's current aliases. 409 receipt_changed when the receipt no longer has
        the lines that the review was opened with."""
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
            if sum(line.manual for line in data.lines) > MAX_SEARCH_KEYS:
                raise ClientException("receipt_too_large", status_code=413)
            try:
                row.lines = reviewed_lines(row.lines, data.lines, data.opened_by_hand)
            except ReceiptChanged as error:
                raise ClientException("receipt_changed", status_code=409) from error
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
