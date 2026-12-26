"""From backend run `uv run python -m scripts.triage_captures [folder] [--ocr] [--details]`.

Replays today's code on the receipt captures that `mise run captures:pull` copied from the
bucket, and prints only how much it still gets wrong: a count per kind and store, largest first.
With `--details` it writes one tab-separated line per finding, in the same order, to
`<folder>/triage.tsv`, which only this user reads: the lines name captures, rows and foods, which
stay out of terminal logs. Every field has its tabs, line breaks and other control characters
escaped, so a review's text never makes a line of its own. With `--keys` it prints instead the
key of each capture with a finding, one per line, followed by the key of the capture kept for a
`duplicate` or `possible_duplicate`; `--kind` and `--store` select the findings. Act on these
keys, never on lines of `triage.tsv`. A problem that a change fixed drops out on the next run.
`--check <group>` takes the first key of each line of a file `--keys` wrote, and fails unless
none of those captures has a finding and each is on this machine.

The store is the chain the receipt's header names, so a chain Speis does not read gets a parser
(`new_chain`), a store Speis reads only in uploads gets a photo parser (`photo_parser_missing`),
and a local shop improves the generic parser (`generic_miss`).

`folder` holds `<household>/<capture>/` folders and defaults to $SPEIS_CAPTURES, else
~/.local/share/speis/captures. The OCR text stored in `record.json` is parsed again. With
`--ocr`, OCR reads the images again, for a change to `receipts/photo.py`. A capture that was
promoted to the extended set, or could teach nothing, is gone from the folder after
`scripts.forget_capture`. A food the catalog lacks counts as matched once today's first
suggestion is the label that the capture's draft or approved receipt gives its row.

A capture whose approved receipt, or draft that passes approval's checks, a person checked is
compared with that receipt alone, as the extended tests compare it: OCR reads its redacted pages
again, with or without `--ocr`, and today's read must give its rows, and today's matching of its
rows its labels. The model reads and the review only count for
a capture without one, since a model can invent a row and a member can add the wrong food.

Captures of one household with byte-identical complete images are one receipt: the others are
`duplicate` of the one kept, the reviewed one, else the first received. Captures that only read
the same rows, but for a few misread letters, are `possible_duplicate`, keep their findings about
rows, and a person compares them.
`--distinct <capture> <other>` reads nothing: it records in the ledger beside the captures that
two captures a person compared are different purchases, so they are no longer reported as
possible duplicates of each other.

Nobody confirmed the foods of a capture without a review or a checked receipt, so each of its rows
is `unchecked`, with what matching suggests, unless it has a finding about its rows. A person
compares the rows and suggestions in `triage.tsv` with the photo. `--checked <capture>` then
records them in the ledger as right. It refuses suggestions `triage.tsv` does not show, and a row
is `unchecked` again only when its name or its suggestion changes.

A folder with images or a review but no `record.json` for a day is `incomplete`. With $R2_BUCKET
set, a capture the receipts bucket no longer has is `expired`, after the bucket was listed.

Matching a review runs on a database of its own on the Compose server (`mise run db`), with this
checkout's migrations and catalog, made for the run and dropped after it, as the tests do.
"""

import argparse
import asyncio
import hashlib
import sys
import time
import unicodedata
from collections import Counter
from collections.abc import Callable, Set
from difflib import SequenceMatcher
from pathlib import Path
from typing import Literal, NamedTuple, get_args
from uuid import UUID

