"""With receipt collection on, every model reads a receipt photo while our OCR does, the member
gets the first read with lines (the models in order, then ours), and the photo goes to the
bucket with every read of it."""

import base64
import json
import threading
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from functools import partial
from io import BytesIO
from typing import Any
from unittest.mock import Mock
from uuid import uuid4

import anyio
import anyio.lowlevel
import httpx
import pytest
import respx
from litestar.testing import AsyncTestClient
from msgspec import structs
from PIL import Image

from speis.app import create_app
from speis.config import Settings
from speis.receipts import collect, gemini, haiku, photo, routes
from speis.receipts.collect import (
    Collector,
    OcrRead,
    Reader,
    answer,
    redact_in_worker,
)
from speis.receipts.gemini import API
from speis.receipts.lines import ItemsMissing, ReceiptLine
from speis.receipts.locate import PhotoBox
from speis.receipts.model_read import ModelAnswer
from speis.receipts.photo import Photo
from speis.receipts.redact import _identifiers, redacted_text
from speis.receipts.stores import PHOTO_PARSERS, StoreReceipt, parse_text
from tests.conftest import PUBLIC_URL, FakeGoogle, sign_in
from tests.stock_helpers import Home, receipt_pdf, text_pdf
from tests.test_redact_receipt import _receipt_on_background as receipt_photo

# Photo text, with two spaces between the columns as OCR puts them.
REWE_TEXT = "REWE Markt GmbH\nEUR\nH-MILCH  1,09 B\nSUMME  EUR  1,09"
EDEKA_TEXT = "Wir lieben Lebensmittel\nHerz.Rosenbrö 1,59 € X 3 EUR"
MODEL_READ = StoreReceipt([ReceiptLine("H-MILCH", "H-MILCH", 2, 109)], store="rewe")


class FakeBucket:
    def __init__(self) -> None:
        self.objects: dict[str, bytes] = {}

    async def put(self, key: str, body: bytes, content_type: str) -> None:
        self.objects[key] = body

    async def record(self) -> dict[str, Any]:
        """The first `record.json` written, once it is there."""
        with anyio.fail_after(5):
            while True:
                for key, body in self.objects.items():
                    if key.endswith("/record.json"):
                        return json.loads(body)
                await anyio.sleep(0.01)


async def reads_milk(images: list[Photo]) -> ModelAnswer:
    return ModelAnswer(MODEL_READ, {"input_tokens": 1500, "output_tokens": 300})


async def fails(images: list[Photo]) -> ModelAnswer:
    raise RuntimeError("overloaded")


@pytest.fixture
def bucket() -> FakeBucket:
    return FakeBucket()


@asynccontextmanager
async def member(
    settings: Settings, fake_google: FakeGoogle, collector: Collector | None, name: str
) -> AsyncIterator[Home]:
    async with AsyncTestClient(
        app=create_app(settings, collector=collector), base_url=PUBLIC_URL
    ) as client:
        client.follow_redirects = False
        client.headers["origin"] = PUBLIC_URL
        response = await sign_in(
            client, fake_google, sub=f"sub-{name}", email=f"{name}@example.com"
        )
        assert response.status_code == 302
        yield await Home.of(client)


@pytest.fixture
async def anna(
    settings: Settings, fake_google: FakeGoogle, bucket: FakeBucket
) -> AsyncIterator[Home]:
    collector = Collector(bucket, {"model-a": fails, "model-b": reads_milk})
    async with member(settings, fake_google, collector, "anna") as home:
        yield home


def jpeg(content: bytes) -> Photo:
    return Photo(content, "image/jpeg", "jpg")


def ocr_reads(monkeypatch: pytest.MonkeyPatch, text: str) -> None:
    """Our OCR reads `text` from any upload, without the seconds the real OCR takes."""

    async def run_inline[T](job: Callable[[], T], *_: object) -> T:
        return job()

    monkeypatch.setattr(routes, "in_worker", run_inline)
    monkeypatch.setattr(routes, "photo_read", lambda _: photo.PhotoRead(text, []))
    monkeypatch.setattr(routes, "check_photo", lambda images: list(map(jpeg, images)))


async def test_the_member_gets_the_first_model_that_reads_the_photo(
    anna: Home, bucket: FakeBucket, monkeypatch: pytest.MonkeyPatch
) -> None:
    ocr_reads(monkeypatch, REWE_TEXT)

    response = await anna.read_receipt_photo(b"first", b"second")

    assert response.status_code == 200
    assert [(item["name"], item["units"]) for item in response.json()["items"]] == [("H-MILCH", 2)]
    record = await bucket.record()
    folder = f"receipts/{anna.id}/{response.json()['capture_id']}"
    assert record["id"] == response.json()["capture_id"]
    assert bucket.objects[f"{folder}/1.jpg"] == b"first"
    assert bucket.objects[f"{folder}/2.jpg"] == b"second"
    assert record["household_id"] == anna.id
    assert record["images"] == 2
    assert record["redacted"] is False
    assert record["answered_by"] == "model-b"
    assert record["ocr"]["text"] == REWE_TEXT
    assert record["ocr"]["receipt"]["store"] == "rewe"
    assert record["ocr"]["error"] is None
    model_a, model_b = record["models"]
    assert model_a["model"] == "model-a"
    assert model_a["receipt"] is None
    assert model_a["error"] == "RuntimeError"
    assert model_b["model"] == "model-b"
    assert model_b["receipt"]["lines"] == [
        {"text": "H-MILCH", "name": "H-MILCH", "units": 2, "unit_price_cents": 109}
    ]
    assert model_b["billed"] == {"input_tokens": 1500, "output_tokens": 300}


