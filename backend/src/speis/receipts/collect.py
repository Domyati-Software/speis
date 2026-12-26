"""Read a receipt concurrently, choose in configured order, and queue its training capture.

Only prepared images and the corresponding OCR projection reach the bounded writers.
Images go first and record.json last, so a failed upload leaves no completion marker.
"""

import asyncio
import logging
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping, Sequence
from contextlib import AsyncExitStack, asynccontextmanager
from datetime import UTC, datetime
from functools import partial
from typing import Annotated, Any, Literal, Protocol
from uuid import UUID, uuid4

import anthropic
import anyio
import anyio.to_process
import anyio.to_thread
import httpx
import msgspec
from msgspec import Meta, Struct

from speis.config import Settings
from speis.receipts import gemini, haiku
from speis.receipts.lines import NotAReceipt, NotGrocery, fits_search_budget
from speis.receipts.model_read import ModelAnswer
from speis.receipts.photo import OCR_LIMITER, Photo, for_models
from speis.receipts.r2 import R2Bucket
from speis.receipts.redact import redacted_photo, redacted_text
from speis.receipts.relevance import Channel, admit
from speis.receipts.stores import OTHER, ReceiptTooLarge, StoreReceipt, read_text
from speis.receipts.till_photo import WordBox

logger = logging.getLogger(__name__)

# Captures that wait to be written. A photo is under 1 MB, and when more wait, new ones are
# dropped rather than held.
WAITING = 16
# Captures written at once.
AT_ONCE = 4
# The member waits for every model, so one that takes longer is recorded as timed out. Haiku took
# up to 84 s on a crumpled photo. A proxy such as Cloudflare ends a request after 100 s.
MODEL_SECONDS = 80
# Uploads shrunk for the models at once. Each holds its decoded images.
SHRINKING = anyio.CapacityLimiter(2)
# Redacting an image reads it with OCR twice, on the worker that photo uploads use. One image of
# collection at a time waits for that worker, so a user's photo waits behind one at most.
REDACTING = anyio.CapacityLimiter(1)
# Leave time for matching under the proxy's 100 s limit.
READ_SECONDS = 95
MAX_REVIEW_ROWS = 200


class OcrRead(Struct, frozen=True):
    """What our OCR read and the store's parser made of it. `error` is the code the route
    answered with, such as `unsupported_receipt` or `not_a_grocery_receipt`, when no parser
    read it."""

    text: str
    receipt: StoreReceipt | None
    error: str | None


class ModelRead(Struct, frozen=True):
    """One model's read of the photo, or why it has none, such as `not_a_receipt`. `billed` is
    the usage the model's API reported, as it sent it."""

    model: str
    seconds: float
    receipt: StoreReceipt | None = None
    error: str | None = None
    billed: dict[str, Any] | None = None


type CaptureKind = Channel


class Capture(Struct, frozen=True):
    """`record.json`: one upload or emailed receipt and every read of it. Images are numbered
    from 1 for photos; PDFs store `receipt.pdf` with `images=0`. With `redacted`, the images
    and `ocr.text` end at the total, and every read was of them. `answered_by` is the model ID,
    or `ocr`, whose read the member got, or None when no read had lines."""

    id: UUID
    received_at: datetime
    household_id: UUID
    images: int
    redacted: bool
    answered_by: str | None
    ocr: OcrRead
    models: list[ModelRead]
    kind: CaptureKind = "photo"


OCR = "ocr"


class ModelOnlyReceipt(StoreReceipt, frozen=True):
    """The PDF model's result was not independently confirmed by the local parser."""


class Collected(Struct, frozen=True):
    receipt: StoreReceipt | None
    capture_id: UUID | None
    error: str | None = None


type Reader = Callable[[list[Photo]], Awaitable[ModelAnswer]]
type PdfReader = Callable[[bytes], Awaitable[ModelAnswer]]
type Redactor = Callable[[list[Photo]], Awaitable[list[Photo] | None]]
type Shrinker = Callable[[list[Photo]], Awaitable[list[Photo]]]
type Ocr = Callable[[], Awaitable[OcrRead]]


class Bucket(Protocol):
    async def put(self, key: str, body: bytes, content_type: str) -> None: ...