import msgspec
from alembic import command
from alembic.config import Config
from msgspec import Struct
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from scripts.add_receipt import images_of
from scripts.captures import (
    PDF_FILE,
    AwsCli,
    Bucket,
    Entry,
    Ledger,
    Refused,
    Roots,
    buckets,
    capture_key,
    captures_root,
    eval_root,
    page_names,
    read_capture,
    read_ledger,
    read_review,
    reference,
    roots,
    write_ledger,
    write_private,
)
from scripts.chains import chain_of
from scripts.extended_receipt import (
    LABELS,
    TEXT,
    Expected,
    check_receipt,
    checked_draft,
    expected_rows,
)
from scripts.extended_receipt import labels as checked_labels
from scripts.receipt_benchmark import SIMILAR, comparable, score
from speis.barcodes.resolution import Suggested, Unknown
from speis.cli import run_sync_foods
from speis.foods.catalog import load_catalog
from speis.receipts.collect import (
    Capture,
    CaptureKind,
    ModelRead,
    OcrRead,
    Review,
    ReviewedLine,
    ocr_read,
    pdf_read,
)
from speis.receipts.lines import ParsedReceipt, ReceiptLine
from speis.receipts.matching import match_receipt
from speis.receipts.photo import photo_text
from speis.receipts.stores import (
    OTHER,
    PARSERS,
    PHOTO_PARSERS,
    UPLOAD_PARSERS,
    Parsers,
    StoreReceipt,
)
from tests.database import local_database

DETAILS = "triage.tsv"
# Matching as a new household sees it: no saved links.
NEW_HOUSEHOLD = UUID(int=0)

type Kind = Literal[
    "duplicate",  # the images of a capture kept, byte for byte: the detail names it
    "possible_duplicate",  # nearly the rows of a capture kept: a person compares the photos
    "incomplete",  # images or a review, but no record.json, for a day
    "expired",  # the receipts bucket no longer has it
    "unreadable",  # neither today's OCR nor any model read lines
    "new_chain",  # a chain Speis does not read
    "photo_parser_missing",  # a store Speis reads in uploads or mail, but no photo parser reads
    "generic_miss",  # no chain: the generic parser rejects it or misses rows the model read
    "rows_missed",  # a store with a parser: it rejects the receipt or misses rows the model read
    "wrong_first",  # added with a catalog food, matching suggests another one first
    "missed_food",  # added with a catalog food, matching suggests none
    "false_food",  # not food or left without a food, matching suggests a food
    "custom_food",  # added with a food the catalog lacks
    "units",  # the member kept other units than today's read gives
    "unaligned",  # today's read has no row of the reviewed text, so matching took its name
    "unchecked",  # no review: the detail is the food matching suggests, or `none`
]


class Finding(Struct, frozen=True):
    """`capture` is `<household>/<capture>`. `store` is a `PHOTO_PARSERS` key, a `CHAINS` slug or
    `other`. `row` is the printed name. `of` is the capture kept for a (possible) duplicate."""

    capture: str
    store: str
    kind: Kind
    row: str | None
    detail: str
    of: str | None = None


class Triage(Struct, frozen=True):
    """The findings, how many capture folders there are, and the keys of those with a
    `record.json`, which triage read."""

    findings: list[Finding]
    checked: int
    here: frozenset[str] = frozenset()


class Problem(NamedTuple):
    """What today's code gets wrong on one capture: a finding without its capture and store."""

    kind: Kind
    detail: str
    row: str | None = None
    of: str | None = None


class Pulled(Struct, frozen=True):
    """A capture as pulled, with what today's OCR makes of it."""

    name: str
    capture: Capture
    review: Review | None
    today: OcrRead
    model: ModelRead | None  # the reference model's read
    images: str | None  # sha256 over every image record.json counts, None when one is missing


def same_images(one: Pulled, other: Pulled) -> bool:
    return one.images is not None and one.images == other.images


def rows_read(capture: Pulled) -> list[ReceiptLine]:
    """The rows of today's read, else the reference model's."""
    model = capture.model
    receipt = capture.today.receipt or (model.receipt if model else None)
    return receipt.lines if receipt else []


def likeness(one: ReceiptLine, other: ReceiptLine) -> float:
    """How alike the names of two rows are, 0 when their units or prices differ. OCR misreads a
    letter or loses a price between two photos of one row."""
    prices = {one.unit_price_cents, other.unit_price_cents} - {None}
    if one.units != other.units or len(prices) > 1:
        return 0
    return SequenceMatcher(None, comparable(one.name), comparable(other.name)).ratio()


