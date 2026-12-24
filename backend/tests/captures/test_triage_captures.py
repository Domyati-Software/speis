"""The triage script replays today's code on pulled captures and reports only what it still gets
wrong, one finding per problem."""

import json
import os
import sys
import time
from collections import Counter
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

import msgspec
import pytest

from scripts import triage_captures
from scripts.captures import Entry, Ledger, Promotion, Refused, read_ledger, sha256, write_ledger
from scripts.triage_captures import (
    Finding,
    Kind,
    Triage,
    check_off,
    key_lines,
    of_group,
    summary,
    tell_apart,
    triage,
    write_details,
)
from speis.config import Settings
from speis.receipts.collect import ModelRead, ReviewedLine
from speis.receipts.lines import ReceiptLine
from tests.captures.build import (
    GEMINI,
    HOUSEHOLD,
    LOCAL,
    PENNY,
    capture,
    model,
    reviewed,
    rows,
    text,
)
from tests.corpus import CORPUS, corpus_receipt, receipt

UNALIGNED = "no row of this text today, matched by name"
EBON = rows("rewe-ebon")
# The rows of the REWE eBon and one that OCR does not read, as a model may read them.
ZITRONEN_READ = [*EBON, ReceiptLine("ZITRONEN", "ZITRONEN", 1)]
MISSED = f"OCR read {len(ZITRONEN_READ) - 1} of the {len(ZITRONEN_READ)} rows {GEMINI} read"
MILK = [ReceiptLine("H-MILCH", "H-MILCH", 1)]
MILK_TEXT = "REWE Markt GmbH\nEUR\nH-MILCH"
# The REWE eBon without the lines that name the store.
HEADERLESS = "\n".join(text("rewe-ebon").splitlines()[3:])

type Findings = Callable[..., Awaitable[Counter[Finding]]]


@pytest.fixture
def findings(settings: Settings) -> Findings:
    """Triage on a folder, its findings in any order."""

    async def run(folder: Path, **options: Any) -> Counter[Finding]:
        return Counter((await triage(folder, settings.database_url, **options)).findings)

    return run


def rewe(folder: Path, review: list[ReviewedLine]) -> str:
    """A REWE receipt that today's OCR and Gemini read alike."""
    return capture(folder, text("rewe-ebon"), [model(EBON, "rewe")], review=review)


async def test_a_capture_read_and_matched_right_has_no_findings(
    tmp_path: Path, settings: Settings
) -> None:
    name = rewe(tmp_path, [reviewed("HAEHNCHENSALAMI")])

    result = await triage(tmp_path, settings.database_url)
    assert result == Triage([], checked=1, here=frozenset({name}))


async def test_unreadable(tmp_path: Path, findings: Findings) -> None:
    timed_out = ModelRead(GEMINI, 80.0, error="timeout")
    name = capture(tmp_path, "", [timed_out], answered_by=None)

    detail = f"OCR unsupported_receipt, {GEMINI} timeout"
    assert await findings(tmp_path) == Counter([Finding(name, "other", "unreadable", None, detail)])


async def test_new_chain(tmp_path: Path, findings: Findings) -> None:
    bananas = [ReceiptLine("BANANEN", "BANANEN", 1), ReceiptLine("H-MILCH 3,5%", "H-MILCH 3,5%", 1)]
    penny = capture(tmp_path, PENNY, [model(bananas, "other")])

    assert await findings(tmp_path) == Counter(
        [Finding(penny, "penny", "new_chain", None, f"{GEMINI} read 2 rows")]
    )


async def test_a_new_chain_read_by_ocr_alone(tmp_path: Path, settings: Settings) -> None:
    """Collection runs OCR alone by default, and REWE's parser reads the Penny receipt."""
    penny = capture(tmp_path, PENNY, [])

    result = await triage(tmp_path, settings.database_url)

    [finding] = result.findings
    assert (finding.capture, finding.store, finding.kind) == (penny, "penny", "new_chain")
    assert finding.detail.startswith("no model read")