@pytest.mark.parametrize("text", ["A" * 256001, "A\n" * 4001], ids=["characters", "lines"])
def test_collection_refuses_oversized_ocr_before_parsing(
    text: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(routes, "photo_read", lambda _: photo.PhotoRead(text, []))
    assert routes._capture_job([b"photo"])[0] == OcrRead("", None, "receipt_too_large")


async def test_a_model_reads_a_photo_no_parser_reads(
    anna: Home, bucket: FakeBucket, monkeypatch: pytest.MonkeyPatch
) -> None:
    ocr_reads(monkeypatch, EDEKA_TEXT)

    response = await anna.read_receipt_photo(b"edeka")

    assert response.status_code == 200
    assert [item["name"] for item in response.json()["items"]] == ["H-MILCH"]
    record = await bucket.record()
    assert record["ocr"] == {"text": EDEKA_TEXT, "receipt": None, "error": "unsupported_receipt"}
    assert record["answered_by"] == "model-b"


async def test_a_photo_that_a_model_read_incompletely_is_kept_with_the_places_our_ocr_found(
    settings: Settings, fake_google: FakeGoogle, bucket: FakeBucket, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def reads_too_little(images: list[Photo]) -> ModelAnswer:
        return ModelAnswer(structs.replace(MODEL_READ, missing=ItemsMissing(1)), {})

    corners = ((0.1, 0.3), (0.5, 0.3), (0.5, 0.32), (0.1, 0.32))
    row = [photo.Word("H-MILCH", 0, 0, 0, boxes=(PhotoBox(0, corners),))]

    async def in_worker(*_: object) -> tuple[OcrRead, routes.Rows]:
        return collect.ocr_read(EDEKA_TEXT), [row]

    monkeypatch.setattr(routes, "in_worker", in_worker)
    image = BytesIO()
    Image.new("RGB", (60, 80), "white").save(image, "JPEG")
    async with member(
        settings, fake_google, Collector(bucket, {"model": reads_too_little}), "finn"
    ) as home:
        response = await home.client.post(
            f"/api/households/{home.id}/receipts/photo",
            params={"save": "true"},
            files=[("file", ("bon.jpg", image.getvalue(), "image/jpeg"))],
        )
        read = response.json()
        opened = await home.get_json(f"receipts/waiting/{read['waiting_id']}")

    assert (await bucket.record())["answered_by"] == "model"
    assert [item["boxes"] for item in read["items"]] == [
        [{"page": 0, "corners": [list(point) for point in corners]}]
    ]
    assert len(read["photos"]) == 1
    assert opened == read


async def test_a_model_that_sees_no_receipt_is_recorded_with_what_it_billed(
    settings: Settings, fake_google: FakeGoogle, bucket: FakeBucket, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def no_receipt(images: list[Photo]) -> ModelAnswer:
        return ModelAnswer(None, {"input_tokens": 1500, "output_tokens": 20})

    ocr_reads(monkeypatch, REWE_TEXT)
    collector = Collector(bucket, {"model-a": no_receipt, "model-b": reads_milk})
    async with member(settings, fake_google, collector, "carl") as home:
        response = await home.read_receipt_photo(b"photo")

    assert response.status_code == 200
    record = await bucket.record()
    assert record["answered_by"] == "model-b"
    model_a = record["models"][0]
    assert (model_a["receipt"], model_a["error"]) == (None, "not_a_receipt")
    assert model_a["billed"] == {"input_tokens": 1500, "output_tokens": 20}


@pytest.mark.parametrize(
    ("text", "status", "answered_by"),
    [(REWE_TEXT, 200, "ocr"), (EDEKA_TEXT, 422, None)],
    ids=["ours reads it", "no one reads it"],
)
async def test_our_read_answers_when_no_model_does_and_else_a_clearer_photo_is_asked_for(
    settings: Settings,
    fake_google: FakeGoogle,
    bucket: FakeBucket,
    monkeypatch: pytest.MonkeyPatch,
    text: str,
    status: int,
    answered_by: str | None,
) -> None:
    async def no_lines(images: list[Photo]) -> ModelAnswer:
        return ModelAnswer(StoreReceipt([], store="other"), {})

    ocr_reads(monkeypatch, text)
    collector = Collector(bucket, {"model-a": fails, "model-b": no_lines})
    async with member(settings, fake_google, collector, "ben") as home:
        response = await home.read_receipt_photo(b"photo")

    assert response.status_code == status
    if status == 422:
        assert response.json()["detail"] == "unreadable_photo"
    else:
        assert [(i["name"], i["units"]) for i in response.json()["items"]] == [("H-MILCH", 1)]
    assert (await bucket.record())["answered_by"] == answered_by


async def test_the_models_read_while_our_ocr_does(
    settings: Settings,
    fake_google: FakeGoogle,
    bucket: FakeBucket,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The test client runs the app on its own event loop, in another thread.
    model_started = threading.Event()
    ocr_saw_it: list[bool] = []

    async def model(images: list[Photo]) -> ModelAnswer:
        model_started.set()
        return ModelAnswer(MODEL_READ, {})

    async def in_worker(*_: object) -> tuple[OcrRead, routes.Rows]:
        ocr_saw_it.append(await anyio.to_thread.run_sync(model_started.wait, 5))
        return collect.ocr_read(REWE_TEXT), []

    monkeypatch.setattr(routes, "in_worker", in_worker)
    monkeypatch.setattr(routes, "check_photo", lambda images: list(map(jpeg, images)))
    async with member(settings, fake_google, Collector(bucket, {"model": model}), "cleo") as home:
        response = await home.read_receipt_photo(b"photo")

    assert response.status_code == 200
    assert ocr_saw_it == [True]


async def test_a_model_that_takes_too_long_is_recorded_as_timed_out(
    settings: Settings,
    fake_google: FakeGoogle,
    bucket: FakeBucket,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def slow(images: list[Photo]) -> ModelAnswer:
        await anyio.sleep(30)
        return ModelAnswer(MODEL_READ, {})

    monkeypatch.setattr(collect, "MODEL_SECONDS", 0.2)
    ocr_reads(monkeypatch, REWE_TEXT)
    collector = Collector(bucket, {"slow": slow, "model-b": reads_milk})
    async with member(settings, fake_google, collector, "dora") as home:
        with anyio.fail_after(10):
            response = await home.read_receipt_photo(b"photo")

    assert response.status_code == 200
    record = await bucket.record()
    assert record["answered_by"] == "model-b"
    assert "TimeoutError" in record["models"][0]["error"]


async def test_a_file_that_is_no_image_goes_to_no_model(
    settings: Settings, fake_google: FakeGoogle, bucket: FakeBucket
) -> None:
    asked: list[str] = []

    async def model(images: list[Photo]) -> ModelAnswer:
        asked.append("model")
        return ModelAnswer(MODEL_READ, {})

    async with member(settings, fake_google, Collector(bucket, {"model": model}), "emil") as home:
        response = await home.read_receipt_photo(b"no image")

    assert response.status_code == 422
    assert response.json()["detail"] == "not_an_image"
    assert asked == []
    assert bucket.objects == {}


def test_the_answer_is_the_first_read_with_lines_in_the_order() -> None:
    empty = collect.ModelRead("empty", 1.0, receipt=StoreReceipt([], store="other"))
    failed = collect.ModelRead("failed", 1.0, error="overloaded")
    read = collect.ModelRead("read", 1.0, receipt=MODEL_READ)
    ours = StoreReceipt([ReceiptLine("H-MILCH", "H-MILCH", 1, 109)], store="rewe")

    order = ["empty", "failed", "read", "ocr"]

    assert answer(order, [empty, failed, read], OcrRead("text", ours, None)) == ("read", MODEL_READ)
    assert answer(order, [empty, failed], OcrRead("text", ours, None)) == ("ocr", ours)
    assert answer(["ocr", "read"], [read], OcrRead("text", ours, None)) == ("ocr", ours)
    assert answer(["ocr", "read"], [read], OcrRead("text", None, "unsupported_receipt")) == (
        "read",
        MODEL_READ,
    )
    assert answer(order, [failed], OcrRead("text", None, "unsupported_receipt")) is None


async def submit(
    collector: Collector, ocr: OcrRead, content: bytes = b"photo"
) -> collect.Collected:
    async def local() -> OcrRead:
        return ocr

    return await collector.collect(uuid4(), [jpeg(content)], local)


async def written(collector: Collector, bucket: FakeBucket) -> dict[str, Any]:
    """The first capture the collector writes, once it has."""
    records: list[dict[str, Any]] = []
    async with anyio.create_task_group() as tasks:
        tasks.start_soon(collector.run)
        records.append(await bucket.record())
        tasks.cancel_scope.cancel()
    return records[0]


async def test_captures_beyond_the_waiting_limit_are_not_kept() -> None:
    release = anyio.Event()
    full = anyio.Event()

    class Blocked(FakeBucket):
        active = 0

        async def put(self, key: str, body: bytes, content_type: str) -> None:
            self.active += 1
            if self.active == collect.AT_ONCE:
                full.set()
            await release.wait()
            self.active -= 1
            await super().put(key, body, content_type)

    bucket = Blocked()
    collector = Collector(bucket, {})
    ocr = OcrRead("text", None, None)
    with anyio.fail_after(5):
        async with anyio.create_task_group() as tasks:
            tasks.start_soon(collector.run)
            for _ in range(collect.AT_ONCE):
                assert (await submit(collector, ocr)).capture_id
            await full.wait()
            for _ in range(collect.WAITING):
                assert (await submit(collector, ocr)).capture_id
                await anyio.lowlevel.checkpoint()
            assert (await submit(collector, ocr)).capture_id is None
            release.set()
            await bucket.record()
            assert (await submit(collector, ocr)).capture_id
            tasks.cancel_scope.cancel()


async def test_reviews_are_isolated_by_household(bucket: FakeBucket) -> None:
    collector = Collector(bucket, {})
    first, second, capture = uuid4(), uuid4(), uuid4()
    await collector.review(capture, first, [])
    await collector.review(capture, second, [])
    assert set(bucket.objects) == {
        f"receipts/{home}/{capture}/review.json" for home in (first, second)
    }


async def test_a_bucket_failure_loses_one_capture_not_the_collector() -> None:
    class Flaky(FakeBucket):
        failed = False

        async def put(self, key: str, body: bytes, content_type: str) -> None:
            if not self.failed:
                self.failed = True
                raise httpx.ConnectError("R2 is down")
            await super().put(key, body, content_type)

    bucket = Flaky()
    collector = Collector(bucket, {})
    ocr = OcrRead("text", None, "unsupported_receipt")
    await submit(collector, ocr, b"lost")
    await submit(collector, ocr, b"kept")

    with anyio.fail_after(5):
        async with anyio.create_task_group() as tasks:
            tasks.start_soon(collector.run)
            await bucket.record()
            tasks.cancel_scope.cancel()
    assert b"kept" in bucket.objects.values()


def gemini_answer(lines: list[str]) -> dict[str, Any]:
    return {
        "candidates": [
            {"content": {"parts": [{"text": json.dumps({"r": True, "s": "rewe", "l": lines})}]}}
        ],
        "usageMetadata": {"promptTokenCount": 1300, "candidatesTokenCount": 90},
    }


async def test_gemini_is_asked_again_while_it_is_overloaded(
    respx_mock: respx.Router, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(gemini, "WAITS", (0, 0))
    route = respx_mock.post(f"{API}/{gemini.MODEL}:generateContent")
    route.side_effect = [
        httpx.Response(503),
        httpx.Response(429),
        httpx.Response(200, json=gemini_answer(["H-MILCH|1|109"])),
    ]
    async with httpx.AsyncClient() as http:
        bucket = FakeBucket()
        collector = Collector(bucket, {"gemini": partial(gemini.read_photo, http, "key")})
        result = await submit(collector, OcrRead("", None, None))
        record = await written(collector, bucket)
    receipt = result.receipt
    assert receipt is not None
    billed = record["models"][0]["billed"]

    assert receipt.lines == [ReceiptLine("H-MILCH", "H-MILCH", 1, 109)]
    assert billed == {"promptTokenCount": 1300, "candidatesTokenCount": 90}


async def test_gemini_gives_up_after_three_overloaded_answers(
    respx_mock: respx.Router, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(gemini, "WAITS", (0, 0))
    route = respx_mock.post(f"{API}/{gemini.MODEL}:generateContent")
    route.respond(503)

    async with httpx.AsyncClient() as http:
        collector = Collector(FakeBucket(), {"gemini": partial(gemini.read_photo, http, "key")})
        result = await submit(collector, OcrRead("", None, None))
        assert result.receipt is None
    assert route.call_count == 3


async def test_a_capture_of_no_models_keeps_the_photo_and_our_read() -> None:
    bucket = FakeBucket()
    collector = Collector(bucket, {})

    await submit(collector, OcrRead("text", None, "unsupported_receipt"))
    record = await written(collector, bucket)

    assert record["models"] == []
    assert len(bucket.objects) == 2


PAID_TEXT = (
    "REWE Markt GmbH\nEUR\nKunde Anna Muster\nH-MILCH  1,09 B\nSUMME  EUR  1,09\n"
    "Geg. Mastercard  EUR  1,09\nPAN ************1234\nTSE-Signatur: Kqp1/PANY\nTerminal 99887766"
)


def redacting(bucket: FakeBucket, redacts: bool, seen: list[list[bytes]]) -> Collector:
    async def redact(images: list[Photo]) -> list[Photo] | None:
        return [jpeg(b"blanked " + image.content) for image in images] if redacts else None

    async def reads(images: list[Photo]) -> ModelAnswer:
        seen.append([i.content for i in images])
        return ModelAnswer(MODEL_READ, {})

    readers: dict[str, Reader] = {"model-a": reads}
    return Collector(bucket, readers, redact)


async def test_a_redacted_photo_is_read_and_kept_cut_at_its_total() -> None:
    bucket = FakeBucket()
    seen: list[list[bytes]] = []
    collector = redacting(bucket, True, seen)
    receipt = parse_text(PAID_TEXT, PHOTO_PARSERS)
    assert receipt.lines[0].name == "KUNDE ANNA MUSTER"

    await submit(collector, OcrRead(PAID_TEXT, receipt, None))
    record = await written(collector, bucket)

    assert seen == [[b"blanked photo"]]
    assert "muster" not in json.dumps(record).lower()
    assert record["redacted"] is True
    assert record["ocr"]["text"] == (
        "REWE Markt GmbH\nEUR\nH-MILCH  1,09 B\nSUMME  EUR  1,09\nGeg. Mastercard  EUR  1,09"
    )
    assert b"blanked photo" in bucket.objects.values()
    assert b"photo" not in bucket.objects.values()
    assert record["ocr"]["error"] is None
    assert [line["text"] for line in record["ocr"]["receipt"]["lines"]] == ["H-MILCH"]


# EDEKA's app receipt of one line is read by its footer, which redaction cuts.
FOOTER_TEXT = "MILCH 1,00€\nSumme 1,00 €\nVielen Dank für deinen Einkauf!"


async def test_a_redacted_capture_stores_what_our_ocr_reads_of_the_kept_text() -> None:
    bucket = FakeBucket()
    collector = redacting(bucket, True, [])
    receipt = parse_text(FOOTER_TEXT, PHOTO_PARSERS)

    assert (await submit(collector, OcrRead(FOOTER_TEXT, receipt, None))).capture_id
    record = await written(collector, bucket)

    assert record["answered_by"] == "model-a"
    assert record["ocr"]["receipt"] is None
    assert record["ocr"]["error"] == "unsupported_receipt"


async def test_our_answer_stays_when_redaction_cuts_what_it_was_read_by(
    settings: Settings, fake_google: FakeGoogle, bucket: FakeBucket, monkeypatch: pytest.MonkeyPatch
) -> None:
    ocr_reads(monkeypatch, FOOTER_TEXT)

    async def redact(images: list[Photo]) -> list[Photo]:
        return [jpeg(b"blanked")]

    async with member(settings, fake_google, Collector(bucket, {}, redact), "otto") as home:
        response = await home.read_receipt_photo(b"photo")
    assert response.status_code == 200
    assert [item["name"] for item in response.json()["items"]] == ["MILCH"]
    assert response.json()["capture_id"] is None


@pytest.mark.parametrize(
    ("text", "redacts"),
    [(PAID_TEXT, False), ("REWE Markt GmbH\nH-MILCH  1,09 B\nPAN ************1234", True)],
    ids=["no total on the image", "no total in the text"],
)
async def test_a_photo_that_cannot_be_redacted_is_not_kept(text: str, redacts: bool) -> None:
    bucket = FakeBucket()
    seen: list[list[bytes]] = []
    collector = redacting(bucket, redacts, seen)

    assert (await submit(collector, OcrRead(text, None, "unsupported_receipt"))).capture_id is None
    assert seen == ([[b"blanked photo"]] if redacts else [])


async def test_removed_ocr_rows_cannot_be_echoed_in_a_review(
    settings: Settings, fake_google: FakeGoogle, bucket: FakeBucket, monkeypatch: pytest.MonkeyPatch
) -> None:
    ocr_reads(monkeypatch, PAID_TEXT)

    async def redact(images: list[Photo]) -> list[Photo]:
        return [jpeg(b"blanked")]

    async with member(settings, fake_google, Collector(bucket, {}, redact), "otto") as home:
        response = await home.read_receipt_photo(b"photo")
    assert response.status_code == 200
    assert response.json()["capture_id"] is None


def test_ocr_text_is_cut_after_the_total_and_the_safe_line_below_it() -> None:
    assert redacted_text("ALDI\n2 Artikel\nSumme 3,48\n2 Artikel\nKartenzahlung 4111\nTSE") == (
        "ALDI\n2 Artikel\nSumme 3,48\n2 Artikel"
    )
    assert redacted_text("Milch 1,19\nZwischensumme 1,19\nZu zahlen\n1,19\nIBAN DE12") == (
        "Milch 1,19\nZwischensumme 1,19\nZu zahlen\n1,19"
    )
    assert redacted_text("Milch 1,19\nZwischensumme 1,19") is None


def test_a_table_header_naming_its_total_column_is_not_the_total() -> None:
    invoice = (
        "Kundennummer 4711\n"
        "Menge Bezeichnung MwSt. Preis/Stk. Gesamt\n"
        "2 Linsensuppe 7% 2,49 € 4,98 €\n"
        "1 Dinkelnudeln 7% 1,99 € 1,99 €\n"
        "Gesamtsumme inkl. MwSt.: 6,97 €\n"
        "IBAN DE00 1234"
    )
    assert redacted_text(invoice) == "\n".join(invoice.splitlines()[1:5])
    # A total label that names columns too is still the total when its amount is the next line.
    split = "Milch 1,19\nSumme (1 Artikel inkl. MwSt.)\n1,19 €\nKartenzahlung 4111222233334444"
    assert redacted_text(split) == "Milch 1,19\nSumme (1 Artikel inkl. MwSt.)\n1,19 €"
    swiss = split.replace("€", "CHF")
    assert redacted_text(swiss) == "Milch 1,19\nSumme (1 Artikel inkl. MwSt.)\n1,19 CHF"
    spaced = split.replace("\n1,19 €", "\n\n1,19 €")
    assert redacted_text(spaced) == "Milch 1,19\nSumme (1 Artikel inkl. MwSt.)\n\n1,19 €"
    for amount in ("1,19 € A", "1,19 €A", "1,19 € 1", "1,19 €7"):
        coded = split.replace("1,19 €\n", f"{amount}\n") + "\nGesamt Ersparnis 0,10"
        assert redacted_text(coded) == f"Milch 1,19\nSumme (1 Artikel inkl. MwSt.)\n{amount}"
    # A total that counts its articles is one whatever follows it.
    unread = split.replace("1,19 €\n", "l,l9 €\n") + "\nGesamt Ersparnis 0,10"
    assert redacted_text(unread) == "Milch 1,19\nSumme (1 Artikel inkl. MwSt.)"
    # A payment line holds the amount too, and is not the total's.
    for gap in ("\n", "\n\n"):
        paid = f"Milch 1,19\nSumme{gap}Debitkarte 4111222233334444 1,19 EUR"
        assert redacted_text(paid) == "Milch 1,19\nSumme"


def test_a_customer_number_is_dropped_however_it_is_printed() -> None:
    rows = "Bezeichnung Menge Gesamt\nButter 1 1,99 €\nGesamt 1,99 €"
    assert redacted_text(f"Kundennummer4711\n{rows}") == rows
    assert redacted_text(f"Kundennummer:\n4711\n{rows}") == rows
    assert redacted_text(f"Kundennummer:\n123 456 789\n{rows}") == rows
    assert redacted_text(f"Kundennummer:\n123.456.789\n{rows}") == rows
    # OCR can split the number into groups, or leave a blank line below its label.
    assert redacted_text(f"Kundennummer:\n4711\n0815\n{rows}") == rows
    assert redacted_text(f"Kundennummer:\n123\n456\n789\n{rows}") == rows
    assert redacted_text(f"Kundennummer:\n12\n345\n678\n{rows}") == rows
    assert redacted_text(f"Kundennummer:\n\n4711\n{rows}") == f"\n{rows}"
    # A row below a label is kept when it is no bare identifier.
    assert redacted_text(f"Kunde:\nMilch 1,19\n{rows}") == f"Milch 1,19\n{rows}"


def test_an_identifier_between_the_rows_and_the_total_is_dropped() -> None:
    table = "Bezeichnung Menge Gesamt\nButter 1 1,99 €\n{}Gesamt 1,99 €"
    for identifier in (
        "Kundennummer:\nABC-123456",
        "Kundennummer:\nABC-123 456",
        "Kunden Nummer: 12345678",
        "Kundenkarte 12345678901234",
        "Kundenkarten-Nr. 1234 5678",
        "Kundenkarte 123 456 789",
        "Kundenkarte 12.345.678",
        "Kundenkarte:\n12345678",
        "Kundenkarte\n1234\n5678",
        "IBAN:\nGB82 WEST 1234 5698 7654 32",
        "Kartenzahlung 4111222233334444",
        "Kartenzahlung 4111 2222 3333 4444",
    ):
        assert redacted_text(table.format(f"{identifier}\n")) == table.format("")
    # A barcode is no card number, and goods below a label are no identifier.
    for row in (
        "Milch 4001234567890 1,19\n",
        "GTIN 14001234567898 Milch 14,28 €\n",
        "Kundenkartenrabatt -0,20 A\n",
        "Kundenkarte Rabatt -0,20 A\n",
        "Kundenkarte -0,20 A\n",
        "Kundenkarte 10.00\n",
        "Kunde:\nMEHL 500g\n",
        "Kunde:\nMEHL 1050\n1,99 €\n",
    ):
        assert redacted_text(table.format(row)) == table.format(row.removeprefix("Kunde:\n"))


def test_a_payment_line_below_the_total_is_kept_only_without_a_card_number() -> None:
    total = "Milch 1,19\nSumme\n1,19 €"
    for payment in (
        "Visa 41 11 22 22 33 33 44 44",
        "Visa ****12 34",
        "Visa 4111 1,19 EUR",
        "Visa •••• 12341,19 EUR",
    ):
        assert redacted_text(f"{total}\n{payment}") == total
    for payment in ("Visa 1,19 EUR", "Bar 20,00", "Geg. BAR 1.020,00 EUR"):
        assert redacted_text(f"{total}\n{payment}") == f"{total}\n{payment}"


def test_every_fragment_of_an_identifier_is_flagged_but_not_the_count_of_the_next_row() -> None:
    iban = ["IBAN", "DE89", "3704", "0044", "0532", "0130", "00"]
    assert _identifiers([iban, ["2", "Milch", "1,19"]]) == [[True] * 7, [False] * 3]
    assert _identifiers([["Kundenkarte", "1234", "5678"]]) == [[True] * 3]
    assert _identifiers([["Kundenkartenrabatt", "-0,20", "A"]]) == [[False] * 3]
    assert _identifiers([["IBAN", "GB82", "WEST", "1234", "56"]]) == [[True] * 5]
    assert _identifiers([["Kundennummer:"], ["12", "345", "678"]]) == [[True], [True] * 3]
    assert _identifiers([["Kundennummer:"], ["4711", "Filiale"]]) == [[True], [True, False]]


@pytest.mark.ocr
async def test_images_are_redacted_up_to_the_one_with_the_total() -> None:
    items = receipt_photo(["LIDL MARKT", "EUR", "Milch 1,19 A", "Butter 2,29 A"])
    total = receipt_photo(
        ["Kaese 3,49 A", "SUMME EUR 6,97", "PAN 4111222233334444", "TSE Signatur ABCDEF99"]
    )
    after = receipt_photo(["Terminal 99887766", "Vielen Dank"])

    redacted = await redact_in_worker(routes.check_photo([items, total, after]))

    assert redacted is not None
    assert len(redacted) == 2
    text = await anyio.to_process.run_sync(photo.photo_text, [i.content for i in redacted])
    assert "Butter" in text
    assert "6,97" in text
    assert "4111222233334444" not in text
    assert "ABCDEF99" not in text
    assert await redact_in_worker(routes.check_photo([items])) is None


def reviewed_line(**changes: Any) -> dict[str, Any]:
    line = {
        "text": "H-MILCH",
        "name": "H-MILCH",
        "read_units": 1,
        "units": 2,
        "offered": "suggested",
        "offered_food_id": str(uuid4()),
        "offered_variant": None,
        "outcome": "added",
        "food_id": str(uuid4()),
        "food_name": "Milch",
        "variant": "H-Milch",
    }
    return {**line, **changes}


async def test_the_review_of_a_collected_photo_goes_next_to_it(
    anna: Home, bucket: FakeBucket, monkeypatch: pytest.MonkeyPatch
) -> None:
    ocr_reads(monkeypatch, REWE_TEXT)
    capture_id = (await anna.read_receipt_photo(b"photo")).json()["capture_id"]
    lines = [
        reviewed_line(),
        reviewed_line(
            text="PFAND",
            name="PFAND",
            outcome="not_food",
            food_id=None,
            food_name=None,
            variant=None,
        ),
    ]

    response = await anna.client.put(
        f"/api/households/{anna.id}/receipts/captures/{capture_id}/review", json={"lines": lines}
    )

    assert response.status_code == 204
    review = json.loads(bucket.objects[f"receipts/{anna.id}/{capture_id}/review.json"])
    assert review["capture_id"] == capture_id
    assert review["household_id"] == anna.id
    assert review["lines"] == lines
    assert (await bucket.record())["id"] == capture_id


@pytest.mark.parametrize(
    "changes",
    [
        {"outcome": "maybe"},
        {"outcome": "not_food"},
        {"outcome": "no_food", "food_id": None, "food_name": None},
        {"food_id": None},
        {"outcome": "unchecked", "food_name": None},
        {"offered": "unknown"},
        {"offered": "known", "offered_food_id": None},
        {"offered": "not_food", "offered_food_id": None, "offered_variant": "Bio"},
        {"offered_variant": "Bio"},
    ],
)
async def test_a_review_requires_consistent_offers_and_outcomes(
    anna: Home, bucket: FakeBucket, changes: dict
) -> None:
    response = await anna.client.put(
        f"/api/households/{anna.id}/receipts/captures/{uuid4()}/review",
        json={"lines": [reviewed_line(**changes)]},
    )

    assert response.status_code == 400
    assert bucket.objects == {}


async def test_without_collection_a_photo_has_no_capture_and_takes_no_review(
    settings: Settings, fake_google: FakeGoogle, monkeypatch: pytest.MonkeyPatch
) -> None:
    ocr_reads(monkeypatch, REWE_TEXT)
    async with member(settings, fake_google, None, "fritz") as home:
        read = await home.read_receipt_photo(b"photo")
        review = await home.client.put(
            f"/api/households/{home.id}/receipts/captures/{uuid4()}/review",
            json={"lines": [reviewed_line()]},
        )

    assert read.status_code == 200
    assert read.json()["capture_id"] is None
    assert review.status_code == 404


def configured(settings: Settings, **changes: Any) -> Settings:
    return structs.replace(
        settings,
        r2_endpoint="https://account.r2.cloudflarestorage.com",
        r2_bucket="receipts",
        r2_access_key_id="id",
        r2_secret_access_key="secret",
        receipt_readers=("haiku", "ocr", "gemini"),
        **changes,
    )


@pytest.mark.parametrize(
    ("keys", "order"),
    [
        ({}, ["ocr"]),
        ({"anthropic_api_key": "a"}, [haiku.MODEL, "ocr"]),
        ({"gemini_api_key": "g"}, ["ocr", gemini.MODEL]),
        ({"anthropic_api_key": "a", "gemini_api_key": "g"}, [haiku.MODEL, "ocr", gemini.MODEL]),
    ],
)
async def test_collector_skips_missing_keys(
    settings: Settings, keys: dict, order: list[str]
) -> None:
    async with collect.collector_for(configured(settings, **keys)) as collector:
        assert collector is not None
        assert collector.order == order


async def test_a_large_png_goes_to_both_providers_and_storage_shrunk_and_clients_close(
    settings: Settings, respx_mock: respx.Router, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Anthropic uses a separate transport, intercept its call at the SDK boundary.
    # A PNG the phone could not shrink, larger than the models need.
    buffer = BytesIO()
    Image.new("RGB", (4000, 1000), "white").save(buffer, "PNG")
    content = buffer.getvalue()
    google = respx_mock.post(f"{API}/{gemini.MODEL}:generateContent").respond(
        json=gemini_answer([])
    )
    uploaded_record = anyio.Event()

    def upload(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/record.json"):
            uploaded_record.set()
        return httpx.Response(200)

    puts = respx_mock.put().mock(side_effect=upload)
    http = httpx.AsyncClient()
    anthropic = collect.anthropic.AsyncAnthropic(api_key="a")
    stream = Mock(side_effect=haiku.Refused)
    monkeypatch.setattr(anthropic.messages, "stream", stream)
    monkeypatch.setattr(collect.anthropic, "AsyncAnthropic", lambda **kwargs: anthropic)
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: http)

    async def local() -> OcrRead:
        return OcrRead("", None, None)

    with anyio.fail_after(5):
        async with collect.collector_for(
            configured(settings, anthropic_api_key="a", gemini_api_key="g")
        ) as collector:
            assert collector
            await collector.collect(uuid4(), routes.check_photo([content]), local)
            await uploaded_record.wait()
    assert http.is_closed
    assert anthropic.is_closed()
    sent = json.loads(google.calls.last.request.content)["contents"][0]["parts"][0]["inlineData"]
    assert sent["mimeType"] == "image/jpeg"
    assert Image.open(BytesIO(base64.b64decode(sent["data"]))).size == (photo.LONG_EDGE, 500)
    block = stream.call_args.kwargs["messages"][0]["content"][0]
    assert block["source"]["media_type"] == "image/jpeg"
    assert block["source"]["data"] == sent["data"]
    uploaded = puts.calls[0].request
    assert uploaded.url.path.endswith("/1.jpg")
    assert uploaded.headers["content-type"] == "image/jpeg"
    assert uploaded.content == base64.b64decode(sent["data"])


@pytest.mark.parametrize("stall", ["redaction", "model", "ocr"])
async def test_request_deadline_preserves_completed_reads(
    stall: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(collect, "READ_SECONDS", 0.15)
    seen = []

    async def redact(images: list[Photo]) -> list[Photo]:
        await anyio.sleep(0.02)
        if stall == "redaction":
            await anyio.sleep_forever()
        return [jpeg(b"safe")]

    async def model(images: list[Photo]) -> ModelAnswer:
        seen.extend(images)
        if stall == "model":
            await anyio.sleep_forever()
        return ModelAnswer(MODEL_READ, {})

    async def local() -> OcrRead:
        if stall == "ocr":
            await anyio.sleep_forever()
        return OcrRead(REWE_TEXT, parse_text(REWE_TEXT, PHOTO_PARSERS), None)

    bucket = FakeBucket()
    collector = Collector(bucket, {"model": model}, redact)
    with anyio.fail_after(3):
        result = await collector.collect(uuid4(), [jpeg(b"one"), jpeg(b"two")], local)
    assert result.receipt
    assert result.receipt.lines[0].units == (2 if stall == "ocr" else 1)
    assert seen == ([] if stall == "redaction" else [jpeg(b"safe")])
    if stall == "model":
        assert "TimeoutError" in (await written(collector, bucket))["models"][0]["error"]
    else:
        assert result.capture_id is None


async def test_search_and_review_limits_are_independent() -> None:
    keys = [ReceiptLine(str(i), str(i), 1) for i in range(201)]
    counter = ReceiptLine(None, "BELEG WURST/SCHINKEN", 1)

    async def too_many_keys(images: list[Photo]) -> ModelAnswer:
        return ModelAnswer(StoreReceipt(keys, store="other"), {})

    async def long_receipt(images: list[Photo]) -> ModelAnswer:
        return ModelAnswer(StoreReceipt([*keys[:200], counter], store="edeka"), {})

    collector = Collector(FakeBucket(), {"too_many": too_many_keys, "long": long_receipt})
    result = await submit(collector, OcrRead("", MODEL_READ, None))
    assert result.receipt and result.receipt.store == "edeka"
    assert result.capture_id is None
    unkeyed = StoreReceipt([counter] * 201, store="edeka")
    result = await submit(Collector(FakeBucket(), {}), OcrRead("", unkeyed, None))
    assert result.receipt == unkeyed
    assert result.capture_id is None


def test_a_photo_with_a_second_picture_goes_out_as_a_jpeg() -> None:
    """Phones save HDR photos as MPO, a JPEG with a gain map. The models take no `image/mpo`."""
    out = BytesIO()
    first, second = Image.new("RGB", (8, 8), "white"), Image.new("RGB", (8, 8), "gray")
    first.save(out, "MPO", save_all=True, append_images=[second])

    assert Image.open(BytesIO(out.getvalue())).format == "MPO"
    assert routes.check_photo([out.getvalue()]) == [Photo(out.getvalue(), "image/jpeg", "jpg")]


def encoded(image: Image.Image, fmt: str, **options: Any) -> bytes:
    out = BytesIO()
    image.save(out, fmt, **options)
    return out.getvalue()


def test_a_photo_the_phone_shrank_goes_to_the_models_as_it_is() -> None:
    small = Photo(encoded(Image.new("RGB", (1500, 2000)), "JPEG"), "image/jpeg", "jpg")
    assert photo.for_models(small) is small


def test_a_photo_larger_than_ocr_reads_goes_to_the_models_upright_at_its_long_edge() -> None:
    exif = Image.Exif()
    exif[0x0112] = 6  # Turn a quarter clockwise: the 6000 x 3000 photo is 3000 x 6000 upright.
    raw = Image.new("RGB", (6000, 3000), "white")
    big = Photo(encoded(raw, "JPEG", exif=exif), "image/jpeg", "jpg")

    shrunk = photo.for_models(big)

    image = Image.open(BytesIO(shrunk.content))
    assert (shrunk.media_type, shrunk.suffix, image.format) == ("image/jpeg", "jpg", "JPEG")
    assert image.size == (1000, photo.LONG_EDGE)
    assert not image.getexif()


async def test_pdf_upload_uses_models_stores_capture_and_accepts_review(
    settings: Settings, fake_google: FakeGoogle, bucket: FakeBucket
) -> None:
    """A scanned PDF with no text layer falls back to configured PDF models, stores
    `receipt.pdf` and `record.json` with `kind='pdf'`, and accepts a review for `capture_id`."""
    scanned = text_pdf()
    model_receipt = StoreReceipt([ReceiptLine("HAFERMILCH", "Hafermilch", 2, 149)], store="penny")

    async def pdf_fails(content: bytes) -> ModelAnswer:
        raise RuntimeError("overloaded")

    async def pdf_reads(content: bytes) -> ModelAnswer:
        assert content == scanned
        return ModelAnswer(model_receipt, {"input_tokens": 400, "output_tokens": 50})

    collector = Collector(bucket, pdf_readers={"model-a": pdf_fails, "model-b": pdf_reads})
    async with member(settings, fake_google, collector, "nina") as home:
        response = await home.read_receipt(scanned)
        assert response.status_code == 200
        body = response.json()
        assert body["store"] == "penny"
        assert [(item["name"], item["units"]) for item in body["items"]] == [("Hafermilch", 2)]
        capture_id = body["capture_id"]
        assert capture_id is not None

        record = await bucket.record()
        folder = f"receipts/{home.id}/{capture_id}"
        assert bucket.objects[f"{folder}/receipt.pdf"] == scanned
        assert record["kind"] == "pdf"
        assert record["images"] == 0
        assert record["redacted"] is False
        assert record["answered_by"] == "model-b"
        assert record["ocr"]["error"] == "scanned_receipt"
        assert [m["model"] for m in record["models"]] == ["model-a", "model-b"]

        review = await home.client.put(
            f"/api/households/{home.id}/receipts/captures/{capture_id}/review",
            json={
                "lines": [
                    {
                        "text": "HAFERMILCH",
                        "name": "Hafermilch",
                        "read_units": 2,
                        "units": 2,
                        "offered": "unknown",
                        "offered_food_id": None,
                        "offered_variant": None,
                        "outcome": "no_food",
                        "food_id": None,
                        "food_name": None,
                        "variant": None,
                    }
                ]
            },
        )
        assert review.status_code == 204
        assert f"{folder}/review.json" in bucket.objects


async def test_pdf_upload_respects_receipt_models_order(
    settings: Settings, fake_google: FakeGoogle, bucket: FakeBucket
) -> None:
    """When `ocr` precedes models in `order`, the local PDF parser answers while the model still
    runs and is recorded."""
    rewe_pdf = receipt_pdf("H-MILCH  1,09 B")
    model_called = False

    async def pdf_model(content: bytes) -> ModelAnswer:
        nonlocal model_called
        model_called = True
        return ModelAnswer(MODEL_READ, {"tokens": 10})

    collector = Collector(bucket, order=["ocr", "model-a"], pdf_readers={"model-a": pdf_model})
    async with member(settings, fake_google, collector, "paul") as home:
        response = await home.read_receipt(rewe_pdf)

    assert response.status_code == 200
    assert model_called
    assert [(item["name"], item["units"]) for item in response.json()["items"]] == [("H-MILCH", 1)]
    record = await bucket.record()
    assert record["answered_by"] == "ocr"
    assert record["models"][0]["model"] == "model-a"


async def test_non_pdf_upload_fails_fast_without_calling_models_or_r2(
    settings: Settings, fake_google: FakeGoogle, bucket: FakeBucket
) -> None:
    called = False

    async def pdf_model(content: bytes) -> ModelAnswer:
        nonlocal called
        called = True
        return ModelAnswer(MODEL_READ, {})

    collector = Collector(bucket, pdf_readers={"model-a": pdf_model})
    async with member(settings, fake_google, collector, "mara") as home:
        response = await home.read_receipt(b"not a pdf at all")

    assert response.status_code == 422
    assert response.json()["detail"] == "not_a_pdf"
    assert not called
    assert bucket.objects == {}


async def test_redact_receipts_skips_sending_or_storing_unredacted_pdf(
    settings: Settings, fake_google: FakeGoogle, bucket: FakeBucket
) -> None:
    called = False

    async def pdf_model(content: bytes) -> ModelAnswer:
        nonlocal called
        called = True
        return ModelAnswer(MODEL_READ, {})

    async def redact(images: list[Photo]) -> list[Photo] | None:
        return images

    collector = Collector(bucket, redact=redact, pdf_readers={"model-a": pdf_model})
    async with member(settings, fake_google, collector, "finn") as home:
        ok = await home.read_receipt(receipt_pdf("H-MILCH  1,09 B"))
        scanned = await home.read_receipt(text_pdf())

    assert ok.status_code == 200
    assert ok.json()["capture_id"] is None
    assert scanned.status_code == 422
    assert scanned.json()["detail"] == "scanned_receipt"
    assert not called
    assert bucket.objects == {}


async def test_pdf_upload_returns_413_when_receipt_exceeds_search_budget_with_collector(
    settings: Settings, fake_google: FakeGoogle, bucket: FakeBucket
) -> None:
    huge = receipt_pdf(*(f"ARTIKEL {i}  1,09 B" for i in range(201)))

    async def pdf_none(content: bytes) -> ModelAnswer:
        return ModelAnswer(None, {})

    collector = Collector(bucket, pdf_readers={"model-a": pdf_none})
    async with member(settings, fake_google, collector, "otto") as home:
        response = await home.read_receipt(huge)

    assert response.status_code == 413
    assert response.json()["detail"] == "receipt_too_large"