type Offered = Literal["known", "suggested", "unknown", "not_food"]
type Outcome = Literal["added", "unchecked", "not_food", "no_food"]
type Text = Annotated[str, Meta(max_length=500)]


class ReviewedLine(Struct, frozen=True):
    """One line of the receipt as Speis offered it and as the member left it when they added the
    receipt. `offered` is what the server's matching gave: a food the household linked the text
    to (`known`), a guess (`suggested`), none (`unknown`) or not food. `outcome` is what the
    member kept: the line added with `food_id`, a food line they unchecked, not food, or a line
    they left without a food. `read_units` are the units read from the receipt, `units` the
    units they ended with."""

    text: Text | None
    name: Text
    read_units: int
    units: int
    offered: Offered
    offered_food_id: UUID | None
    offered_variant: Text | None
    outcome: Outcome
    food_id: UUID | None
    food_name: Text | None
    variant: Text | None

    def __post_init__(self) -> None:
        offered_food = self.offered in ("known", "suggested")
        if offered_food != (self.offered_food_id is not None):
            raise ValueError("offered_food_id must agree with offered")
        if self.offered != "known" and self.offered_variant is not None:
            raise ValueError("only a known link has an offered variant")
        has_food = self.outcome in ("added", "unchecked")
        if has_food != (self.food_id is not None) or has_food != (self.food_name is not None):
            raise ValueError("food_id and food_name must agree with outcome")
        if not has_food and self.variant is not None:
            raise ValueError("a variant needs a food")


class ReviewIn(Struct, frozen=True):
    lines: Annotated[list[ReviewedLine], Meta(max_length=MAX_REVIEW_ROWS)]


class Review(Struct, frozen=True):
    """`review.json`: how the member left each line of a collected receipt when they added it."""

    capture_id: UUID
    household_id: UUID
    reviewed_at: datetime
    lines: list[ReviewedLine]


class Artifact(Struct, frozen=True):
    name: str
    content: bytes
    content_type: str


class Write(Struct, frozen=True):
    capture: Capture
    files: list[Artifact]


def _admitted_model_read(read: ModelRead, *, channel: Channel, raw_text: str) -> ModelRead:
    if channel != "email" or read.receipt is None or read.receipt.store != OTHER:
        return read
    try:
        admit(read.receipt, raw_text, channel="email")
    except NotGrocery:
        return ModelRead(
            read.model, read.seconds, error="not_a_grocery_receipt", billed=read.billed
        )
    return read


def answer(
    order: list[str],
    reads: list[ModelRead],
    ocr: OcrRead,
    *,
    channel: Channel = "photo",
) -> tuple[str, StoreReceipt] | None:
    """The read the member gets: the first in `order`, of model IDs and OCR, that has lines.
    On email, unknown-store model reads pass Layer 2 before veto checks so a rejected non-grocery
    read cannot cancel another model's `not_a_receipt` veto."""
    admitted = [_admitted_model_read(read, channel=channel, raw_text=ocr.text) for read in reads]
    receipts = {read.model: read.receipt for read in admitted} | {OCR: ocr.receipt}
    model_veto = any(read.error == "not_a_receipt" for read in admitted) and not any(
        read.receipt and read.receipt.lines for read in admitted
    )
    for name in order:
        receipt = receipts.get(name)
        if not receipt or not receipt.lines or not fits_search_budget(receipt):
            continue
        if name == OCR and model_veto and receipt.store == OTHER:
            continue
        return name, receipt
    return None


def _refusal_error(ours: OcrRead, *, channel: Channel) -> str:
    if ours.error == "receipt_too_large":
        return "receipt_too_large"
    if ours.error == "not_a_grocery_receipt" or (
        ours.receipt is not None and ours.receipt.store == OTHER
    ):
        return "not_a_grocery_receipt"
    if channel == "photo":
        return "unreadable_photo"
    return ours.error or "unsupported_receipt"


def _folder(household_id: UUID, capture_id: UUID) -> str:
    return f"receipts/{household_id}/{capture_id}"


def _parse_local(
    text: str,
    channel: Channel,
    *,
    rows: Sequence[Sequence[WordBox]] | None = None,
) -> OcrRead:
    try:
        receipt = read_text(text, channel, rows=rows)
    except NotGrocery:
        return OcrRead(text, None, "not_a_grocery_receipt")
    except NotAReceipt:
        return OcrRead(text, None, "unsupported_receipt")
    except ReceiptTooLarge:
        return OcrRead("", None, "receipt_too_large")
    return OcrRead(text, receipt, None)


