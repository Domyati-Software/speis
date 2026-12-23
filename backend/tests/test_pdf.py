"""PDF extraction, layout recovery, Form-XObject reconstruction, rotation/scaling, and upload
limits."""

import random
import time
from uuid import uuid4

import anyio.to_process
import pytest
from litestar.exceptions import ClientException

from speis.receipts import pdf, routes
from speis.receipts.collect import OCR, Collector
from tests.conftest import MakeUser
from tests.stock_helpers import Home, pdf_bytes, receipt_pdf, text_pdf


@pytest.fixture
async def anna(make_user: MakeUser) -> Home:
    return await Home.of(await make_user("Anna"))


def damaged(seed: int) -> bytes:
    """A small receipt with a few bytes changed. These seeds make pypdf raise errors that are
    not its own: AttributeError, TypeError and ValueError."""
    rng = random.Random(seed)
    raw = bytearray(receipt_pdf("MILCH  1,19 B"))
    for _ in range(rng.randint(1, 5)):
        at = rng.randrange(5, len(raw))
        raw[at] = rng.randrange(256)
    return bytes(raw)


def _positioned_pdf(
    entries: list[tuple[float, float, str]],
    *,
    ctm: str = "1 0 0 1 0 0",
    font_size: int = 8,
    rotate: int = 0,
) -> bytes:
    """Build a single-page PDF writing entries at `(x, y)` in the given content-stream order."""
    parts = [f"q {ctm} cm BT /F1 {font_size} Tf"]
    for x, y, text in entries:
        escaped = text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
        parts.append(f"1 0 0 1 {x} {y} Tm ({escaped}) Tj")
    parts.append("ET Q")
    stream = "\n".join(parts).encode()
    rotate_entry = f" /Rotate {rotate}" if rotate else ""
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        (
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 842]{rotate_entry} /Contents 4 0 R"
            " /Resources << /Font << /F1 5 0 R >> >> >>"
        ).encode(),
        f"<< /Length {len(stream)} >>\nstream\n".encode() + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>",
    ]
    return pdf_bytes(objects)


def _form_xobject_pdf(pages: list[list[tuple[int, int, str]]]) -> bytes:
    """Build a PDF whose pages embed positioned text inside `/Subtype /Form` XObjects."""
    objects: list[bytes] = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>",
    ]
    page_ids: list[str] = []
    for index, entries in enumerate(pages, start=1):
        parts = ["BT /F1 8 Tf"]
        for x, y, text in entries:
            escaped = text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
            parts.append(f"1 0 0 1 {x} {y} Tm ({escaped}) Tj")
        parts.append("ET")
        form_stream = "\n".join(parts).encode()
        xobj_id = len(objects) + 1
        form_header = (
            "<< /Type /XObject /Subtype /Form /BBox [0 0 600 842] "
            f"/Resources << /Font << /F1 3 0 R >> >> /Length {len(form_stream)} >>\nstream\n"
        ).encode()
        objects.append(form_header + form_stream + b"\nendstream")
        content_stream = f"q 1 0 0 1 0 0 cm /Xf{index} Do Q".encode()
        content_id = len(objects) + 1
        objects.append(
            f"<< /Length {len(content_stream)} >>\nstream\n".encode()
            + content_stream
            + b"\nendstream"
        )
        page_id = len(objects) + 1
        objects.append(
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 842] /Contents {content_id} 0 R "
            f"/Resources << /XObject << /Xf{index} {xobj_id} 0 R >> >> >>".encode()
        )
        page_ids.append(f"{page_id} 0 R")
    objects[1] = f"<< /Type /Pages /Kids [{' '.join(page_ids)}] /Count {len(page_ids)} >>".encode()
    return pdf_bytes(objects)


def _out_of_order_invoice_pdf(*, grocery: bool) -> bytes:
    if grocery:
        total = "14,98 EUR"
        rows = [
            (20, 570, "Bio Kaffeebohnen 1kg"),
            (280, 570, "1  10,00 EUR  7%  10,70 EUR  10,70 EUR"),
            (20, 558, "Hafermilch Barista 1l"),
            (280, 558, "2  2,00 EUR  7%  2,14 EUR  4,28 EUR"),
        ]
        vat = "7%  14,00 EUR  0,98 EUR"
    else:
        total = "15,99 EUR"
        rows = [
            (20, 570, "Schutzhuelle fuer Smartphone X"),
            (280, 570, "1  13,44 EUR  19%  15,99 EUR  15,99 EUR"),
            (20, 558, "ASIN: B0SYNTH99"),
        ]
        vat = "19%  13,44 EUR  2,55 EUR"
    return _positioned_pdf(
        [
            # Footer, VAT summary, and grand total intentionally appear before the item table.
            (20, 170, vat),
            (20, 200, f"Gesamtpreis  {total}"),
            (20, 600, "Beschreibung  Menge  Stueckpreis  USt. %  Stueckpreis  Zwischensumme"),
            (280, 588, "(ohne USt.)  (inkl. USt.)  (inkl. USt.)"),
            *rows,
            (20, 540, "Versandkosten"),
            (280, 540, "0,00 EUR  0,00 EUR  0,00 EUR"),
        ]
    )


