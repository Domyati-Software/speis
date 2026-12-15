"""Receipt photos read by the models beside our OCR, and kept to train on.

With collection on, the photo route has every model in RECEIPT_MODELS read the photo while our
OCR reads it (`Collector.read`), waits for all of them, and answers with the first that read
it, in the order RECEIPT_MODELS names them, our OCR last unless named (`answer`). A model gets
MODEL_SECONDS. Then `Collector.keep` queues the capture, and in the background the images and
`record.json` (a `Capture`) go to the R2 bucket under `receipts/<household id>/<capture id>/`. `record.json`
goes last, so a folder without it is a capture that stopped halfway. When the member adds the
receipt, the app sends how they left each line, and `review.json` (a `Review`) goes next to it.

The images are as the phone sent them, payment data and all, unless REDACT_RECEIPTS is on. Then
the paper below the total is blanked in each image before any model sees it, OCR's text is cut
there too, and a photo whose total cannot be found goes to no model and is not kept."""

import logging
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from datetime import UTC, datetime
from time import perf_counter
from typing import Annotated, Any, Literal, Protocol
from uuid import UUID, uuid4

import anthropic
import anyio
import anyio.to_process
import httpx
import msgspec
from litestar import Litestar
from msgspec import Meta, Struct

from speis.config import Settings
from speis.receipts.gemini import read_with_gemini
from speis.receipts.haiku import MODEL as HAIKU_MODEL
from speis.receipts.haiku import read_with_haiku
from speis.receipts.lines import NotAReceipt
from speis.receipts.photo import OCR_LIMITER
from speis.receipts.r2 import R2Bucket
from speis.receipts.redact import redacted_photo, redacted_text
from speis.receipts.stores import PHOTO_PARSERS, StoreReceipt, parse_receipt

logger = logging.getLogger(__name__)

# Captures that wait to be written. A photo is under 1 MB, and when more wait, new ones are
# dropped rather than held.
WAITING = 16
# Captures written at once.
AT_ONCE = 4
# The member waits for every model, so one that takes longer is recorded as timed out. Haiku took
# up to 84 s on a crumpled photo. A proxy such as Cloudflare ends a request after 100 s.
MODEL_SECONDS = 80
# Redacting an image reads it with OCR twice, on the worker that photo uploads use. One image of
# collection at a time waits for that worker, so a user's photo waits behind one at most.
REDACTING = anyio.CapacityLimiter(1)
# Waiting for the worker counts.
REDACT_SECONDS = 180


class OcrRead(Struct, frozen=True):
    """What our OCR read and the store's parser made of it. `error` is the code the route
    answered with, such as `unsupported_receipt`, when no parser read it."""

    text: str
    receipt: StoreReceipt | None
    error: str | None


class ModelRead(Struct, frozen=True):
    """One model's read of the photo, or why it has none. `billed` is the usage the model's
    API reported, as it sent it."""

    model: str
    seconds: float
    receipt: StoreReceipt | None = None
    error: str | None = None
    billed: dict[str, Any] | None = None


class Capture(Struct, frozen=True):
    """`record.json`: one photo upload and every read of it. The images are `1.jpg` … next to it.
    With `redacted`, the images and `ocr.text` end at the total, and every read was of them.
    `answered_by` is the model ID, or `ocr`, whose read the member got, or None when no read
    had lines and the member was asked for a clearer photo."""

    id: UUID
    received_at: datetime
    household_id: UUID
    images: int
    redacted: bool
    answered_by: str | None
    ocr: OcrRead
    models: list[ModelRead]


OCR = "ocr"


class ModelReads(Struct, frozen=True):
    """The images as the models got them, and each model's read of them."""

    images: list[bytes]
    reads: list[ModelRead]


type Reader = Callable[[list[bytes]], Awaitable[tuple[StoreReceipt, dict[str, Any]]]]
"""A model's read of the images: the receipt and the usage its API reported."""

type Redactor = Callable[[list[bytes]], Awaitable[list[bytes] | None]]
"""The images with everything below the total blanked, or None when that cannot be done."""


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


class ReviewIn(Struct, frozen=True):
    # As many as a receipt has lines (MAX_LINES in routes.py).
    lines: Annotated[list[ReviewedLine], Meta(max_length=200)]