def same_rows(one: Pulled, other: Pulled) -> bool:
    """Whether both read the same rows, in any order, since a member can upload screenshots in
    another one. Never below 2 rows, so one-line receipts do not count as the same. The store does
    not matter: two models may name different stores for one receipt, and a person compares the
    photos anyway."""
    rows, others = rows_read(one), rows_read(other)
    if not len(rows) == len(others) >= 2:
        return False
    left = list(others)
    for row in rows:
        best = max(left, key=lambda other: likeness(row, other))
        if likeness(row, best) < SIMILAR:
            return False
        left.remove(best)
    return True


def store_of(capture: Pulled) -> str:
    """The chain the text names, else the store the model named, else the store today's parser
    reads, else `other`. A named store comes before a parser's: REWE's parser reads a Penny
    receipt too, and the models name every store in STORE_NAMES."""
    today, model = capture.today, capture.model
    if chain := chain_of(today.text):
        return chain
    if model and model.receipt and model.receipt.store != OTHER:
        return model.receipt.store
    return today.receipt.store if today.receipt else OTHER


def parsers_for(kind: CaptureKind) -> Parsers:
    return PHOTO_PARSERS if kind == "photo" else UPLOAD_PARSERS


def miss_kind(store: str, *, kind: CaptureKind = "photo") -> Kind:
    """Who should have read a receipt of `store`: a parser to write, a photo parser to write,
    the generic parser, or the store's parser."""
    if store == OTHER:
        return "generic_miss"
    if store in parsers_for(kind):
        return "rows_missed"
    return "photo_parser_missing" if store in PARSERS else "new_chain"


def read_finding(capture: Pulled, store: str) -> Problem | None:
    """What today's parsers get wrong against the reference model's read. A store no parser
    reads is wrong even without a model read: the text named it."""
    today, model = capture.today, capture.model
    capture_kind = capture.capture.kind
    parsers = parsers_for(capture_kind)
    kind = miss_kind(store, kind=capture_kind)
    if store not in parsers:
        if model and model.receipt:
            return Problem(kind, f"{model.model} read {len(model.receipt.lines)} rows")
        read = len(today.receipt.lines) if today.receipt else 0
        return Problem(kind, f"no model read, OCR read {read} rows")
    if today.receipt is None and model is None:
        errors = [f"{read.model} {read.error or 'no lines'}" for read in capture.capture.models]
        return Problem("unreadable", ", ".join([f"OCR {today.error}", *errors]))
    if today.receipt and today.receipt.store != store:
        return Problem(kind, f"read as {today.receipt.store}")
    if model is None:
        # Some parsers compare the rows with the receipt's own total or item count.
        if today.receipt and today.receipt.missing:
            return Problem(kind, "no model read, OCR read less than the receipt's total")
        return None
    assert model.receipt
    rows = model.receipt.lines
    if today.receipt is None:
        return Problem(kind, f"OCR {today.error}, {model.model} read {len(rows)} rows")
    expected = [{"name": row.name, "units": row.units} for row in rows]
    names, _ = score(expected, today.receipt.lines)
    if names < len(rows):
        return Problem(kind, f"OCR read {names} of the {len(rows)} rows {model.model} read")
    return None


class Truth(Struct, frozen=True):
    """A capture's checked draft or approved receipt: what a person found it says, and today's
    read of its own pages or text. Promotion read the rows from those redacted pages, and
    painting out personal data can change what OCR makes of the rest, so the capture's photos
    are no measure."""

    store: str
    rows: Expected
    labels: dict[str, str]
    today: OcrRead
    kind: CaptureKind = "photo"


def promoted(ledger: Ledger, roots: Roots) -> tuple[dict[str, Truth], dict[str, dict[str, str]]]:
    """Each promoted capture's checked receipt, by the capture's key. A capture whose receipt
    fails approval's checks, such as a draft still labelled `?`, gives the labels of its receipt
    instead, approved, else drafted, by row name."""
    truths, labels = {}, {}
    for key, entry in ledger.captures.items():
        if entry.promotion is None:
            continue
        receipt = roots.receipt(entry.promotion.receipt)
        folders = [receipt.approved, receipt.draft]
        try:
            truths[key] = checked_truth(*folders)
        except Refused:
            paths = [folder / LABELS for folder in folders]
            if path := next((path for path in paths if path.exists()), None):
                lines = path.read_text().splitlines()
                labels[key] = dict(line.split("\t", 1) for line in lines if "\t" in line)
    return truths, labels