def _invoice_page_entries(
    name: str, net: str, rate: str, gross: str, vat: str, asin: str
) -> list[tuple[int, int, str]]:
    return [
        # Footer, VAT summary, and grand total intentionally appear before the item table.
        (20, 170, f"{rate}  {net} EUR  {vat} EUR"),
        (20, 200, f"Gesamtpreis  {gross} EUR"),
        (20, 600, "Beschreibung  Menge  Stueckpreis  USt. %  Stueckpreis  Zwischensumme"),
        (280, 588, "(ohne USt.)  (inkl. USt.)  (inkl. USt.)"),
        (20, 570, name),
        (280, 570, f"1  {net} EUR  {rate}  {gross} EUR  {gross} EUR"),
        (20, 558, f"ASIN: {asin}"),
        (20, 540, "Versandkosten"),
        (280, 540, "0,00 EUR  0,00 EUR  0,00 EUR"),
    ]


@pytest.mark.parametrize("seed", [346, 448, 16046])
async def test_a_damaged_pdf_is_not_a_pdf(anna: Home, seed: int) -> None:
    response = await anna.read_receipt(damaged(seed))

    assert response.status_code == 422
    assert response.json()["detail"] == "not_a_pdf"


@pytest.mark.parametrize(
    "error", [KeyError, IndexError, NotImplementedError, TypeError, AttributeError, ValueError]
)
def test_any_error_while_reading_a_pdf_is_not_a_pdf(
    monkeypatch: pytest.MonkeyPatch, error: type[Exception]
) -> None:
    def broken(_: object) -> None:
        raise error

    monkeypatch.setattr(pdf, "PdfReader", broken)

    with pytest.raises(pdf.NotAPdf):
        pdf.pdf_text(receipt_pdf())


def test_only_the_first_pages_of_a_long_pdf_are_read() -> None:
    """Wolt attaches its terms of use after the receipt."""
    started = time.monotonic()
    text = pdf.pdf_text(text_pdf("A", pages=pdf.MAX_PAGES + 1))

    assert len(text.splitlines()) == pdf.MAX_PAGES
    assert time.monotonic() - started < 5


