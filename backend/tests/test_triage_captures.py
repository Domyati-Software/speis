"""The triage script replays today's code on pulled captures and reports only what it still gets
wrong, one finding per problem."""

import json
import shutil
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import msgspec
import pytest

from scripts.captures import chain_of
from scripts.triage_captures import Finding, Kind, Triage, summary, triage, write_details
from speis.config import Settings
from speis.foods.catalog import built_in_food_id
from speis.receipts.collect import Capture, ModelRead, Outcome, Review, ReviewedLine, ocr_read
from speis.receipts.lines import ReceiptLine
from speis.receipts.stores import StoreReceipt
from tests.test_receipt_matching import CORPUS

HOUSEHOLD = UUID("00000000-0000-0000-0000-00000000beef")
GEMINI = "gemini-4-hydrogen"


def rows(slug: str) -> list[ReceiptLine]:
    data = json.loads((CORPUS / slug / "expected.json").read_text())
    return [ReceiptLine(**row) for row in data["rows"]]


def text(slug: str) -> str:
    return (CORPUS / slug / "receipt.txt").read_text()


def model(lines: list[ReceiptLine], store: str) -> ModelRead:
    return ModelRead(GEMINI, 9.2, StoreReceipt(lines, store=store))


def reviewed(
    name: str,
    outcome: Outcome = "added",
    food: str = "salami",
    units: int = 1,
    read_units: int = 1,
) -> ReviewedLine:
    """`food` is a catalog key, or any other key for a food the household made itself."""
    added = outcome == "added"
    return ReviewedLine(
        text=name,
        name=name,
        read_units=read_units,
        units=units,
        offered="unknown",
        offered_food_id=None,
        offered_variant=None,
        outcome=outcome,
        food_id=built_in_food_id(food) if added else None,
        food_name=food if added else None,
        variant=None,
    )


def capture(
    folder: Path,
    ocr_text: str,
    models: list[ModelRead],
    answered_by: str | None = "ocr",
    review: list[ReviewedLine] | None = None,
    *,
    household: UUID = HOUSEHOLD,
    received_at: datetime | None = None,
    image: bytes | None = None,
    images: int = 1,
    redacted: bool = False,
) -> str:
    """Write a capture as `mise run captures:pull` leaves it and return its name. `image` is the
    bytes of its one photo, none without. `images` is the count `record.json` gives."""
    record = Capture(
        id=uuid4(),
        received_at=received_at or datetime.now(UTC),
        household_id=household,
        images=images,
        redacted=redacted,
        answered_by=answered_by,
        ocr=ocr_read(ocr_text),
        models=models,
    )
    path = folder / str(household) / str(record.id)
    path.mkdir(parents=True)
    (path / "record.json").write_bytes(msgspec.json.encode(record))
    if image is not None:
        (path / "1.jpg").write_bytes(image)
    if review is not None:
        lines = Review(record.id, household, datetime.now(UTC), review)
        (path / "review.json").write_bytes(msgspec.json.encode(lines))
    return f"{household}/{record.id}"


def rewe(folder: Path, review: list[ReviewedLine]) -> str:
    """A REWE receipt that today's OCR and Gemini read alike."""
    return capture(folder, text("rewe-ebon"), [model(rows("rewe-ebon"), "rewe")], review=review)


async def test_a_capture_read_and_matched_right_has_no_findings(
    tmp_path: Path, settings: Settings
) -> None:
    rewe(tmp_path, [reviewed("HAEHNCHENSALAMI")])

    assert await triage(tmp_path, settings.database_url) == Triage([], checked=1)


async def test_unreadable(tmp_path: Path, settings: Settings) -> None:
    timed_out = ModelRead(GEMINI, 80.0, error="timeout")
    name = capture(tmp_path, "", [timed_out], answered_by=None)

    result = await triage(tmp_path, settings.database_url)

    detail = f"OCR unsupported_receipt, {GEMINI} timeout"
    assert result.findings == [Finding(name, "other", "unreadable", None, detail)]


