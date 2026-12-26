"""Every real receipt in tests/receipts/corpus reads exactly as its expected.json says: a PDF's
text through the PDF parsers, images through the photo route with the real OCR. The README there
says how to add one."""

import asyncio
import json
import os
import subprocess
import sys
from collections.abc import Iterator
from concurrent.futures import Future, ThreadPoolExecutor
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any

import msgspec
import pytest
from anyio.from_thread import BlockingPortal, start_blocking_portal

from scripts.blank_header import blanked_pages
from speis.foods.till import till_of
from speis.receipts.lines import receipt_text
from speis.receipts.photo import OCR_THREADS
from speis.receipts.stores import OTHER, PARSERS, PHOTO_PARSERS, UPLOAD_PARSERS, parse_receipt
from tests.conftest import MakeUser
from tests.corpus import CORPUS, extended, receipt, receipt_id, with_extended
from tests.stock_helpers import Home

RECEIPTS = sorted(path for path in CORPUS.iterdir() if path.is_dir())
TEXTS = [receipt for receipt in RECEIPTS if (receipt / "receipt.txt").exists()]
IMAGES = [receipt for receipt in RECEIPTS if receipt not in TEXTS]
PHOTO_TEXTS = [
    receipt
    for receipt in TEXTS
    if (store := receipt.name.split("-", 1)[0]) != OTHER and store in PHOTO_PARSERS
]


def test_a_missing_extended_set_stops_the_tests_with_its_reason(tmp_path: Path) -> None:
    with pytest.raises(pytest.exit.Exception, match="captures:pull-eval"):
        extended(str(tmp_path / "missing"))


def test_an_extended_set_holds_only_approved_receipts(tmp_path: Path) -> None:
    with pytest.raises(pytest.exit.Exception, match="holds no receipt"):
        extended(str(tmp_path))

    approved = receipt(tmp_path / "rewe-0123456789ab", manifest=True)
    assert extended(str(tmp_path)) == [approved]

    (approved / "2.jpg").write_bytes(b"a page the manifest lacks")
    with pytest.raises(pytest.exit.Exception, match="not approved"):
        extended(str(tmp_path))


def test_an_extended_receipt_may_name_a_food_the_catalog_lacks(tmp_path: Path) -> None:
    """Before the fix that adds the food, on main: only its matching case fails."""
    labels = {"SALAMI": "omas_salami"}
    approved = receipt(tmp_path / "rewe-0123456789ab", labels=labels, manifest=True)

    assert extended(str(tmp_path)) == [approved]


def test_the_extended_marker_selects_the_extended_set_alone(tmp_path: Path) -> None:
    receipt(tmp_path / "rewe-0123456789ab", manifest=True)
    receipt(
        tmp_path / "kaufland-abcdef012345",
        text="Kaufland\nPreis EUR\nSALAMI 1,99 B\nSumme 1,99\n",
        manifest=True,
    )
    command = [sys.executable, "-m", "pytest", "--collect-only", "-q", "-p", "no:cacheprovider"]
    collected = subprocess.run(
        [*command, "-m", "extended", "tests/test_corpus.py", "tests/test_receipt_matching.py"],
        cwd=Path(__file__).parents[1],
        env=os.environ | {"SPEIS_EXTENDED_CORPUS": str(tmp_path)},
        capture_output=True,
        text=True,
        check=True,
    )

    assert [line for line in collected.stdout.splitlines() if "::" in line] == [
        "tests/test_corpus.py::test_the_text_of_a_receipt_reads_as_expected"
        "[extended-kaufland-abcdef012345]",
        "tests/test_corpus.py::test_the_images_of_a_receipt_read_as_expected"
        "[extended-rewe-0123456789ab]",
        "tests/test_receipt_matching.py::test_every_receipt_item_matches"
        "[extended-kaufland-abcdef012345]",
        "tests/test_receipt_matching.py::test_every_receipt_item_matches"
        "[extended-rewe-0123456789ab]",
    ]