def test_a_single_line_pdf_page_falls_back_to_layout_extraction(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[str | None] = []

    class Page:
        def extract_text(self, extraction_mode: str | None = None) -> str:
            calls.append(extraction_mode)
            if extraction_mode == "layout":
                return "LINE 1\nLINE 2"
            return "X" * 250

    class Reader:
        def __init__(self, _: object) -> None:
            self.pages = [Page()]

    monkeypatch.setattr(pdf, "PdfReader", Reader)

    assert pdf.pdf_text(b"%PDF-1.4") == "LINE 1\nLINE 2"
    assert calls == [None, "layout"]


def test_visual_layout_preserves_lines_on_scaled_and_rotated_pdfs() -> None:
    scaled = _positioned_pdf(
        [
            (200, 7000, "Milch 1l  1,19 EUR"),
            (200, 6880, "Butter 250g  2,29 EUR"),
            (200, 6760, "Brot  3,00 EUR"),
        ],
        ctm="0.1 0 0 0.1 0 0",
        font_size=80,
    )
    assert pdf.pdf_text(scaled, layout=True).splitlines() == [
        "Milch 1l  1,19 EUR",
        "Butter 250g  2,29 EUR",
        "Brot  3,00 EUR",
    ]

    rotated = _positioned_pdf(
        [
            (20, 700, "Milch 1l  1,19 EUR"),
            (20, 688, "Butter 250g  2,29 EUR"),
        ],
        ctm="0 1 -1 0 600 0",
        font_size=8,
        rotate=90,
    )
    assert pdf.pdf_text(rotated, layout=True).splitlines() == [
        "Milch 1l  1,19 EUR",
        "Butter 250g  2,29 EUR",
    ]


async def test_an_out_of_order_grocery_invoice_pdf_falls_back_to_layout(anna: Home) -> None:
    response = await anna.read_receipt(_out_of_order_invoice_pdf(grocery=True))

    assert response.status_code == 200, response.text
    receipt = response.json()
    assert receipt["store"] == "other"
    assert [
        (item["name"], item["units"], item["unit_price_cents"]) for item in receipt["items"]
    ] == [
        ("Bio Kaffeebohnen 1kg", 1, 1070),
        ("Hafermilch Barista 1l", 2, 214),
    ]


async def test_an_out_of_order_non_grocery_invoice_pdf_is_rejected_as_not_grocery(
    anna: Home,
) -> None:
    response = await anna.read_receipt(_out_of_order_invoice_pdf(grocery=False))

    assert response.status_code == 422, response.text
    assert response.json()["detail"] == "not_a_grocery_receipt"


async def test_read_pdf_receipt_with_collector_falls_back_to_layout() -> None:
    class UnusedBucket:
        async def put(self, key: str, body: bytes, content_type: str) -> None:
            raise AssertionError(f"unexpected bucket write: {key}")

    collector = Collector(UnusedBucket(), order=[OCR])
    receipt, capture_id = await routes.read_pdf_receipt(
        _out_of_order_invoice_pdf(grocery=True), uuid4(), collector, kind="pdf"
    )
    assert capture_id is not None
    assert receipt.store == "other"
    assert [(line.name, line.units, line.unit_price_cents) for line in receipt.lines] == [
        ("Bio Kaffeebohnen 1kg", 1, 1070),
        ("Hafermilch Barista 1l", 2, 214),
    ]

    with pytest.raises(ClientException) as exc:
        await routes.read_pdf_receipt(
            _out_of_order_invoice_pdf(grocery=False), uuid4(), collector, kind="pdf"
        )
    assert exc.value.status_code == 422
    assert exc.value.detail == "not_a_grocery_receipt"


async def test_multi_invoice_form_xobject_pdf_keeps_only_grocery_sections(anna: Home) -> None:
    mouse = _invoice_page_entries(
        "Gaming-Maus optisch Schwarz", "26,05", "19%", "31,00", "4,95", "B0SYNTH10"
    )
    coffee = _invoice_page_entries(
        "Gemahlener Kaffee 300g", "14,01", "7%", "14,99", "0,98", "B0SYNTH12"
    )
    case = _invoice_page_entries(
        "Schutzhuelle fuer Smartphone X", "13,44", "19%", "15,99", "2,55", "B0SYNTH11"
    )

    mixed_mouse_first = _form_xobject_pdf([mouse, coffee])
    extracted = pdf.pdf_text(mixed_mouse_first, layout=True)
    assert "Gaming-Maus optisch Schwarz" in extracted
    assert "Gemahlener Kaffee 300g" in extracted

    for content in (mixed_mouse_first, _form_xobject_pdf([coffee, mouse])):
        response = await anna.read_receipt(content)
        assert response.status_code == 200, response.text
        receipt = response.json()
        assert receipt["store"] == "other"
        assert [
            (item["name"], item["units"], item["unit_price_cents"]) for item in receipt["items"]
        ] == [("Gemahlener Kaffee 300g", 1, 1499)]

    non_grocery_resp = await anna.read_receipt(_form_xobject_pdf([mouse, case]))
    assert non_grocery_resp.status_code == 422, non_grocery_resp.text
    assert non_grocery_resp.json()["detail"] == "not_a_grocery_receipt"


@pytest.mark.worker_process
async def test_a_pdf_that_takes_too_long_to_read_is_too_large(
    anna: Home, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A worker that starts slowly, as on a busy machine, uses up the deadline and is killed. So
    # it starts here, on the app's loop and with no deadline, and the reads find it running.
    anna.client.blocking_portal.call(anyio.to_process.run_sync, routes.check_photo, [])
    assert (await anna.read_receipt(receipt_pdf("MILCH  1,19 B"))).status_code == 200
    monkeypatch.setattr(routes, "READ_SECONDS", 1)
    slow = text_pdf(*["A"] * 400_000, compress=True)

    started = time.monotonic()
    response = await anna.read_receipt(slow)

    assert response.status_code == 413
    assert response.json()["detail"] == "receipt_too_large"
    assert time.monotonic() - started < 3


async def test_an_upload_over_the_limit_is_refused_as_too_large(anna: Home) -> None:
    response = await anna.read_receipt(b"%PDF-" + b"0" * routes.MAX_BYTES)

    assert response.status_code == 413
