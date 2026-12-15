"""The triage script replays today's code on pulled captures and reports only what it still gets
wrong, one finding per problem."""

import json
import os
import shutil
import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import msgspec
import pytest

from scripts.captures import CHAINS, Entry, Ledger, Promotion, chain_of, write_ledger
from scripts.forget_capture import tell_apart
from scripts.triage_captures import (
    Finding,
    Kind,
    Triage,
    keys,
    of_group,
    summary,
    triage,
    write_details,
)
from speis.config import Settings
from speis.foods.catalog import built_in_food_id
from speis.receipts.collect import Capture, ModelRead, Outcome, Review, ReviewedLine, ocr_read
from speis.receipts.lines import ReceiptLine
from speis.receipts.stores import STORE_NAMES, StoreReceipt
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


UNALIGNED = "no row of this text today, matched by name"


def rewe(folder: Path, review: list[ReviewedLine]) -> str:
    """A REWE receipt that today's OCR and Gemini read alike."""
    return capture(folder, text("rewe-ebon"), [model(rows("rewe-ebon"), "rewe")], review=review)


async def test_a_capture_read_and_matched_right_has_no_findings(
    tmp_path: Path, settings: Settings
) -> None:
    name = rewe(tmp_path, [reviewed("HAEHNCHENSALAMI")])

    result = await triage(tmp_path, settings.database_url)
    assert result == Triage([], checked=1, here=frozenset({name}))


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
        # A price with a decimal point, or alone on the next line, ends the header too.
        (f"{SHOP}\nALNATURA HAFER 1.99", None),
        ("Hofladen Sonnenschein\nALNATURA HAFER  1.99", None),
        ("Hofladen Sonnenschein\nSpar Mix\n2,49", None),
        ("Hofladen Sonnenschein\nSpar Mix\n2,49 A\nBauernbrot  3,20", None),
        ("Hofladen\nALNATURA HAFER\n\n1,99", None),
        ("Hofladen Sonnenschein\nDatum 15.12.2026\nALNATURA\nBauernbrot  3,20", "alnatura"),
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


async def test_a_chain_its_parser_does_not_read_without_a_model(
    tmp_path: Path, settings: Settings
) -> None:
    """The Penny receipt with EDEKA's name: EDEKA's parser rejects it, OCR alone read it."""
    name = capture(tmp_path, PENNY.replace("PENNYMarkt", "EDEKA Markt"), [])

    result = await triage(tmp_path, settings.database_url)

    assert result.findings == [Finding(name, "edeka", "rows_missed", None, "read as other")]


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

    found = [Finding(name, "rewe", kind, line.name, detail)]
    if line.name not in text("rewe-ebon"):
        found.append(Finding(name, "rewe", "unaligned", line.name, UNALIGNED))
    assert result.findings == found


async def test_units_a_fix_reads_right_are_no_finding(tmp_path: Path, settings: Settings) -> None:
    """The reader the member got saw 2, they kept 1, and today's parser reads 1."""
    name = rewe(tmp_path, [reviewed("HAEHNCHENSALAMI", read_units=2, units=1)])

    result = await triage(tmp_path, settings.database_url)
    assert result == Triage([], checked=1, here=frozenset({name}))