# A Penny receipt as OCR reads one: the name run into `Markt`. REWE's parser reads it.
PENNY = "PENNYMarkt  GmbH\nHauptstr. 5\nBANANEN  1,29 A\nH-MILCH 3,5%  1,09 A\nSUMME  EUR  2,38"
# A local shop. Its tax table prints `Netto`, and Müller is a baker, not the drugstore.
LOCAL = "Hofladen Sonnenschein\nBäckerei Müller\nBauernbrot  3,20\nSumme  3,20\nNetto  2,99"
SHOP = "Hofladen Sonnenschein\nBauernbrot  3,20"


@pytest.mark.parametrize(
    ("ocr_text", "chain"),
    [
        (PENNY, "penny"),
        ("NETTO Marken-Discount AG & Co. KG", "netto"),
        ("Netto ApS & Co. KG\nStavenhagen", "nettodk"),
        ("dm-drogerie markt\nALNATURA HAFERDRINK  1,95", "dm"),
        ("Drogerie Müller GmbH", "mueller"),
        (LOCAL, None),
        ("MUELLER JOGHURT  0,79\nNetto  0,74", None),
        # Only the header, the lines before the first priced row, names the chain.
        (f"{SHOP}\nALNATURA HAFERDRINK  1,95", None),
        (f"{SHOP}\nSpar-Preis  1,99", None),
        (f"{SHOP}\nSpar Mix  2,49", None),
        ("Hofladen Sonnenschein\n1 m Preis\nBauernbrot  3,20", None),
        ("Hofladen Sonnenschein\nWochen-Spar-Aktion\nBauernbrot  3,20", None),
        # A name wins over a generic word, and OCR mangles names.
        ("RSSMANN\nMeinDrogeriemarkt", "rossmann"),
        ("Rossmann Drogeriemarkt GmbH", "rossmann"),
        ("Müller Drogeriemarkt", "mueller"),
        ("Budnikowsky Drogeriemarkt", "budni"),
        ("P E N N Y Markt GmbH\nBANANEN  1,29 A", "penny"),
    ],
)
def test_the_chain_is_the_first_one_named(ocr_text: str, chain: str | None) -> None:
    assert chain_of(ocr_text) == chain


async def test_new_chain(tmp_path: Path, settings: Settings) -> None:
    bananas = [ReceiptLine("BANANEN", "BANANEN", 1), ReceiptLine("H-MILCH 3,5%", "H-MILCH 3,5%", 1)]
    penny = capture(tmp_path, PENNY, [model(bananas, "other")])

    result = await triage(tmp_path, settings.database_url)

    assert result.findings == [Finding(penny, "penny", "new_chain", None, f"{GEMINI} read 2 rows")]


async def test_a_new_chain_read_by_ocr_alone(tmp_path: Path, settings: Settings) -> None:
    """Collection runs OCR alone by default, and REWE's parser reads the Penny receipt."""
    penny = capture(tmp_path, PENNY, [])

    result = await triage(tmp_path, settings.database_url)

    [finding] = result.findings
    assert (finding.capture, finding.store, finding.kind) == (penny, "penny", "new_chain")
    assert finding.detail.startswith("no model read")


async def test_a_store_speis_reads_without_a_photo_parser(
    tmp_path: Path, settings: Settings
) -> None:
    wolt = rows("wolt-market-1")
    name = capture(tmp_path, text("wolt-market-1"), [model(wolt, "other")], answered_by=GEMINI)

    result = await triage(tmp_path, settings.database_url)

    detail = f"{GEMINI} read {len(wolt)} rows"
    assert result.findings == [Finding(name, "wolt", "photo_parser_missing", None, detail)]


async def test_generic_miss(tmp_path: Path, settings: Settings) -> None:
    bread = [ReceiptLine("BAUERNBROT", "Bauernbrot", 1)]
    name = capture(tmp_path, LOCAL, [model(bread, "other")], answered_by=GEMINI)

    result = await triage(tmp_path, settings.database_url)

    detail = f"OCR unsupported_receipt, {GEMINI} read 1 rows"
    assert result.findings == [Finding(name, "other", "generic_miss", None, detail)]