def ocr_read(text: str, rows: Sequence[Sequence[WordBox]] | None = None) -> OcrRead:
    """What our OCR's `text` reads as, with the error the route answers when it reads nothing."""
    return _parse_local(text, "photo", rows=rows)


def pdf_read(text: str, *, channel: Channel = "pdf") -> OcrRead:
    """What a PDF's extracted `text` reads as, with the error the route answers when it reads
    nothing."""
    if not text.strip():
        return OcrRead(text, None, "scanned_receipt")
    return _parse_local(text, channel)


async def _safe_ocr(ocr: OcrRead, deadline: float) -> OcrRead | None:
    """Only keep text up to the total. Reparse changed text within the same deadline."""
    text = redacted_text(ocr.text)
    if text is None:
        return None
    if text == ocr.text:
        return ocr
    with anyio.move_on_after(deadline - anyio.current_time()):
        return await anyio.to_process.run_sync(ocr_read, text, cancellable=True)
    return None


class Collector:
    """`readers` are the models by model ID. `order` is the answer order of model IDs and OCR,
    by default the readers as given, then OCR. `redact` is on with REDACT_RECEIPTS. `shrink` sizes
    the images for the models and the bucket after any redaction."""

    def __init__(
        self,
        bucket: Bucket,
        readers: Mapping[str, Reader] | None = None,
        redact: Redactor | None = None,
        order: list[str] | None = None,
        shrink: Shrinker | None = None,
        pdf_readers: Mapping[str, PdfReader] | None = None,
    ) -> None:
        self._bucket = bucket
        self._readers: Mapping[str, Reader] = readers or {}
        self._pdf_readers: Mapping[str, PdfReader] = pdf_readers or {}
        self._redact = redact
        self._shrink = shrink
        self.order = (
            order
            if order is not None
            else [*dict.fromkeys([*self._readers, *self._pdf_readers]), OCR]
        )
        self._send, self._receive = anyio.create_memory_object_stream[Write](WAITING)

    async def collect(
        self,
        household_id: UUID,
        images: list[Photo],
        ocr: Ocr,
        *,
        deadline: float | None = None,
    ) -> Collected:
        """Wait for all readers, including lower-priority ones, within one time budget."""
        received = datetime.now(UTC)
        if deadline is None:
            deadline = anyio.current_time() + READ_SECONDS
        async with asyncio.TaskGroup() as tasks:
            local = tasks.create_task(_ocr(ocr, deadline))
            prepared = images
            if self._redact:
                try:
                    with anyio.fail_after(deadline - anyio.current_time()):
                        prepared = await self._redact(images)
                except Exception as error:
                    logger.error("Redacting a receipt photo failed (%s)", type(error).__name__)
                    prepared = None
            if prepared is not None and self._shrink:
                try:
                    with anyio.fail_after(deadline - anyio.current_time()):
                        prepared = await self._shrink(prepared)
                except Exception as error:
                    logger.error(
                        "Shrinking a receipt photo for the models failed (%s)", type(error).__name__
                    )
                    prepared = None
            models = []
            if prepared is not None:
                models = [
                    tasks.create_task(_read(name, reader, prepared, deadline))
                    for name, reader in self._readers.items()
                ]

        ours = local.result()
        reads = [task.result() for task in models]
        if prepared is None:
            chosen = answer(self.order, reads, ours, channel="photo")
            if chosen is not None:
                return Collected(chosen[1], None)
            return Collected(None, None, error=_refusal_error(ours, channel="photo"))
        files = [
            Artifact(f"{number}.{image.suffix}", image.content, image.media_type)
            for number, image in enumerate(prepared, start=1)
        ]
        stored_ocr = await _safe_ocr(ours, deadline) if self._redact else ours
        return self._finish(
            household_id,
            received,
            ours,
            reads,
            files,
            images=len(prepared),
            redacted=self._redact is not None,
            kind="photo",
            stored_ocr=stored_ocr,
        )

    async def collect_pdf(
        self,
        household_id: UUID,
        content: bytes,
        local: Ocr,
        *,
        kind: Channel = "pdf",
        deadline: float | None = None,
    ) -> Collected:
        """Read a PDF locally and with every configured PDF model concurrently within `deadline`,
        choose the winner in configured order, and queue `receipt.pdf` + `record.json` for R2."""
        if deadline is None:
            deadline = anyio.current_time() + READ_SECONDS
        if self._redact is not None:
            ours = await _ocr(local, deadline)
            chosen = answer([OCR], [], ours, channel=kind)
            if chosen is not None:
                return Collected(chosen[1], None)
            return Collected(None, None, error=_refusal_error(ours, channel=kind))
        received = datetime.now(UTC)
        async with asyncio.TaskGroup() as tasks:
            local_task = tasks.create_task(_ocr(local, deadline))
            models = [
                tasks.create_task(_read(name, reader, content, deadline))
                for name, reader in self._pdf_readers.items()
            ]
        ours = local_task.result()
        reads = [task.result() for task in models]
        files = [Artifact("receipt.pdf", content, "application/pdf")]
        result = self._finish(
            household_id, received, ours, reads, files, images=0, redacted=False, kind=kind
        )
        receipt = result.receipt
        if kind == "email" and receipt and receipt != ours.receipt:
            uncertain = ModelOnlyReceipt(
                receipt.lines,
                receipt.missing,
                receipt.total_cents,
                receipt.price_note,
                store=receipt.store,
            )
            return Collected(uncertain, result.capture_id)
        return result

    def _finish(
        self,
        household_id: UUID,
        received: datetime,
        ours: OcrRead,
        reads: list[ModelRead],
        files: list[Artifact],
        *,
        images: int,
        redacted: bool,
        kind: Channel = "photo",
        stored_ocr: OcrRead | None = None,
    ) -> Collected:
        chosen = answer(self.order, reads, ours, channel=kind)
        winner, receipt = chosen or (None, None)
        error = None if receipt is not None else _refusal_error(ours, channel=kind)
        if kind == "email" and receipt is None:
            return Collected(None, None, error=error)
        if receipt and len(receipt.lines) > MAX_REVIEW_ROWS:
            return Collected(receipt, None)
        # A review echoes the selected lines. Never invite one for removed text.
        if redacted and (stored_ocr is None or (winner == OCR and stored_ocr.receipt != receipt)):
            return Collected(receipt, None)
        capture = Capture(
            id=uuid4(),
            received_at=received,
            household_id=household_id,
            images=images,
            redacted=redacted,
            answered_by=winner,
            ocr=stored_ocr if stored_ocr is not None else ours,
            models=reads,
            kind=kind,
        )
        return Collected(receipt, self._keep(capture, files), error=error)

    def _keep(self, capture: Capture, files: list[Artifact]) -> UUID | None:
        try:
            self._send.send_nowait(Write(capture, files))
        except anyio.WouldBlock:
            logger.warning("Dropped a receipt capture: %d wait to be written", WAITING)
            return None
        return capture.id

    async def review(self, capture_id: UUID, household_id: UUID, lines: list[ReviewedLine]) -> None:
        """Writes the member's review next to the capture. It can arrive before the capture is
        written, and stays without one when the capture is lost."""
        review = Review(capture_id, household_id, datetime.now(UTC), lines)
        body = msgspec.json.format(msgspec.json.encode(review), indent=2)
        await self._bucket.put(
            f"{_folder(household_id, capture_id)}/review.json", body, "application/json"
        )

    async def write(self, write: Write) -> None:
        """Raises when the bucket fails."""
        folder = _folder(write.capture.household_id, write.capture.id)
        for file in write.files:
            await self._bucket.put(f"{folder}/{file.name}", file.content, file.content_type)
        record = msgspec.json.format(msgspec.json.encode(write.capture), indent=2)
        await self._bucket.put(f"{folder}/record.json", record, "application/json")

    async def run(self) -> None:
        async def consume() -> None:
            async for write in self._receive:
                try:
                    await self.write(write)
                except Exception as error:
                    logger.error("Writing a receipt capture failed (%s)", type(error).__name__)

        async with self._receive, anyio.create_task_group() as tasks:
            for _ in range(AT_ONCE):
                tasks.start_soon(consume)