async def test_units_of_a_row_today_does_not_read(tmp_path: Path, settings: Settings) -> None:
    lemons = reviewed("ZITRONEN", read_units=1, units=2)
    name = rewe(tmp_path, [lemons])

    result = await triage(tmp_path, settings.database_url)

    assert [f for f in result.findings if f.kind in ("units", "unaligned")] == [
        Finding(name, "rewe", "unaligned", "ZITRONEN", UNALIGNED)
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


async def test_a_review_writes_no_line_of_its_own(tmp_path: Path, settings: Settings) -> None:
    """A custom food named like a line of `triage.tsv` stays in its field, and `--keys` names
    only the captures that have findings."""
    planted = f"x\nduplicate\trewe\t{HOUSEHOLD}/{uuid4()}\t\tof\r\x1b"
    name = rewe(tmp_path, [reviewed("HAEHNCHENSALAMI", food=planted)])

    result = await triage(tmp_path, settings.database_url)
    write_details(result.findings, tmp_path / "triage.tsv")

    [line] = (tmp_path / "triage.tsv").read_text().splitlines()
    assert line.split("\t") == [
        "custom_food",
        "rewe",
        name,
        "HAEHNCHENSALAMI",
        f"added as x\\nduplicate\\trewe\\t{planted.split(chr(9))[2]}\\t\\tof\\r\\u001b",
    ]
    assert keys(result.findings, "duplicate", None) == []
    assert keys(result.findings, None, "rewe") == [name]


async def test_leftovers_on_this_machine(tmp_path: Path, settings: Settings) -> None:
    """Images without a record for a day, and captures the bucket no longer has."""
    stale, fresh = (tmp_path / str(HOUSEHOLD) / str(uuid4()) for _ in range(2))
    for folder in (stale, fresh):
        folder.mkdir(parents=True)
        (folder / "1.jpg").write_bytes(b"jpeg")
    day_ago = time.time() - 25 * 60 * 60
    os.utime(stale / "1.jpg", (day_ago, day_ago))
    kept = rewe(tmp_path, [reviewed("HAEHNCHENSALAMI")])
    expired = capture(tmp_path, "", [], answered_by=None)
    listed = {kept, f"{HOUSEHOLD}/{stale.name}", f"{HOUSEHOLD}/{fresh.name}"}

    result = await triage(tmp_path, settings.database_url, listed=listed)

    assert sorted((f.kind, f.capture) for f in result.findings) == [
        ("expired", expired),
        ("incomplete", f"{HOUSEHOLD}/{stale.name}"),
    ]
    assert result.checked == 4


def promoted_with(captures: Path, name: str, labels: str) -> Path:
    """The capture `name` promoted to a draft whose `labels.tsv` is `labels`. Returns the
    extended set."""
    eval_set = captures.parent / "eval"
    draft = eval_set / "drafts" / "rewe-0123456789ab"
    draft.mkdir(parents=True)
    (draft / "labels.tsv").write_text(labels)
    write_ledger(captures, Ledger({name: Entry(Promotion(draft.name, str(eval_set), []))}))
    return eval_set


@pytest.mark.parametrize(
    ("label", "found"),
    [
        ("salami", []),
        ("ham|salami", []),
        ("ham", [("custom_food", "labelled ham, suggests salami")]),
        (None, [("custom_food", "added as omas_salami")]),
    ],
)
async def test_a_custom_food_counts_against_its_label(
    label: str | None, found: list[tuple[str, str]], tmp_path: Path, settings: Settings
) -> None:
    captures = tmp_path / "captures"
    name = rewe(captures, [reviewed("HAEHNCHENSALAMI", food="omas_salami")])
    labels = f"HAEHNCHENSALAMI\t{label}\n" if label else ""
    eval_set = promoted_with(captures, name, labels)

    result = await triage(captures, settings.database_url, eval_set=eval_set)

    assert [(f.kind, f.detail) for f in result.findings] == found


def checked_draft_of(captures: Path, key: str, change: Callable[[Path], object]) -> Path:
    """The capture `key` promoted to a draft a person checked, with the rows of the corpus's
    rewe-ebon and their public labels, then `change`d. Returns the extended set."""
    eval_set = captures.parent / "eval"
    draft = eval_set / "drafts" / "rewe-0123456789ab"
    draft.mkdir(parents=True)
    (draft / "1.jpg").write_bytes(b"jpeg")
    shutil.copy(CORPUS / "rewe-ebon" / "expected.json", draft / "expected.json")
    public = dict(
        line.split("\t") for line in (CORPUS.parent / "labels.tsv").read_text().splitlines()
    )
    names = dict.fromkeys(row.name for row in rows("rewe-ebon"))
    (draft / "labels.tsv").write_text("".join(f"{name}\t{public[name]}\n" for name in names))
    change(draft)
    write_ledger(captures, Ledger({key: Entry(Promotion(draft.name, str(eval_set), []))}))
    return eval_set


def add_row(draft: Path) -> None:
    expected = json.loads((draft / "expected.json").read_text())
    expected["rows"].append({"text": "ZITRONEN", "name": "ZITRONEN", "units": 1})
    (draft / "expected.json").write_text(json.dumps(expected))
    (draft / "labels.tsv").write_text((draft / "labels.tsv").read_text() + "ZITRONEN\tlemons\n")


def relabel(draft: Path) -> None:
    labels = (draft / "labels.tsv").read_text()
    (draft / "labels.tsv").write_text(
        labels.replace("HAEHNCHENSALAMI\tsalami", "HAEHNCHENSALAMI\tham")
    )


@pytest.mark.parametrize(
    ("change", "found"),
    [
        (lambda draft: None, []),
        (add_row, [("rows_missed", None, "OCR read 18 rows, 18 of the 19 its receipt has")]),
        (relabel, [("wrong_first", "HAEHNCHENSALAMI", "labelled ham, suggests salami")]),
        # A label left to check: the draft is no truth yet.
        (
            lambda draft: (draft / "labels.tsv").write_text("HAEHNCHENSALAMI\t?\n"),
            [
                ("rows_missed", None, f"OCR read 18 of the 19 rows {GEMINI} read"),
                ("wrong_first", "HAEHNCHENSALAMI", "added as ham, suggests salami first"),
            ],
        ),
    ],
)
async def test_a_checked_receipt_replaces_the_model_and_the_review(
    change: Callable[[Path], object],
    found: list[tuple[str, str | None, str]],
    tmp_path: Path,
    settings: Settings,
) -> None:
    """The model invented a row and the member added the wrong food. Once a person checked the
    receipt, only what it says counts."""
    captures = tmp_path / "captures"
    phantom = [*rows("rewe-ebon"), ReceiptLine("PHANTOM", "PHANTOM", 1)]
    review = [reviewed("HAEHNCHENSALAMI", food="ham")]
    key = capture(captures, text("rewe-ebon"), [model(phantom, "rewe")], review=review)
    eval_set = checked_draft_of(captures, key, change)

    result = await triage(captures, settings.database_url, eval_set=eval_set)

    assert [(f.kind, f.row, f.detail) for f in result.findings] == found


async def test_matching_replays_todays_row(tmp_path: Path, settings: Settings) -> None:
    """The member's read named the row otherwise: matching takes today's name of the same text."""
    line = msgspec.structs.replace(reviewed("HAEHNCHENSALAMI"), name="HAEHN 4711")
    name = rewe(tmp_path, [line])

    result = await triage(tmp_path, settings.database_url)
    assert result == Triage([], checked=1, here=frozenset({name}))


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
        Finding(again, "rewe", "duplicate", None, f"of {first}", first),
        Finding(first, "rewe", "rows_missed", None, detail),
    ]