class Review(Struct, frozen=True):
    """`review.json`: how the member left each line of a collected receipt when they added it."""

    capture_id: UUID
    household_id: UUID
    reviewed_at: datetime
    lines: list[ReviewedLine]


class Write(Struct, frozen=True):
    capture: Capture
    images: list[bytes]


def answer(
    order: list[str], reads: list[ModelRead], ocr: OcrRead
) -> tuple[str, StoreReceipt] | None:
    """The read the member gets: the first in `order`, of model IDs and OCR, that has lines.
    None when none has."""
    receipts = {read.model: read.receipt for read in reads} | {OCR: ocr.receipt}
    for name in order:
        if (receipt := receipts.get(name)) and receipt.lines:
            return name, receipt
    return None


def _folder(household_id: UUID, capture_id: UUID) -> str:
    return f"receipts/{household_id}/{capture_id}"


def _safe_ocr(ocr: OcrRead) -> OcrRead | None:
    text = redacted_text(ocr.text)
    if text is None:
        return None
    try:
        receipt = parse_receipt(text, PHOTO_PARSERS)
    except NotAReceipt:
        receipt = None
    return OcrRead(text, receipt, ocr.error)


class Collector:
    """`readers` are the models by model ID. `order` is the answer order of model IDs and OCR,
    by default the readers as given, then OCR. `redact` is on with REDACT_RECEIPTS. Run
    `lifespan` with the app."""

    def __init__(
        self,
        bucket: Bucket,
        readers: Mapping[str, Reader],
        redact: Redactor | None = None,
        order: list[str] | None = None,
    ) -> None:
        self._bucket = bucket
        self._readers = readers
        self._redact = redact
        self.order = order if order is not None else [*readers, OCR]
        self._send, self._receive = anyio.create_memory_object_stream[Write](WAITING)

    async def read(self, images: list[bytes]) -> ModelReads | None:
        """Every model's read of the images, all at once. With REDACT_RECEIPTS they read the
        images redacted, and None when that cannot be done: then no model reads them."""
        if self._redact:
            try:
                redacted = await self._redact(images)
            except Exception:
                logger.exception("Redacting a receipt photo failed")
                redacted = None
            if redacted is None:
                logger.info("No model reads a receipt photo: no total to redact below")
                return None
            images = redacted
        reads: dict[str, ModelRead] = {}

        async def read(name: str) -> None:
            reads[name] = await _read(name, self._readers[name], images)

        async with anyio.create_task_group() as tasks:
            for name in self._readers:
                tasks.start_soon(read, name)
        return ModelReads(images, [reads[name] for name in self._readers])

    def keep(
        self,
        household_id: UUID,
        received_at: datetime,
        images: list[bytes],
        ocr: OcrRead,
        models: ModelReads | None,
        answered_by: str | None,
    ) -> UUID | None:
        """Queues the capture to be written and returns at once, with its ID. None when it is
        not kept: it was to be redacted and could not be, or too many wait."""
        if self._redact:
            safe = _safe_ocr(ocr)
            if models is None or safe is None:
                return None
            # A review echoes the selected lines. Never invite one for removed text.
            if answered_by == OCR and safe.receipt != ocr.receipt:
                return None
            ocr = safe
        if models is not None:
            images = models.images
        capture = Capture(
            id=uuid4(),
            received_at=received_at,
            household_id=household_id,
            images=len(images),
            redacted=self._redact is not None,
            answered_by=answered_by,
            ocr=ocr,
            models=models.reads if models else [],
        )
        try:
            self._send.send_nowait(Write(capture, images))
        except anyio.WouldBlock:
            logger.warning("Dropped a receipt photo: %d wait to be written", WAITING)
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
        for number, image in enumerate(write.images, start=1):
            await self._bucket.put(f"{folder}/{number}.jpg", image, "image/jpeg")
        record = msgspec.json.format(msgspec.json.encode(write.capture), indent=2)
        await self._bucket.put(f"{folder}/record.json", record, "application/json")

    async def run(self) -> None:
        async def consume() -> None:
            async for write in self._receive:
                try:
                    await self.write(write)
                except Exception:
                    logger.exception("Writing a receipt capture failed")

        async with self._receive, anyio.create_task_group() as tasks:
            for _ in range(AT_ONCE):
                tasks.start_soon(consume)

    def lifespan(self) -> Callable[[Litestar], AbstractAsyncContextManager[None]]:
        """Captures still waiting to be written when the app stops are lost."""

        @asynccontextmanager
        async def run_with_app(_: Litestar) -> AsyncIterator[None]:
            async with anyio.create_task_group() as tasks:
                tasks.start_soon(self.run)
                yield
                tasks.cancel_scope.cancel()

        return run_with_app