async def test_a_chain_its_parser_does_not_read_without_a_model(
    tmp_path: Path, findings: Findings
) -> None:
    """The Penny receipt with EDEKA's name: EDEKA's parser rejects it, OCR alone read it."""
    name = capture(tmp_path, PENNY.replace("PENNYMarkt", "EDEKA Markt"), [])

    assert await findings(tmp_path) == Counter(
        [Finding(name, "edeka", "rows_missed", None, "read as other")]
    )


async def test_a_store_speis_reads_without_a_photo_parser(
    tmp_path: Path, findings: Findings
) -> None:
    wolt = rows("wolt-market-1")
    name = capture(tmp_path, text("wolt-market-1"), [model(wolt, "other")], answered_by=GEMINI)

    detail = f"{GEMINI} read {len(wolt)} rows"
    assert await findings(tmp_path) == Counter(
        [Finding(name, "wolt", "photo_parser_missing", None, detail)]
    )


async def test_generic_miss(tmp_path: Path, findings: Findings) -> None:
    bread = [ReceiptLine("BAUERNBROT", "Bauernbrot", 1)]
    name = capture(tmp_path, LOCAL, [model(bread, "other")], answered_by=GEMINI)

    detail = f"OCR unsupported_receipt, {GEMINI} read 1 rows"
    assert await findings(tmp_path) == Counter(
        [Finding(name, "other", "generic_miss", None, detail)]
    )


async def test_a_store_whose_parser_rejects_its_receipt(tmp_path: Path, findings: Findings) -> None:
    name = capture(tmp_path, MILK_TEXT, [model(MILK, "rewe")], GEMINI)

    detail = f"OCR unsupported_receipt, {GEMINI} read 1 rows"
    assert await findings(tmp_path) == Counter([Finding(name, "rewe", "rows_missed", None, detail)])