async def test_the_same_rows_are_only_a_possible_duplicate(
    tmp_path: Path, settings: Settings
) -> None:
    """Two photos of one basket, or one receipt photographed twice: a person compares them. The
    capture keeps its other findings, and a capture missing a page is no duplicate."""
    seen = [*rows("rewe-ebon"), ReceiptLine("ZITRONEN", "ZITRONEN", 1)]
    read = [model(seen, "rewe")]
    unreviewed = capture(tmp_path, text("rewe-ebon"), read, received_at=EARLIER, image=b"one")
    reviewed_later = capture(
        tmp_path,
        text("rewe-ebon"),
        read,
        review=[reviewed("HAEHNCHENSALAMI")],
        received_at=LATER,
        image=b"two",
    )
    partial = capture(tmp_path, "", read, GEMINI, received_at=LATER, image=b"one", images=2)

    result = await triage(tmp_path, settings.database_url)

    missed = f"OCR read {len(seen) - 1} of the {len(seen)} rows {GEMINI} read"
    unread = f"{GEMINI} read {len(seen)} rows"
    possible = f"reads the rows of {reviewed_later}"
    assert sorted(result.findings, key=lambda f: (f.capture, f.kind)) == sorted(
        [
            Finding(unreviewed, "rewe", "possible_duplicate", None, possible, reviewed_later),
            Finding(unreviewed, "rewe", "rows_missed", None, missed),
            Finding(reviewed_later, "rewe", "rows_missed", None, missed),
            Finding(partial, "rewe", "rows_missed", None, f"OCR unsupported_receipt, {unread}"),
        ],
        key=lambda f: (f.capture, f.kind),
    )