async def shrink_in_thread(images: list[Photo]) -> list[Photo]:
    """The images shrunk for the models, off the event loop. A 48 MP PNG decodes to about 150 MB,
    so two uploads shrink at a time."""
    async with SHRINKING:
        return await anyio.to_thread.run_sync(lambda: [for_models(image) for image in images])


async def _ocr(ocr: Ocr, deadline: float) -> OcrRead:
    try:
        with anyio.fail_after(deadline - anyio.current_time()):
            return await ocr()
    except TimeoutError:
        return OcrRead("", None, "receipt_too_large")


async def _read[T](
    name: str, reader: Callable[[T], Awaitable[ModelAnswer]], payload: T, deadline: float
) -> ModelRead:
    start = anyio.current_time()
    try:
        with anyio.fail_after(min(MODEL_SECONDS, deadline - start)):
            result = await reader(payload)
    except Exception as error:
        # Provider exception messages can contain the submitted data or credentials.
        reason = type(error).__name__
        logger.warning("%s could not read a receipt (%s)", name, reason)
        return ModelRead(name, anyio.current_time() - start, error=reason)
    seconds = anyio.current_time() - start
    if result.receipt is None:
        return ModelRead(name, seconds, error="not_a_receipt", billed=result.billed)
    return ModelRead(name, seconds, result.receipt, billed=result.billed)