def checked_truth(approved: Path, draft: Path) -> Truth:
    """The approved receipt, else the draft once it passes approval's checks."""
    if approved.is_dir():
        folder = approved
        check_receipt(folder, catalog=False)
    elif draft.is_dir():
        folder = draft
        checked_draft(folder)
    else:
        raise Refused(f"{draft.name} is neither approved nor drafted")
    rows = expected_rows(folder)
    labels = checked_labels(folder, rows, catalog=False)
    if (folder / TEXT).exists():
        today = pdf_read((folder / TEXT).read_text())
        kind: CaptureKind = "pdf"
    else:
        today = ocr_read(photo_text([page.read_bytes() for page in images_of(folder)]))
        kind = "photo"
    return Truth(folder.name.split("-", 1)[0], rows, labels, today, kind)


def truth_finding(truth: Truth) -> Problem | None:
    """What today's parsers get wrong on the pages or text of the capture's checked receipt, as
    the extended tests compare them: every row's text, name and units, in order, and `missing`."""
    today = truth.today
    rows = [(row.text, row.name, row.units) for row in truth.rows.rows]
    kind = miss_kind(truth.store, kind=truth.kind)
    if truth.store not in parsers_for(truth.kind):
        return Problem(kind, f"its receipt has {len(rows)} rows")
    if today.receipt is None:
        return Problem(kind, f"OCR {today.error}, its receipt has {len(rows)} rows")
    if today.receipt.store != truth.store:
        return Problem(kind, f"read as {today.receipt.store}")
    read = [(line.text, line.name, line.units) for line in today.receipt.lines]
    if read == rows and today.receipt.missing == truth.rows.missing:
        return None
    alike = (Counter(rows) & Counter(read)).total()
    return Problem(kind, f"OCR read {len(read)} rows, {alike} of the {len(rows)} its receipt has")


async def label_findings(db: AsyncSession, truth: Truth, foods: dict[UUID, str]) -> list[Problem]:
    """What matching gets wrong against the labels of the capture's checked receipt, as the
    extended tests replay its rows."""
    lines = [ReceiptLine(row.text, row.name, row.units) for row in truth.rows.rows]
    receipt = await match_receipt(db, NEW_HOUSEHOLD, ParsedReceipt(lines), truth.store)
    found: list[Problem] = []
    for line, item in zip(lines, receipt.items, strict=True):
        label = truth.labels[line.name]
        first = item.match.food_ids[0] if isinstance(item.match, Suggested) else None
        suggested = foods.get(first, str(first)) if first else None
        if label == "none" and item.match == Unknown(product=None):
            continue
        if suggested in label.split("|"):
            continue
        kind = (
            "false_food" if label == "none" else "missed_food" if first is None else "wrong_first"
        )
        detail = f"labelled {label}, suggests {suggested or 'nothing'}"
        found.append(Problem(kind, detail, line.name))
    return found


def food_finding(
    line: ReviewedLine, first: UUID | None, foods: dict[UUID, str], label: str | None
) -> Problem | None:
    """What matching gets wrong against the food the member kept. A food the catalog lacks is
    checked against `label`, the row's label in the capture's draft or approved receipt."""
    suggested = foods.get(first, str(first)) if first else None
    if line.outcome in ("not_food", "no_food") and suggested is not None:
        return Problem("false_food", f"{line.outcome}, suggests {suggested}", line.name)
    if line.outcome != "added":
        return None
    assert line.food_id
    want = foods.get(line.food_id)
    if want is None:
        if label is None:
            return Problem("custom_food", f"added as {line.food_name}", line.name)
        if (suggested or "none") in label.split("|"):
            return None
        detail = f"labelled {label}, suggests {suggested or 'nothing'}"
        return Problem("custom_food", detail, line.name)
    if suggested is None:
        return Problem("missed_food", f"added as {want}, suggests nothing", line.name)
    if first != line.food_id:
        return Problem("wrong_first", f"added as {want}, suggests {suggested} first", line.name)
    return None


