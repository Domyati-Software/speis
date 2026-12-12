"""Every real receipt in tests/receipts/corpus reads exactly as its expected.json says: a PDF's
text through the PDF parsers, images through the photo route with the real OCR. The README there
says how to add one."""

import json
from pathlib import Path
from typing import Any

import msgspec
import pytest

from scripts.blank_header import blanked_pages
from speis.receipts.stores import OTHER, PARSERS, PHOTO_PARSERS, UPLOAD_PARSERS, parse_receipt
from tests.conftest import MakeUser
from tests.stock_helpers import Home

CORPUS = Path(__file__).parent / "receipts" / "corpus"
RECEIPTS = sorted(path for path in CORPUS.iterdir() if path.is_dir())
TEXTS = [receipt for receipt in RECEIPTS if (receipt / "receipt.txt").exists()]
IMAGES = [receipt for receipt in RECEIPTS if receipt not in TEXTS]
PHOTO_TEXTS = [
    receipt
    for receipt in TEXTS
    if (store := receipt.name.split("-", 1)[0]) != OTHER and store in PHOTO_PARSERS
]


def expected(receipt: Path) -> dict[str, Any]:
    return json.loads((receipt / "expected.json").read_text())


def images(receipt: Path) -> list[bytes]:
    """The receipt's images in upload order: 1.jpg, 2.jpg …"""
    paths = sorted((p for p in receipt.iterdir() if p.stem.isdigit()), key=lambda p: int(p.stem))
    return [path.read_bytes() for path in paths]


@pytest.fixture
async def anna(make_user: MakeUser) -> Home:
    return await Home.of(await make_user("Anna"))


def _rows(parsed_lines: list[Any]) -> list[dict[str, Any]]:
    return [{"text": row.text, "name": row.name, "units": row.units} for row in parsed_lines]


@pytest.mark.parametrize("receipt", TEXTS, ids=lambda receipt: receipt.name)
def test_the_text_of_a_receipt_reads_as_expected(receipt: Path) -> None:
    store = receipt.name.split("-", 1)[0]
    parsers = UPLOAD_PARSERS if store == OTHER else PARSERS
    parsed = parse_receipt((receipt / "receipt.txt").read_text(), parsers)

    assert parsed.store == store
    assert msgspec.to_builtins({"rows": _rows(parsed.lines), "missing": parsed.missing}) == (
        expected(receipt)
    )


def test_ebon_corpus_receipts_extract_positive_unit_prices() -> None:
    for name in ("rewe-ebon", "kaufland-ebon", "edeka-b-ebon"):
        parsed = parse_receipt((CORPUS / name / "receipt.txt").read_text(), PARSERS)
        assert parsed.lines
        assert all(
            line.unit_price_cents is not None and line.unit_price_cents > 0 for line in parsed.lines
        )


@pytest.mark.ocr
@pytest.mark.parametrize("receipt", IMAGES, ids=lambda receipt: receipt.name)
async def test_the_images_of_a_receipt_read_as_expected(anna: Home, receipt: Path) -> None:
    """About 2 s per image on one core, plus loading the models in a new worker."""
    response = await anna.read_receipt_photo(*images(receipt))

    assert response.status_code == 200, response.text
    answer = response.json()
    assert answer["store"] == receipt.name.split("-", 1)[0]
    rows = [{key: item[key] for key in ("text", "name", "units")} for item in answer["items"]]
    assert {"rows": rows, "missing": answer["missing"]} == expected(receipt)


def products(receipt: str) -> list[tuple[str, int]]:
    """The rows with a key, each name without spaces: OCR spaces a name its own way, such as
    `W. SUESS SCHOKO` for the eBon's `W.SUESS SCHOKO`."""
    rows = expected(CORPUS / receipt)["rows"]
    return [(row["name"].replace(" ", ""), row["units"]) for row in rows if row["text"]]


def test_a_photo_of_a_rewe_receipt_reads_the_rows_of_its_ebon() -> None:
    assert products("rewe-sideways") == products("rewe-paper-ebon")


# The PDF prints counter goods by their category, so only the screenshots name them.
COUNTER_GOODS = {"CHARRUMPSTEAK", "HOFGLUECBRATWZG", "SALAMEMILANO"}


def test_the_screenshots_of_an_edeka_receipt_read_every_product_of_its_pdf() -> None:
    screenshots = [row for row in products("edeka-b") if row[0] not in COUNTER_GOODS]

    assert screenshots == products("edeka-b-ebon")


@pytest.mark.parametrize("receipt", PHOTO_TEXTS, ids=lambda receipt: receipt.name)
def test_the_text_of_a_receipt_reads_without_its_header(receipt: Path) -> None:
    lines = (receipt / "receipt.txt").read_text().splitlines()
    eur = next(i for i, line in enumerate(lines) if line.strip() == "EUR")
    parsed = parse_receipt("\n".join(lines[eur + 1 :]), PHOTO_PARSERS)

    assert parsed.store == receipt.name.split("-", 1)[0]
    assert msgspec.to_builtins({"rows": _rows(parsed.lines), "missing": parsed.missing}) == (
        expected(receipt)
    )


@pytest.mark.ocr
@pytest.mark.parametrize("receipt", IMAGES, ids=lambda receipt: receipt.name)
async def test_a_photo_of_a_receipt_reads_with_its_header_painted_out(
    anna: Home, receipt: Path
) -> None:
    want = expected(receipt)
    response = await anna.read_receipt_photo(*blanked_pages(receipt))

    assert response.status_code == 200, response.text
    answer = response.json()
    assert answer["store"] == receipt.name.split("-", 1)[0]
    assert answer["missing"] == want["missing"]
    if answer["store"] == "aldi":
        assert [(item["text"], item["units"]) for item in answer["items"]] == [
            (row["text"], row["units"]) for row in want["rows"]
        ]
    else:
        rows = [{key: item[key] for key in ("text", "name", "units")} for item in answer["items"]]
        assert rows == want["rows"]