async def redact_in_worker(images: list[Photo]) -> list[Photo] | None:
    """Each image redacted by `redacted_photo` in the OCR worker, up to the first with a total.
    The images after it show only what came after the total, so they are left out. None when no
    image has a total, or when OCR still reads text below a cut."""
    kept: list[Photo] = []
    for photo in images:
        async with REDACTING:
            image = await anyio.to_process.run_sync(
                redacted_photo, photo.content, cancellable=True, limiter=OCR_LIMITER
            )
        if image.left_below:
            logger.warning("Redaction left text below the total: %d boxes", len(image.left_below))
            return None
        kept.append(Photo(image.image, "image/jpeg", "jpg"))
        if image.cut:
            return kept
    return None


@asynccontextmanager
async def collector_for(
    settings: Settings, override: Collector | None = None
) -> AsyncIterator[Collector | None]:
    """Own the clients and writers for one app lifespan. Stop writers before closing clients."""
    async with AsyncExitStack() as stack:
        collector = override
        if collector is None and settings.collect_on:
            collector = await _configured(settings, stack)
        if collector is None:
            yield None
            return
        async with anyio.create_task_group() as tasks:
            tasks.start_soon(collector.run)
            yield collector
            tasks.cancel_scope.cancel()


async def _configured(settings: Settings, stack: AsyncExitStack) -> Collector:
    assert settings.r2_endpoint and settings.r2_bucket
    assert settings.r2_access_key_id and settings.r2_secret_access_key
    http = await stack.enter_async_context(httpx.AsyncClient(timeout=180))
    bucket = R2Bucket(
        http,
        settings.r2_endpoint,
        settings.r2_bucket,
        settings.r2_access_key_id,
        settings.r2_secret_access_key,
    )

    def claude(key: str) -> tuple[Reader, PdfReader]:
        client = anthropic.AsyncAnthropic(api_key=key)
        stack.push_async_callback(client.close)
        return partial(haiku.read_with_haiku, client), partial(haiku.read_pdf_with_haiku, client)

    providers: dict[str, tuple[str, str | None, Callable[[str], tuple[Reader, PdfReader]]]] = {
        "gemini": (
            gemini.MODEL,
            settings.gemini_api_key,
            lambda key: (
                partial(gemini.read_photo, http, key),
                partial(gemini.read_pdf, http, key),
            ),
        ),
        "haiku": (haiku.MODEL, settings.anthropic_api_key, claude),
    }
    readers: dict[str, Reader] = {}
    pdf_readers: dict[str, PdfReader] = {}
    order = []
    for name in settings.receipt_readers:
        if name == OCR:
            order.append(OCR)
            continue
        model, key, build = providers[name]
        if key is None:
            logger.warning("RECEIPT_MODELS names %s, but its API key is not set", name)
            continue
        readers[model], pdf_readers[model] = build(key)
        order.append(model)
    redact = redact_in_worker if settings.redact_receipts else None
    return Collector(bucket, readers, redact, order, shrink_in_thread, pdf_readers=pdf_readers)