def aligned(line: ReviewedLine | ReceiptLine) -> tuple[str, str]:
    """What a reviewed line and today's row share: the text, else the name of a counter row."""
    return ("text", line.text) if line.text is not None else ("name", line.name)


async def review_findings(
    db: AsyncSession,
    review: Review,
    today: StoreReceipt | None,
    store: str,
    foods: dict[UUID, str],
    labels: dict[str, str],
) -> list[Problem]:
    """Matching replays today's row for each reviewed line of the same text, else the reviewed
    name, and says so when today's read has rows at all."""
    rows: dict[tuple[str, str], ReceiptLine] = {}
    units = Counter[tuple[str, str]]()
    for row in today.lines if today else []:
        rows.setdefault(aligned(row), row)
        units[aligned(row)] += row.units
    replayed = [rows.get(aligned(line)) for line in review.lines]
    lines = [
        ReceiptLine(line.text, row.name if row else line.name, line.read_units)
        for line, row in zip(review.lines, replayed, strict=True)
    ]
    receipt = await match_receipt(db, NEW_HOUSEHOLD, ParsedReceipt(lines), store)
    found: list[Problem] = []
    for line, row, item in zip(review.lines, replayed, receipt.items, strict=True):
        first = item.match.food_ids[0] if isinstance(item.match, Suggested) else None
        name = row.name if row else line.name
        if problem := food_finding(line, first, foods, labels.get(name)):
            found.append(problem)
        if today and row is None:
            found.append(
                Problem("unaligned", "no row of this text today, matched by name", line.name)
            )
        read = units[aligned(line)]
        if row and line.outcome == "added" and read != line.units:
            found.append(Problem("units", f"reads {read}, kept {line.units}", line.name))
    return found


async def unchecked_findings(
    db: AsyncSession,
    today: StoreReceipt,
    store: str,
    foods: dict[UUID, str],
    checked: dict[str, str],
) -> list[Problem]:
    """What matching suggests for each row, but for the suggestions a person `checked`."""
    receipt = await match_receipt(db, NEW_HOUSEHOLD, ParsedReceipt(today.lines), store)
    found = []
    for line, item in zip(today.lines, receipt.items, strict=True):
        first = item.match.food_ids[0] if isinstance(item.match, Suggested) else None
        suggested = foods.get(first, str(first)) if first else "none"
        if checked.get(line.name) != suggested:
            found.append(Problem("unchecked", suggested, line.name))
    return found


class TriageRun(Struct, frozen=True):
    """What triage knows before it compares each capture: the captures each duplicates, the
    checked receipts, the labels of receipts not yet checked, each catalog food's key, and the
    suggestions a person checked, by row name."""

    dropped: dict[str, str]
    possible: dict[str, str]
    truths: dict[str, Truth]
    labels: dict[str, dict[str, str]]
    foods: dict[UUID, str]
    checked: dict[str, dict[str, str]]

    def store(self, capture: Pulled) -> str:
        truth = self.truths.get(capture.name)
        return truth.store if truth else store_of(capture)


async def problems(db: AsyncSession, capture: Pulled, store: str, run: TriageRun) -> list[Problem]:
    """What today's code gets wrong on one capture: against its checked receipt when it has one,
    else against the reference model's read and the member's review."""
    if of := run.dropped.get(capture.name):
        return [Problem("duplicate", f"of {of}", of=of)]
    found: list[Problem] = []
    if of := run.possible.get(capture.name):
        found.append(Problem("possible_duplicate", f"reads the rows of {of}", of=of))
    if truth := run.truths.get(capture.name):
        if read := truth_finding(truth):
            found.append(read)
        return found + await label_findings(db, truth, run.foods)
    if read := read_finding(capture, store):
        found.append(read)
    if capture.review:
        # The member's matching ran with `other` for a store no parser reads.
        matched = store if store in parsers_for(capture.capture.kind) else OTHER
        labels = run.labels.get(capture.name, {})
        found += await review_findings(
            db, capture.review, capture.today.receipt, matched, run.foods, labels
        )
    elif not found and capture.today.receipt:
        checked = run.checked.get(capture.name, {})
        found += await unchecked_findings(db, capture.today.receipt, store, run.foods, checked)
    return found