async def test_a_store_whose_parser_rejects_its_receipt(tmp_path: Path, settings: Settings) -> None:
    milk = [ReceiptLine("H-MILCH", "H-MILCH", 1)]
    name = capture(tmp_path, "REWE Markt GmbH\nEUR\nH-MILCH", [model(milk, "rewe")], GEMINI)

    result = await triage(tmp_path, settings.database_url)

    detail = f"OCR unsupported_receipt, {GEMINI} read 1 rows"
    assert result.findings == [Finding(name, "rewe", "rows_missed", None, detail)]


async def test_rows_missed(tmp_path: Path, settings: Settings) -> None:
    seen = [*rows("rewe-ebon"), ReceiptLine("ZITRONEN", "ZITRONEN", 1)]
    name = capture(tmp_path, text("rewe-ebon"), [model(seen, "rewe")])

    result = await triage(tmp_path, settings.database_url)

    detail = f"OCR read {len(seen) - 1} of the {len(seen)} rows {GEMINI} read"
    assert result.findings == [Finding(name, "rewe", "rows_missed", None, detail)]


@pytest.mark.parametrize(
    ("line", "kind", "detail"),
    [
        (
            reviewed("HAEHNCHENSALAMI", food="ham"),
            "wrong_first",
            "added as ham, suggests salami first",
        ),
        (
            reviewed(">DIG. KÜCHENWAAGE", food="flour"),
            "missed_food",
            "added as flour, suggests nothing",
        ),
        (reviewed("HAEHNCHENSALAMI", "not_food"), "false_food", "not_food, suggests salami"),
        (reviewed("HAEHNCHENSALAMI", food="omas_salami"), "custom_food", "added as omas_salami"),
        (reviewed("HAEHNCHENSALAMI", units=2), "units", "reads 1, kept 2"),
    ],
)
async def test_review_corrections(
    line: ReviewedLine, kind: Kind, detail: str, tmp_path: Path, settings: Settings
) -> None:
    name = rewe(tmp_path, [reviewed("HAEHNCHENSALAMI"), line])

    result = await triage(tmp_path, settings.database_url)

    assert result.findings == [Finding(name, "rewe", kind, line.name, detail)]


async def test_units_a_fix_reads_right_are_no_finding(tmp_path: Path, settings: Settings) -> None:
    """The reader the member got saw 2, they kept 1, and today's parser reads 1."""
    rewe(tmp_path, [reviewed("HAEHNCHENSALAMI", read_units=2, units=1)])

    assert await triage(tmp_path, settings.database_url) == Triage([], checked=1)


async def test_units_of_a_row_today_does_not_read(tmp_path: Path, settings: Settings) -> None:
    lemons = reviewed("ZITRONEN", read_units=1, units=2)
    name = rewe(tmp_path, [lemons])

    result = await triage(tmp_path, settings.database_url)

    detail = "no row of this text today, then read 1, kept 2"
    assert [f for f in result.findings if f.kind == "units"] == [
        Finding(name, "rewe", "units", "ZITRONEN", detail)
    ]


def test_the_summary_names_no_capture_and_the_details_stay_private(tmp_path: Path) -> None:
    name = f"{HOUSEHOLD}/{uuid4()}"
    findings = [
        Finding(name, "rewe", "wrong_first", "HAEHNCHENSALAMI", "added as ham"),
        Finding(name, "penny", "new_chain", None, "no model read, OCR read 2 rows"),
        Finding(f"{HOUSEHOLD}/{uuid4()}", "rewe", "wrong_first", "SALAMI", "added as ham"),
    ]

    printed = summary(Triage(findings, checked=2))
    write_details(findings, tmp_path / "triage.tsv")

    assert printed.splitlines() == [
        "2 captures checked",
        "    2  wrong_first          rewe",
        "    1  new_chain            penny",
    ]
    details = tmp_path / "triage.tsv"
    assert details.stat().st_mode & 0o777 == 0o600
    assert (
        details.read_text().splitlines()[2]
        == f"new_chain\tpenny\t{name}\t\tno model read, OCR read 2 rows"
    )