async def _read(name: str, reader: Reader, images: list[bytes]) -> ModelRead:
    start = perf_counter()
    try:
        with anyio.fail_after(MODEL_SECONDS):
            receipt, billed = await reader(images)
    except Exception as error:
        logger.warning("%s could not read a receipt photo: %r", name, error)
        return ModelRead(name, perf_counter() - start, error=repr(error))
    return ModelRead(name, perf_counter() - start, receipt=receipt, billed=billed)


async def redact_in_worker(images: list[bytes]) -> list[bytes] | None:
    """Each image redacted by `redacted_photo` in the OCR worker, up to the first with a total.
    The images after it show only what came after the total, so they are left out. None when no
    image has a total, or when OCR still reads text below a cut."""
    kept: list[bytes] = []
    for content in images:
        with anyio.fail_after(REDACT_SECONDS):
            async with REDACTING:
                image = await anyio.to_process.run_sync(
                    redacted_photo, content, cancellable=True, limiter=OCR_LIMITER
                )
        if image.left_below:
            logger.warning("Redaction left text below the total: %d boxes", len(image.left_below))
            return None
        kept.append(image.image)
        if image.cut:
            return kept
    return None


GEMINI_MODEL = "gemini-4-hydrogen"
# The timeout of the HTTP client that Gemini and the bucket share. MODEL_SECONDS ends a read first.
GEMINI_SECONDS = 180
# Gemini answers 503 when it is overloaded and 429 at its rate limit, each for a while.
GEMINI_WAITS = (10, 30)


def collector_for(settings: Settings) -> Collector | None:
    """The collector the settings ask for, or None when collection is off."""
    if not settings.collect_on:
        return None
    assert settings.r2_endpoint and settings.r2_bucket
    assert settings.r2_access_key_id and settings.r2_secret_access_key
    for model in settings.models_without_key:
        logger.warning(
            "RECEIPT_MODELS names %s, but its API key is not set: it reads nothing", model
        )
    http = httpx.AsyncClient(timeout=GEMINI_SECONDS)
    bucket = R2Bucket(
        http,
        settings.r2_endpoint,
        settings.r2_bucket,
        settings.r2_access_key_id,
        settings.r2_secret_access_key,
    )
    readers: dict[str, Reader] = {}
    if settings.gemini_api_key and "gemini" in settings.models:
        readers[GEMINI_MODEL] = gemini_reader(http, settings.gemini_api_key)
    if settings.anthropic_api_key and "haiku" in settings.models:
        claude = anthropic.AsyncAnthropic(api_key=settings.anthropic_api_key)

        async def haiku(images: list[bytes]) -> tuple[StoreReceipt, dict[str, Any]]:
            read = await read_with_haiku(claude, images)
            return read.receipt, read.billed

        readers[HAIKU_MODEL] = haiku
    ids = {"gemini": GEMINI_MODEL, "haiku": HAIKU_MODEL, "ocr": OCR}
    order = [ids[name] for name in settings.answer_order]
    return Collector(bucket, readers, redact_in_worker if settings.redact_receipts else None, order)


def gemini_reader(http: httpx.AsyncClient, api_key: str) -> Reader:
    async def read(images: list[bytes]) -> tuple[StoreReceipt, dict[str, Any]]:
        for wait in (*GEMINI_WAITS, None):
            try:
                answer = await read_with_gemini(http, api_key, GEMINI_MODEL, images)
            except httpx.HTTPStatusError as error:
                status = error.response.status_code
                if wait is None or (status != 429 and status < 500):
                    raise
                await anyio.sleep(wait)
                continue
            return answer.receipt, answer.billed
        raise AssertionError("unreachable")

    return read