DAY = 24 * 60 * 60


def capture_folders(folder: Path) -> dict[str, Path]:
    """Each `<household>/<capture>` folder by its key, without any other folder."""
    found = {}
    for path in sorted(folder.glob("*/*/")):
        try:
            found[capture_key(path, folder)] = path
        except Refused:
            continue
    return found


def read_captures(folders: dict[str, Path], *, ocr: bool) -> list[Pulled]:
    """Each capture from its folder's `record.json`."""
    pulled = []
    for name, path in folders.items():
        capture = msgspec.json.decode((path / "record.json").read_bytes(), type=Capture)
        review = read_review(path)
        if capture.kind == "photo":
            paths = images_of(path)
            images = [p.read_bytes() for p in paths]
            text = photo_text(images) if ocr else capture.ocr.text
            complete = [p.name for p in paths] == page_names(capture.images)
            digest = hashlib.sha256(b"".join(hashlib.sha256(image).digest() for image in images))
            sha = digest.hexdigest() if complete else None
            today = ocr_read(text)
        else:
            pdf_path = path / PDF_FILE
            sha = hashlib.sha256(pdf_path.read_bytes()).hexdigest() if pdf_path.is_file() else None
            today = pdf_read(capture.ocr.text, channel=capture.kind)
        pulled.append(Pulled(name, capture, review, today, reference(capture), sha))
    return pulled


def incomplete(folders: dict[str, Path], now: float) -> list[str]:
    """The captures among `folders`, which have no `record.json`, whose newest file is a day old
    or older."""
    stale = []
    for name, path in folders.items():
        files = [file for file in path.iterdir() if file.is_file()]
        newest = max((file.stat().st_mtime for file in files), default=now)
        if now - newest >= DAY:
            stale.append(name)
    return stale


def grouped(
    pulled: list[Pulled],
    alike: Callable[[Pulled, Pulled], bool],
    apart: Set[frozenset[str]] = frozenset(),
) -> dict[str, str]:
    """Each capture that is `alike` one of its household before it, mapped to the first of those a
    person did not tell `apart` from it. The reviewed captures come first, then the first
    received."""
    households: dict[UUID, list[Pulled]] = {}
    found = {}
    for capture in sorted(pulled, key=lambda c: (c.review is None, c.capture.received_at, c.name)):
        before = households.setdefault(capture.capture.household_id, [])
        for other in before:
            if frozenset((capture.name, other.name)) not in apart and alike(capture, other):
                found[capture.name] = other.name
                break
        before.append(capture)
    return found


def escaped(field: str) -> str:
    """`field` on one line of one TSV column: backslashes, tabs, line breaks and every other
    control character written as escapes."""
    named = {"\\": "\\\\", "\t": "\\t", "\n": "\\n", "\r": "\\r"}
    return "".join(
        named.get(c)
        or (f"\\u{ord(c):04x}" if unicodedata.category(c) in ("Cc", "Cf", "Zl", "Zp") else c)
        for c in field
    )


async def triage(
    folder: Path,
    database_url: str,
    *,
    ocr: bool = False,
    eval_set: Path | None = None,
    listed: set[str] | None = None,
    now: float | None = None,
) -> Triage:
    """`listed` holds the captures the receipts bucket has, None when it was not listed."""
    folders = capture_folders(folder)
    here = frozenset(name for name, path in folders.items() if (path / "record.json").exists())
    gone = set() if listed is None else folders.keys() - listed
    findings = [
        Finding(name, OTHER, "expired", None, "not in the receipts bucket") for name in gone
    ]
    live = {name: path for name, path in folders.items() if name not in gone}
    stale = incomplete({k: v for k, v in live.items() if k not in here}, now or time.time())
    findings += [Finding(name, OTHER, "incomplete", None, "no record.json") for name in stale]
    readable = {name: path for name, path in live.items() if name in here}
    pulled = await asyncio.to_thread(read_captures, readable, ocr=ocr)
    ledger = read_ledger(folder)
    dropped = grouped(pulled, same_images)
    kept = [capture for capture in pulled if capture.name not in dropped]
    possible = grouped(kept, same_rows, {frozenset(pair) for pair in ledger.apart})
    truths, labels = promoted(ledger, Roots(folder, eval_set or eval_root()))
    foods = {food.id: food.key for food in load_catalog().foods}
    checked = {key: entry.checked for key, entry in ledger.captures.items()}
    run = TriageRun(dropped, possible, truths, labels, foods, checked)
    engine = create_async_engine(database_url)
    try:
        async with AsyncSession(engine) as db:
            for capture in pulled:
                store = run.store(capture)
                findings += [
                    Finding(capture.name, store, p.kind, p.row, p.detail, p.of)
                    for p in await problems(db, capture, store, run)
                ]
    finally:
        await engine.dispose()
    return Triage(findings, len(folders), here)