EARLIER = datetime(2026, 12, 1, tzinfo=UTC)
LATER = EARLIER + timedelta(hours=1)


async def test_a_photo_uploaded_twice_counts_once(tmp_path: Path, settings: Settings) -> None:
    seen = [*rows("rewe-ebon"), ReceiptLine("ZITRONEN", "ZITRONEN", 1)]
    first = capture(
        tmp_path, text("rewe-ebon"), [model(seen, "rewe")], received_at=EARLIER, image=b"photo"
    )
    # The same bytes read differently, as a model can.
    milk = [ReceiptLine("H-MILCH", "H-MILCH", 1)]
    again = capture(tmp_path, "", [model(milk, "rewe")], GEMINI, received_at=LATER, image=b"photo")

    result = await triage(tmp_path, settings.database_url)

    detail = f"OCR read {len(seen) - 1} of the {len(seen)} rows {GEMINI} read"
    assert sorted(result.findings, key=lambda finding: finding.kind) == [
        Finding(again, "rewe", "duplicate", None, f"of {first}"),
        Finding(first, "rewe", "rows_missed", None, detail),
    ]


async def test_a_receipt_scanned_twice_keeps_the_reviewed_capture(
    tmp_path: Path, settings: Settings
) -> None:
    read = [model(rows("rewe-ebon"), "rewe")]
    unreviewed = capture(tmp_path, text("rewe-ebon"), read, received_at=EARLIER, image=b"one")
    reviewed_later = capture(
        tmp_path,
        text("rewe-ebon"),
        read,
        review=[reviewed("HAEHNCHENSALAMI")],
        received_at=LATER,
        image=b"two",
    )

    result = await triage(tmp_path, settings.database_url)

    assert result.findings == [
        Finding(unreviewed, "rewe", "duplicate", None, f"of {reviewed_later}")
    ]


async def test_households_never_share_a_receipt(tmp_path: Path, settings: Settings) -> None:
    read = [model(rows("rewe-ebon"), "rewe")]
    capture(tmp_path, text("rewe-ebon"), read, image=b"photo")
    capture(tmp_path, text("rewe-ebon"), read, household=uuid4(), image=b"photo")

    assert await triage(tmp_path, settings.database_url) == Triage([], checked=2)


async def test_one_line_receipts_read_alike_are_not_duplicates(
    tmp_path: Path, settings: Settings
) -> None:
    milk = [ReceiptLine("H-MILCH", "H-MILCH", 1)]
    for _ in range(2):
        capture(tmp_path, "REWE Markt GmbH\nEUR\nH-MILCH", [model(milk, "rewe")], GEMINI)

    result = await triage(tmp_path, settings.database_url)

    assert [finding.kind for finding in result.findings] == ["rows_missed", "rows_missed"]


async def test_a_different_unit_count_is_another_receipt(
    tmp_path: Path, settings: Settings
) -> None:
    once = rows("rewe-ebon")
    twice = [msgspec.structs.replace(once[0], units=once[0].units + 1), *once[1:]]
    for read in (once, twice):
        capture(tmp_path, "", [model(read, "rewe")], GEMINI)

    result = await triage(tmp_path, settings.database_url)

    assert [finding.kind for finding in result.findings] == ["rows_missed", "rows_missed"]


@pytest.mark.ocr
async def test_ocr_reads_the_images_again(tmp_path: Path, settings: Settings) -> None:
    """Stored OCR text that read nothing no longer counts once OCR reads the image."""
    name = capture(tmp_path, "", [model(rows("rewe-sideways"), "rewe")], answered_by=GEMINI)
    shutil.copy(CORPUS / "rewe-sideways" / "1.jpg", tmp_path / name / "1.jpg")

    stored = await triage(tmp_path, settings.database_url)
    again = await triage(tmp_path, settings.database_url, ocr=True)

    assert [finding.kind for finding in stored.findings] == ["rows_missed"]
    assert again.findings == []