def test_a_bad_extended_set_stops_only_the_corpus_suites(tmp_path: Path) -> None:
    command = [sys.executable, "-m", "pytest", "--collect-only", "-q", "-p", "no:cacheprovider"]
    collected = subprocess.run(
        [*command, "tests/captures"],
        cwd=Path(__file__).parents[1],
        env=os.environ | {"SPEIS_EXTENDED_CORPUS": str(tmp_path / "missing")},
        capture_output=True,
        text=True,
    )

    assert collected.returncode == 0, collected.stdout


def expected(receipt: Path) -> dict[str, Any]:
    return json.loads((receipt / "expected.json").read_text())


def images(receipt: Path) -> list[bytes]:
    """The receipt's images in upload order: 1.jpg, 2.jpg …"""
    paths = sorted((p for p in receipt.iterdir() if p.stem.isdigit()), key=lambda p: int(p.stem))
    return [path.read_bytes() for path in paths]


@pytest.fixture(scope="module")
def photo_portal() -> Iterator[BlockingPortal]:
    # Litestar runs requests on its portal's loop. Sharing that loop keeps AnyIO's
    # OCR worker warm while each case gets a fresh app, client and database.
    with start_blocking_portal() as portal:
        yield portal


type MaskedPages = dict[Path, Future[list[bytes]]]


@pytest.fixture(scope="module")
def masked_pages(request: pytest.FixtureRequest) -> Iterator[MaskedPages]:
    # Painting headers out needs a second OCR pass over the originals. Prepare
    # only selected inputs alongside the HTTP worker, serially on a separate engine.
    if (os.process_cpu_count() or 1) < 2 * OCR_THREADS:
        yield {}
        return

    receipts = [
        receipt
        for item in request.session.items
        if isinstance(item, pytest.Function)
        and item.obj is test_a_photo_of_a_receipt_reads_with_its_header_painted_out
        and isinstance(receipt := item.callspec.params["receipt"], Path)
    ]
    pool = ThreadPoolExecutor(max_workers=1)
    try:
        yield {receipt: pool.submit(blanked_pages, receipt) for receipt in receipts}
    finally:
        pool.shutdown(cancel_futures=True)


@pytest.fixture
async def anna(make_user: MakeUser, photo_portal: BlockingPortal) -> Home:
    return await Home.of(await make_user("Anna", portal=photo_portal))


def _rows(parsed_lines: list[Any]) -> list[dict[str, Any]]:
    return [{"text": row.text, "name": row.name, "units": row.units} for row in parsed_lines]


@pytest.mark.parametrize("receipt", with_extended(TEXTS, kind="text"), ids=receipt_id)
def test_the_text_of_a_receipt_reads_as_expected(receipt: Path) -> None:
    store = receipt.name.split("-", 1)[0]
    parsers = UPLOAD_PARSERS if store == OTHER else PARSERS
    parsed = parse_receipt((receipt / "receipt.txt").read_text(), parsers)

    assert parsed.store == store
    assert msgspec.to_builtins({"rows": _rows(parsed.lines), "missing": parsed.missing}) == (
        expected(receipt)
    )


def test_a_text_receipt_of_the_extended_set_reads_as_expected(tmp_path: Path) -> None:
    text = "Kaufland\nPreis EUR\nSALAMI 1,99 B\nSumme 1,99\n"
    approved = receipt(tmp_path / "kaufland-abcdef012345", text=text, manifest=True)

    test_the_text_of_a_receipt_reads_as_expected(approved)


def test_ebon_corpus_receipts_extract_positive_unit_prices() -> None:
    for name in ("rewe-ebon", "kaufland-ebon", "edeka-b-ebon"):
        parsed = parse_receipt((CORPUS / name / "receipt.txt").read_text(), PARSERS)
        assert parsed.lines
        assert all(
            line.unit_price_cents is not None and line.unit_price_cents > 0 for line in parsed.lines
        )