def ordered(
    findings: list[Finding],
) -> tuple[list[tuple[tuple[Kind, str], int]], list[Finding]]:
    """Groups of (kind, store) by size, largest first, and the findings in that order."""
    sizes = Counter[tuple[Kind, str]]((finding.kind, finding.store) for finding in findings)
    groups = sorted(sizes.items(), key=lambda group: (-group[1], *group[0]))
    rank = {group: index for index, (group, _) in enumerate(groups)}
    return groups, sorted(findings, key=lambda f: (rank[f.kind, f.store], f.capture, f.row or ""))


def summary(result: Triage) -> str:
    """The count of each (kind, store) group, largest first. It names no capture, row or food."""
    groups, _ = ordered(result.findings)
    sizes = "".join(f"{size:5}  {kind:<20} {store}\n" for (kind, store), size in groups)
    return f"{result.checked} captures checked\n{sizes}"


def detail_line(finding: Finding) -> str:
    row = [finding.kind, finding.store, finding.capture, finding.row or "", finding.detail]
    return "\t".join(map(escaped, row))


def write_details(findings: list[Finding], path: Path) -> None:
    """One tab-separated line per finding, in the summary's order, readable only by this user:
    kind, store, capture, row, detail, each escaped."""
    write_private(path, "".join(detail_line(finding) + "\n" for finding in ordered(findings)[1]))


def key_lines(findings: list[Finding], kind: Kind | None, store: str | None) -> list[str]:
    """One line per capture with a selected finding: its key, and the key of the capture kept for
    a (possible) duplicate. Both are keys of capture folders, never text a member wrote."""
    lines = (
        " ".join(filter(None, [finding.capture, finding.of]))
        for finding in ordered(findings)[1]
        if kind in (None, finding.kind) and store in (None, finding.store)
    )
    return list(dict.fromkeys(lines))


def of_group(findings: list[Finding], group: str) -> tuple[list[Finding], set[str]]:
    """The findings of the captures that `group`, lines as `--keys` prints them, names first on
    a line, and those captures. A capture kept for a duplicate is not chosen by its line."""
    chosen = {line.split()[0] for line in group.splitlines() if line.strip()}
    return [finding for finding in findings if finding.capture in chosen], chosen


def bucket_listing(bucket: Bucket) -> set[str] | None:
    """The captures the receipts bucket has, None without $R2_BUCKET or when listing fails."""
    try:
        receipts, _ = buckets()
        if receipts is None:
            return None
        listing = bucket.etags(receipts, "receipts/")
    except Refused as refused:
        print(
            f"The receipts bucket was not listed, so no capture counts as expired: {refused}",
            file=sys.stderr,
        )
        return None
    return {"/".join(name.split("/")[1:3]) for name in listing}


def tell_apart(pair: list[Path], *, captures: Path, eval_set: Path) -> list[str]:
    """Record in the ledger that the two captures are different purchases, though they read the
    same rows, so triage no longer reports them as possible duplicates. Returns their keys."""
    checked = roots(captures, eval_set)
    keys = [capture_key(folder, checked.captures) for folder in pair]
    for folder, key in zip(pair, keys, strict=True):
        read_capture(folder.resolve(), key)
    if keys[0] == keys[1]:
        raise Refused("--distinct needs two captures")
    ledger = read_ledger(checked.captures)
    low, high = sorted(keys)
    if (low, high) not in ledger.apart:
        ledger.apart.append((low, high))
    write_ledger(checked.captures, ledger)
    return keys