async def test_rows_missed(tmp_path: Path, findings: Findings) -> None:
    name = capture(tmp_path, text("rewe-ebon"), [model(ZITRONEN_READ, "rewe")])

    assert await findings(tmp_path) == Counter([Finding(name, "rewe", "rows_missed", None, MISSED)])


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
    line: ReviewedLine, kind: Kind, detail: str, tmp_path: Path, findings: Findings
) -> None:
    name = rewe(tmp_path, [reviewed("HAEHNCHENSALAMI"), line])

    found = [Finding(name, "rewe", kind, line.name, detail)]
    if line.name not in text("rewe-ebon"):
        found.append(Finding(name, "rewe", "unaligned", line.name, UNALIGNED))
    assert await findings(tmp_path) == Counter(found)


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
    assert key_lines(result.findings, "duplicate", None) == []
    assert key_lines(result.findings, None, "rewe") == [name]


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

    assert Counter((f.kind, f.capture) for f in result.findings) == Counter(
        [("expired", expired), ("incomplete", f"{HOUSEHOLD}/{stale.name}")]
    )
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
    draft = corpus_receipt(eval_set / "drafts" / "rewe-0123456789ab", "rewe-ebon", [b"jpeg"])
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
        (
            add_row,
            [
                (
                    "rows_missed",
                    None,
                    f"OCR read {len(EBON)} rows, {len(EBON)} of the "
                    f"{len(EBON) + 1} its receipt has",
                )
            ],
        ),
        (relabel, [("wrong_first", "HAEHNCHENSALAMI", "labelled ham, suggests salami")]),
        # A label left to check: the draft is no truth yet.
        (
            lambda draft: (draft / "labels.tsv").write_text("HAEHNCHENSALAMI\t?\n"),
            [
                ("rows_missed", None, MISSED),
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
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The model invented a row and the member added the wrong food. Once a person checked the
    receipt, only what it says counts."""
    monkeypatch.setattr(triage_captures, "photo_text", lambda pages: text("rewe-ebon"))
    captures = tmp_path / "captures"
    phantom = [*EBON, ReceiptLine("PHANTOM", "PHANTOM", 1)]
    review = [reviewed("HAEHNCHENSALAMI", food="ham")]
    key = capture(captures, text("rewe-ebon"), [model(phantom, "rewe")], review=review)
    eval_set = checked_draft_of(captures, key, change)

    result = await triage(captures, settings.database_url, eval_set=eval_set)

    assert [(f.kind, f.row, f.detail) for f in result.findings] == found


async def test_a_checked_receipt_is_read_from_its_own_pages(
    tmp_path: Path, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Redaction can change what OCR makes of a page. The receipt's pages, which its rows came
    from, are what today's code must read, whatever it made of the capture's photos."""
    pages: list[list[bytes]] = []
    monkeypatch.setattr(
        triage_captures, "photo_text", lambda images: pages.append(images) or text("rewe-ebon")
    )
    captures = tmp_path / "captures"
    key = capture(captures, "unreadable", [model(EBON, "rewe")])
    eval_set = checked_draft_of(captures, key, lambda draft: None)

    result = await triage(captures, settings.database_url, eval_set=eval_set)

    assert result.findings == []
    assert pages == [[b"jpeg"]]


async def test_matching_replays_todays_row(tmp_path: Path, settings: Settings) -> None:
    """The member's read named the row otherwise: matching takes today's name of the same text."""
    line = msgspec.structs.replace(reviewed("HAEHNCHENSALAMI"), name="HAEHN 4711")
    name = rewe(tmp_path, [line])

    result = await triage(tmp_path, settings.database_url)
    assert result == Triage([], checked=1, here=frozenset({name}))


EARLIER = datetime(2026, 12, 1, tzinfo=UTC)
LATER = EARLIER + timedelta(hours=1)


async def test_a_photo_uploaded_twice_counts_once(tmp_path: Path, findings: Findings) -> None:
    read = [model(ZITRONEN_READ, "rewe")]
    first = capture(tmp_path, text("rewe-ebon"), read, received_at=EARLIER, pages=[b"photo"])
    # The same bytes read differently, as a model can.
    again = capture(
        tmp_path, "", [model(MILK, "rewe")], GEMINI, received_at=LATER, pages=[b"photo"]
    )

    assert await findings(tmp_path) == Counter(
        [
            Finding(again, "rewe", "duplicate", None, f"of {first}", first),
            Finding(first, "rewe", "rows_missed", None, MISSED),
        ]
    )


async def test_the_same_rows_are_only_a_possible_duplicate(
    tmp_path: Path, findings: Findings
) -> None:
    """Two photos of one basket, or one receipt photographed twice: a person compares them. The
    capture keeps its other findings, and a capture missing a page is no duplicate."""
    read = [model(ZITRONEN_READ, "rewe")]
    unreviewed = capture(tmp_path, text("rewe-ebon"), read, received_at=EARLIER, pages=[b"one"])
    reviewed_later = capture(
        tmp_path,
        text("rewe-ebon"),
        read,
        review=[reviewed("HAEHNCHENSALAMI")],
        received_at=LATER,
        pages=[b"two"],
    )
    partial = capture(tmp_path, "", read, GEMINI, received_at=LATER, pages=[b"one"], images=2)

    unread = f"OCR unsupported_receipt, {GEMINI} read {len(ZITRONEN_READ)} rows"
    possible = f"reads the rows of {reviewed_later}"
    assert await findings(tmp_path) == Counter(
        [
            Finding(unreviewed, "rewe", "possible_duplicate", None, possible, reviewed_later),
            Finding(unreviewed, "rewe", "rows_missed", None, MISSED),
            Finding(reviewed_later, "rewe", "rows_missed", None, MISSED),
            Finding(partial, "rewe", "rows_missed", None, unread),
        ]
    )


async def test_captures_told_apart_are_no_possible_duplicates_of_each_other(
    tmp_path: Path, findings: Findings
) -> None:
    captures, eval_set = tmp_path / "captures", tmp_path / "eval"
    read = [model(EBON, "rewe")]
    first, second, third = (
        capture(captures, text("rewe-ebon"), read, received_at=at, pages=[image])
        for at, image in [(EARLIER, b"one"), (LATER, b"two"), (LATER + timedelta(hours=1), b"3")]
    )

    tell_apart([captures / second, captures / first], captures=captures, eval_set=eval_set)

    detail = f"reads the rows of {first}"
    found = await findings(captures, eval_set=eval_set)
    assert [finding for finding in found if finding.kind == "possible_duplicate"] == [
        Finding(third, "rewe", "possible_duplicate", None, detail, first)
    ]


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
    read = [model(EBON, "rewe")]
    capture(tmp_path, text("rewe-ebon"), read, pages=[b"photo"])
    capture(tmp_path, text("rewe-ebon"), read, household=uuid4(), pages=[b"photo"])

    result = await triage(tmp_path, settings.database_url)
    assert {finding.kind for finding in result.findings} == {"unchecked"}


async def test_one_line_receipts_read_alike_are_not_duplicates(
    tmp_path: Path, settings: Settings
) -> None:
    for _ in range(2):
        capture(tmp_path, MILK_TEXT, [model(MILK, "rewe")], GEMINI)

    result = await triage(tmp_path, settings.database_url)

    assert [finding.kind for finding in result.findings] == ["rows_missed", "rows_missed"]


async def test_a_different_unit_count_is_another_receipt(
    tmp_path: Path, settings: Settings
) -> None:
    once = EBON
    twice = [msgspec.structs.replace(once[0], units=once[0].units + 1), *once[1:]]
    for read in (once, twice):
        capture(tmp_path, "", [model(read, "rewe")], GEMINI)

    result = await triage(tmp_path, settings.database_url)

    assert [finding.kind for finding in result.findings] == ["rows_missed", "rows_missed"]


SHOPPED = [
    ReceiptLine("ZQX KEKSSTANGERL", "ZQX KEKSSTANGERL", 2, 129),
    ReceiptLine("ZQX REIS OEL", "ZQX REIS OEL", 1, 249),
]


@pytest.mark.parametrize(
    ("change", "kinds"),
    [
        ({"name": "ZQX KEKSSTANGERI"}, 1),
        ({"unit_price_cents": None}, 1),
        ({"unit_price_cents": 139}, 0),
        ({"units": 3}, 0),
        ({"name": "ZQX APFELSAFT"}, 0),
    ],
    ids=["misread letter", "lost price", "other price", "other units", "other product"],
)
async def test_two_photos_of_one_receipt_may_differ_by_a_misread(
    change: dict[str, Any], kinds: int, tmp_path: Path, settings: Settings
) -> None:
    again = [msgspec.structs.replace(SHOPPED[0], **change), SHOPPED[1]]
    for read, page in ((SHOPPED, b"one"), (again, b"two")):
        capture(tmp_path, "", [model(read, "rewe")], GEMINI, pages=[page])

    result = await triage(tmp_path, settings.database_url)

    assert [f.kind for f in result.findings].count("possible_duplicate") == kinds


async def test_screenshots_in_another_order_are_a_possible_duplicate(
    tmp_path: Path, settings: Settings
) -> None:
    for read, page in ((SHOPPED, b"one"), (SHOPPED[::-1], b"two")):
        capture(tmp_path, "", [model(read, "rewe")], GEMINI, pages=[page])

    result = await triage(tmp_path, settings.database_url)

    assert [f.kind for f in result.findings].count("possible_duplicate") == 1


async def test_ocr_alone_that_lost_rows_is_rows_missed(tmp_path: Path, findings: Findings) -> None:
    """Without a model read, only the receipt's own total shows that a row is gone."""
    lines = text("dm-ebon").splitlines()
    cut = "\n".join(line for line in lines if "AXE Deo Spr" not in line)
    name = capture(tmp_path, cut, [], kind="pdf")

    detail = "no model read, OCR read less than the receipt's total"
    assert await findings(tmp_path) == Counter([Finding(name, "dm", "rows_missed", None, detail)])


async def test_a_suggestion_nobody_reviewed_is_unchecked_until_a_person_checks_it(
    tmp_path: Path, settings: Settings
) -> None:
    """A checked row comes back only when matching suggests another food for it."""
    bought = rows("dm-ebon")
    name = capture(tmp_path, text("dm-ebon"), [model(bought, "dm")], kind="pdf")

    before = (await triage(tmp_path, settings.database_url)).findings
    assert {finding.kind for finding in before} == {"unchecked"}
    suggested = {str(finding.row): finding.detail for finding in before}
    assert suggested.keys() == {row.name for row in bought}
    assert suggested["POWERBAR 40% PROT.RGL CHOCO40G"] == "protein_bar"
    assert suggested["AXE DEO SPR. FF MARSHM"] == "none"

    with pytest.raises(Refused, match="does not show"):
        check_off(before, name, tmp_path)
    write_details(before, tmp_path / "triage.tsv")
    assert check_off(before, name, tmp_path) == len(suggested)
    assert (await triage(tmp_path, settings.database_url)).findings == []

    entry = Entry(checked={**suggested, "POWERBAR 40% PROT.RGL CHOCO40G": "muesli"})
    write_ledger(tmp_path, Ledger(captures={name: entry}))
    assert (await triage(tmp_path, settings.database_url)).findings == [
        Finding(name, "dm", "unchecked", "POWERBAR 40% PROT.RGL CHOCO40G", "protein_bar")
    ]


def test_checking_a_capture_off_leaves_every_other_finding(tmp_path: Path) -> None:
    name, other = (f"{HOUSEHOLD}/{uuid4()}" for _ in range(2))
    findings = [
        Finding(name, "rewe", "unchecked", "ZQX REIS", "rice"),
        Finding(name, "rewe", "units", "ZQX KEKS", "reads 1, kept 2"),
        Finding(other, "rewe", "unchecked", "ZQX EIS", "ice_cream"),
    ]
    write_details(findings, tmp_path / "triage.tsv")

    assert check_off(findings, name, tmp_path) == 1
    assert read_ledger(tmp_path) == Ledger(captures={name: Entry(checked={"ZQX REIS": "rice"})})


async def test_the_photo_kept_lists_the_suggestions_of_both(
    tmp_path: Path, settings: Settings
) -> None:
    read = [model(EBON, "rewe")]
    first, second = (
        capture(tmp_path, text("rewe-ebon"), read, received_at=at, pages=[page])
        for at, page in ((EARLIER, b"one"), (LATER, b"two"))
    )

    result = await triage(tmp_path, settings.database_url)

    kinds = {(finding.capture, finding.kind) for finding in result.findings}
    assert kinds == {(first, "unchecked"), (second, "possible_duplicate")}


@pytest.mark.ocr
async def test_ocr_reads_the_images_again(tmp_path: Path, settings: Settings) -> None:
    """Stored OCR text that read nothing no longer counts once OCR reads the image."""
    photo = (CORPUS / "rewe-sideways" / "1.jpg").read_bytes()
    read = [model(rows("rewe-sideways"), "rewe")]
    capture(tmp_path, "", read, answered_by=GEMINI, pages=[photo])

    stored = await triage(tmp_path, settings.database_url)
    again = await triage(tmp_path, settings.database_url, ocr=True)

    assert [finding.kind for finding in stored.findings] == ["rows_missed"]
    assert {finding.kind for finding in again.findings} == {"unchecked"}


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
    penny = capture(tmp_path, HEADERLESS, [model(EBON, "penny")])

    result = await triage(tmp_path, settings.database_url)

    assert [(f.capture, f.store, f.kind) for f in result.findings] == [
        (penny, "penny", "new_chain")
    ]


async def test_one_receipt_is_a_possible_duplicate_whatever_store_the_models_name(
    tmp_path: Path, settings: Settings
) -> None:
    """Two scans of one receipt whose models disagree on the store still reach a person."""
    first = capture(tmp_path, HEADERLESS, [model(EBON, "rewe")], received_at=EARLIER)
    second = capture(
        tmp_path, HEADERLESS, [model(EBON, "penny")], received_at=LATER, pages=[b"two"]
    )

    result = await triage(tmp_path, settings.database_url)

    assert [f.capture for f in result.findings if f.kind == "possible_duplicate"] == [second]
    assert first != second


@pytest.mark.parametrize("other", ["--keys", "--details", "--ocr", "--check=group.txt"])
def test_telling_two_captures_apart_takes_no_other_option(
    other: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    pair = [f"{HOUSEHOLD}/{uuid4()}", f"{HOUSEHOLD}/{uuid4()}"]
    argv = ["triage_captures", str(tmp_path), "--distinct", *pair, other]
    monkeypatch.setattr(sys, "argv", argv)

    with pytest.raises(SystemExit) as stopped:
        triage_captures.main()

    assert stopped.value.code == 2
    assert "give it alone" in capsys.readouterr().err


async def test_pdf_captures_hash_receipt_pdf_and_use_pdf_read(
    tmp_path: Path, findings: Findings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Two different PDF captures do not collide as duplicates, identical PDFs do, `--ocr`
    never calls `photo_text` on a PDF capture, and a PDF store in PARSERS uses `rows_missed`."""

    def boom(images: list[bytes]) -> str:
        raise AssertionError("photo_text must not run on PDF captures")

    monkeypatch.setattr(triage_captures, "photo_text", boom)
    wolt_rows = rows("wolt-market-1")
    first = capture(
        tmp_path,
        text("wolt-market-1"),
        [model(wolt_rows, "wolt")],
        kind="pdf",
        pdf=b"%PDF-1.4 one",
        received_at=EARLIER,
    )
    second = capture(
        tmp_path,
        text("rewe-ebon"),
        [model(EBON, "rewe")],
        kind="email",
        pdf=b"%PDF-1.4 two",
        received_at=LATER,
    )
    duplicate = capture(
        tmp_path,
        text("rewe-ebon"),
        [model(EBON, "rewe")],
        kind="email",
        pdf=b"%PDF-1.4 two",
        received_at=LATER + timedelta(minutes=1),
    )

    result = await findings(tmp_path, ocr=True)

    assert [finding for finding in result if finding.kind != "unchecked"] == [
        Finding(duplicate, "rewe", "duplicate", None, f"of {second}", second)
    ]
    assert {f.capture for f in result if f.kind == "unchecked"} == {first, second}


async def test_pdf_capture_with_missed_wolt_rows_is_rows_missed_not_photo_parser_missing(
    tmp_path: Path, findings: Findings
) -> None:
    wolt_rows = [*rows("wolt-market-1"), ReceiptLine("EXTRA", "EXTRA", 1)]
    name = capture(
        tmp_path,
        text("wolt-market-1"),
        [model(wolt_rows, "wolt")],
        kind="pdf",
        pdf=b"%PDF-1.4 wolt",
    )

    result = await findings(tmp_path)

    [finding] = result
    assert (finding.capture, finding.store, finding.kind) == (name, "wolt", "rows_missed")


async def test_triage_compares_promoted_pdf_capture_against_its_receipt_txt(
    tmp_path: Path, findings: Findings, monkeypatch: pytest.MonkeyPatch
) -> None:
    def boom(images: list[bytes]) -> str:
        raise AssertionError("photo_text must not run on a promoted text receipt")

    monkeypatch.setattr(triage_captures, "photo_text", boom)
    captures_dir = tmp_path / "captures"
    eval_dir = tmp_path / "eval"
    kaufland_text = "Kaufland\nPreis EUR\nSALAMI 1,99 B\nSumme 1,99\n"
    name = capture(
        captures_dir,
        kaufland_text,
        [],
        kind="email",
        pdf=b"%PDF-1.4 kaufland",
    )
    receipt_name = "kaufland-abcdef012345"
    receipt(
        eval_dir / "approved" / receipt_name,
        rows=[{"text": "SALAMI", "name": "SALAMI", "units": 1}],
        labels={"SALAMI": "salami"},
        text=kaufland_text,
        manifest=True,
    )
    write_ledger(
        captures_dir,
        Ledger(
            captures={
                name: Entry(
                    Promotion(receipt_name, str(eval_dir), [sha256(kaufland_text.encode())])
                )
            }
        ),
    )

    result = await findings(captures_dir, eval_set=eval_dir)

    assert result == Counter()