@pytest.mark.ocr
@pytest.mark.parametrize("receipt", with_extended(IMAGES, kind="image"), ids=receipt_id)
@pytest.mark.usefixtures("masked_pages")
async def test_the_images_of_a_receipt_read_as_expected(anna: Home, receipt: Path) -> None:
    """About 2 s per image on one core, plus model loading on the first photo."""
    response = await anna.read_receipt_photo(*images(receipt))

    assert response.status_code == 200, response.text
    answer = response.json()
    assert answer["store"] == receipt.name.split("-", 1)[0]
    rows = [{key: item[key] for key in ("text", "name", "units")} for item in answer["items"]]
    assert {"rows": rows, "missing": answer["missing"]} == expected(receipt)


def unspaced(rows: list[dict[str, Any]]) -> list[tuple[str | None, str, int]]:
    """Each row's text, name and units, without spaces: OCR spaces a name its own way."""
    return [
        (row["text"] and row["text"].replace(" ", ""), row["name"].replace(" ", ""), row["units"])
        for row in rows
    ]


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


def headerless_store(receipt: Path) -> str:
    """The store a receipt reads as without its name: its till's, as only the name tells Nahkauf
    from REWE."""
    return till_of(receipt.name.split("-", 1)[0])


@pytest.mark.parametrize("receipt", PHOTO_TEXTS, ids=lambda receipt: receipt.name)
def test_the_text_of_a_receipt_reads_without_its_header(receipt: Path) -> None:
    lines = (receipt / "receipt.txt").read_text().splitlines()
    first = receipt_text(expected(receipt)["rows"][0]["name"])
    start = next(i for i, line in enumerate(lines) if first in receipt_text(line))
    parsed = parse_receipt("\n".join(lines[start:]), PHOTO_PARSERS)

    assert parsed.store == headerless_store(receipt)
    assert msgspec.to_builtins({"rows": _rows(parsed.lines), "missing": parsed.missing}) == (
        expected(receipt)
    )


@pytest.mark.ocr
@pytest.mark.parametrize("receipt", IMAGES, ids=lambda receipt: receipt.name)
async def test_a_photo_of_a_receipt_reads_with_its_header_painted_out(
    anna: Home, receipt: Path, masked_pages: MaskedPages
) -> None:
    want = expected(receipt)
    prepared = masked_pages.pop(receipt, None)
    pages = await asyncio.wrap_future(prepared) if prepared is not None else blanked_pages(receipt)
    response = await anna.read_receipt_photo(*pages)

    assert response.status_code == 200, response.text
    answer = response.json()
    assert answer["store"] == headerless_store(receipt)
    assert answer["missing"] == want["missing"]
    if answer["store"] == "aldi":
        assert [(item["text"], item["units"]) for item in answer["items"]] == [
            (row["text"], row["units"]) for row in want["rows"]
        ]
    elif receipt.name.endswith(("-blurry", "-creased")):
        # On a blurry photo or creased paper the moved boxes read other letters too, such as
        # `AXIE` for `AWE`.
        read, rows = unspaced(answer["items"]), unspaced(want["rows"])
        assert [units for *_, units in read] == [units for *_, units in rows]
        for (_, name, _), (_, expected_name, _) in zip(read, rows, strict=True):
            assert SequenceMatcher(None, name, expected_name).ratio() >= 0.8, name
    else:
        # Painting the header out moves OCR's boxes, so a name may read with other spaces.
        assert unspaced(answer["items"]) == unspaced(want["rows"])


@pytest.mark.ocr
async def test_the_sideways_photo_recovers_the_amount_of_each_line_of_its_ebon(anna: Home) -> None:
    pdf = parse_receipt((CORPUS / "rewe-paper-ebon/receipt.txt").read_text(), PARSERS)
    answer = (await anna.read_receipt_photo(*images(CORPUS / "rewe-sideways"))).json()
    assert answer["total_cents"] == pdf.total_cents == 6786
    assert answer["price_note"] is None
    assert answer["missing"] is None
    assert [item["line_price_cents"] for item in answer["items"]] == [
        item.amount_cents for item in pdf.lines
    ]