def check_off(findings: list[Finding], capture: str, captures: Path) -> int:
    """Record in the ledger that a person found the suggestions of `capture`'s `unchecked`
    `findings` right. Returns how many. Refuses one that `triage.tsv` does not show, since the
    person compared the suggestions there."""
    unchecked = [f for f in findings if f.capture == capture and f.kind == "unchecked"]
    if not unchecked:
        raise Refused("the capture has no unchecked rows")
    details = captures / DETAILS
    shown = set(details.read_text().splitlines()) if details.exists() else set()
    if not {detail_line(finding) for finding in unchecked} <= shown:
        raise Refused(f"{DETAILS} does not show today's suggestions: run --details and compare")
    ledger = read_ledger(captures)
    checked = ledger.captures.setdefault(capture, Entry()).checked
    checked.update({finding.row: finding.detail for finding in unchecked if finding.row})
    write_ledger(captures, ledger)
    return len(unchecked)


def main() -> None:
    args = argparse.ArgumentParser(description="Print what today's code gets wrong on captures")
    args.add_argument("folder", type=Path, nargs="?", default=captures_root())
    args.add_argument("--ocr", action="store_true", help="read the images with OCR again")
    args.add_argument(
        "--details", action="store_true", help="write one line per finding to <folder>/triage.tsv"
    )
    args.add_argument(
        "--keys", action="store_true", help="print the key of each capture with a finding"
    )
    args.add_argument("--kind", choices=get_args(Kind.__value__), help="only this kind")
    args.add_argument("--store", help="only this store")
    args.add_argument(
        "--distinct",
        type=Path,
        nargs=2,
        metavar=("CAPTURE", "OTHER"),
        help="record that two possible duplicates are different purchases, and read nothing",
    )
    args.add_argument(
        "--checked",
        type=Path,
        metavar="CAPTURE",
        help="record that today's suggestions for this capture's unchecked rows are right",
    )
    args.add_argument(
        "--check",
        type=Path,
        metavar="GROUP",
        help="fail unless no capture GROUP names has a finding",
    )
    options = args.parse_args()
    if options.checked and (options.keys or options.check or options.details):
        args.error("--checked takes no other option than --ocr")
    if options.distinct:
        if options.keys or options.check or options.details or options.ocr or options.checked:
            args.error("--distinct reads nothing: give it alone")
        try:
            pair = tell_apart(options.distinct, captures=options.folder, eval_set=eval_root())
        except Refused as refused:
            sys.exit(f"Not told apart: {refused}")
        print(f"{pair[0]} and {pair[1]}: different purchases")
        return
    key = None
    if options.checked:
        try:
            key = capture_key(options.checked, roots(options.folder, eval_root()).captures)
        except Refused as refused:
            sys.exit(f"Not checked: {refused}")
    listed = bucket_listing(AwsCli())
    with local_database() as url:
        config = Config(Path(__file__).parents[1] / "alembic.ini")
        config.attributes["database_url"] = url
        config.attributes["configure_logging"] = False
        command.upgrade(config, "head")
        asyncio.run(run_sync_foods(url))
        result = asyncio.run(triage(options.folder, url, ocr=options.ocr, listed=listed))
    if key:
        try:
            count = check_off(result.findings, key, options.folder)
        except Refused as refused:
            sys.exit(f"Not checked: {refused}")
        print(f"{key}: {count} suggestions checked")
        return
    if options.keys:
        for line in key_lines(result.findings, options.kind, options.store):
            print(line)
        return
    if options.check:
        left, chosen = of_group(result.findings, options.check.read_text())
        absent = chosen - result.here
        print(summary(Triage(left, len(chosen))), end="")
        if left or absent or not chosen:
            sys.exit(f"Not passed: {len(left)} findings, {len(absent)} captures not read here")
        print("Passed: no capture of the group has a finding")
        return
    print(summary(result), end="")
    if options.details:
        details = options.folder / DETAILS
        write_details(result.findings, details)
        print(f"Findings in {details}")


if __name__ == "__main__":
    main()