async def test_captures_told_apart_are_no_possible_duplicates_of_each_other(
    tmp_path: Path, settings: Settings
) -> None:
    captures, eval_set = tmp_path / "captures", tmp_path / "eval"
    read = [model(rows("rewe-ebon"), "rewe")]
    first, second, third = (
        capture(captures, text("rewe-ebon"), read, received_at=at, image=image)
        for at, image in [(EARLIER, b"one"), (LATER, b"two"), (LATER + timedelta(hours=1), b"3")]
    )

    tell_apart([captures / second, captures / first], captures=captures, eval_set=eval_set)
    result = await triage(captures, settings.database_url, eval_set=eval_set)

    detail = f"reads the rows of {first}"
    assert result.findings == [Finding(third, "rewe", "possible_duplicate", None, detail, first)]


def test_the_check_of_a_group_takes_the_first_key_of_each_line() -> None:
    """A capture named second on a line, as the one kept for a possible duplicate, is not
    chosen, so its findings never block the group."""
    kept, chosen = (f"{HOUSEHOLD}/{uuid4()}" for _ in range(2))
    findings = [
        Finding(kept, "rewe", "rows_missed", None, "read as other"),
        Finding(chosen, "rewe", "possible_duplicate", None, f"reads the rows of {kept}", kept),
    ]

    left, group = of_group(findings, f"{chosen} {kept}\n\n")

    assert group == {chosen}
    assert left == [findings[1]]


async def test_households_never_share_a_receipt(tmp_path: Path, settings: Settings) -> None:
    read = [model(rows("rewe-ebon"), "rewe")]
    first = capture(tmp_path, text("rewe-ebon"), read, image=b"photo")
    other = capture(tmp_path, text("rewe-ebon"), read, household=uuid4(), image=b"photo")

    result = await triage(tmp_path, settings.database_url)
    assert result == Triage([], checked=2, here=frozenset({first, other}))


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


async def test_a_chosen_capture_without_its_record_is_not_checked(
    tmp_path: Path, settings: Settings
) -> None:
    """A capture triage skips cannot pass the check of its group."""
    read, lost = (capture(tmp_path, text("rewe-ebon"), []) for _ in range(2))
    (tmp_path / lost / "record.json").unlink()
    never_here = f"{HOUSEHOLD}/{uuid4()}"

    result = await triage(tmp_path, settings.database_url)

    assert {read, lost, never_here} - result.here == {lost, never_here}


async def test_a_chain_the_model_names_beats_the_parser_that_reads_it(
    tmp_path: Path, settings: Settings
) -> None:
    """REWE's parser reads a Penny receipt whose header OCR lost, but the model names Penny."""
    lines = rows("rewe-ebon")
    headerless = "\n".join(text("rewe-ebon").splitlines()[3:])
    penny = capture(tmp_path, headerless, [model(lines, "penny")])

    result = await triage(tmp_path, settings.database_url)

    assert [(f.capture, f.store, f.kind) for f in result.findings] == [
        (penny, "penny", "new_chain")
    ]


def test_every_store_the_models_name_is_a_chain_triage_knows() -> None:
    assert set(STORE_NAMES) <= set(CHAINS)


async def test_one_receipt_is_a_possible_duplicate_whatever_store_the_models_name(
    tmp_path: Path, settings: Settings
) -> None:
    """Two scans of one receipt whose models disagree on the store still reach a person."""
    lines = rows("rewe-ebon")
    headerless = "\n".join(text("rewe-ebon").splitlines()[3:])
    first = capture(tmp_path, headerless, [model(lines, "rewe")], received_at=EARLIER)
    second = capture(tmp_path, headerless, [model(lines, "penny")], received_at=LATER, image=b"two")

    result = await triage(tmp_path, settings.database_url)

    assert [f.capture for f in result.findings if f.kind == "possible_duplicate"] == [second]
    assert first != second
