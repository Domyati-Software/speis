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

The store is the chain the receipt's header names, so a chain Speis does not read gets a parser
(`new_chain`), a store Speis reads only in uploads gets a photo parser (`photo_parser_missing`),
and a local shop improves the generic parser (`generic_miss`).

`folder` holds `<household>/<capture>/` folders and defaults to $SPEIS_CAPTURES, else
~/.local/share/speis/captures. The OCR text stored in `record.json` is parsed again. With
`--ocr`, OCR reads the images again, for a change to `receipts/photo.py`. A capture that was
promoted to the extended set, or could teach nothing, is gone from the folder after
`scripts.forget_capture`. A food the catalog lacks counts as matched once today's first
suggestion is the label that the capture's draft or approved receipt gives its row.

Captures of one household with byte-identical complete images are one receipt: the others are
`duplicate` of the one kept, the reviewed one, else the first received. Captures that only read
the same rows are `possible_duplicate`, keep their other findings, and a person compares them.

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
from collections.abc import Callable, Hashable
from pathlib import Path
from typing import Literal, get_args
from uuid import UUID

import msgspec
from alembic import command
from alembic.config import Config
from msgspec import Struct
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from scripts.add_receipt import images_of
from scripts.captures import (
    STAGES,
    AwsCli,
    Bucket,
    Refused,
    buckets,
    capture_key,
    captures_root,
    chain_of,
    eval_root,
    read_ledger,
    reference,
    write_private,
)
from scripts.receipt_benchmark import score
from speis.barcodes.routes import Suggested
from speis.cli import run_sync_foods
from speis.foods.catalog import load_catalog
from speis.receipts.collect import Capture, ModelRead, OcrRead, Review, ReviewedLine, ocr_read
from speis.receipts.lines import ParsedReceipt, ReceiptLine
from speis.receipts.photo import photo_text
from speis.receipts.routes import match_receipt
from speis.receipts.stores import OTHER, PHOTO_PARSERS, STORE_NAMES, StoreReceipt
from tests.database import local_database

# Matching as a new household sees it: no saved links.
NEW_HOUSEHOLD = UUID(int=0)

type Kind = Literal[
    "duplicate",  # the images of a capture kept, byte for byte: the detail names it
    "possible_duplicate",  # the same rows as a capture kept: a person compares the photos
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
    findings: list[Finding]
    checked: int


def read_key(capture: Capture, today: OcrRead) -> Hashable | None:
    """The store and the multiset of rows (name, units, unit price) of today's read, else the
    reference model's. None below 2 rows, so one-line receipts never count as the same."""
    model = reference(capture)
    receipt = today.receipt or (model.receipt if model else None)
    if receipt is None or len(receipt.lines) < 2:
        return None
    rows = Counter((row.name, row.units, row.unit_price_cents) for row in receipt.lines)
    return store_of(today, model), frozenset(rows.items())


def store_of(today: OcrRead, model: ModelRead | None) -> str:
    """The chain the text names, else the store today's parser reads, as without a header, else
    the store the model read, else `other`. The name comes first: REWE's parser reads a Penny
    receipt too."""
    if chain := chain_of(today.text):
        return chain
    if today.receipt and today.receipt.store != OTHER:
        return today.receipt.store
    return model.receipt.store if model and model.receipt else OTHER


def read_finding(capture: Capture, today: OcrRead, store: str) -> tuple[Kind, str] | None:
    """What today's parsers get wrong against the reference model's read. A store no photo parser
    reads is wrong even without a model read: the OCR text named it."""
    model = reference(capture)
    if store not in PHOTO_PARSERS:
        kind = "photo_parser_missing" if store in STORE_NAMES else "new_chain"
        if model and model.receipt:
            return kind, f"{model.model} read {len(model.receipt.lines)} rows"
        read = len(today.receipt.lines) if today.receipt else 0
        return kind, f"no model read, OCR read {read} rows"
    if today.receipt is None and model is None:
        errors = [f"{read.model} {read.error or 'no lines'}" for read in capture.models]
        return "unreadable", ", ".join([f"OCR {today.error}", *errors])
    kind: Kind = "generic_miss" if store == OTHER else "rows_missed"
    if today.receipt and today.receipt.store != store:
        return kind, f"read as {today.receipt.store}"
    if model is None:
        return None
    assert model.receipt
    rows = model.receipt.lines
    if today.receipt is None:
        return kind, f"OCR {today.error}, {model.model} read {len(rows)} rows"
    expected = [{"name": row.name, "units": row.units} for row in rows]
    names, _ = score(expected, today.receipt.lines)
    if names < len(rows):
        return kind, f"OCR read {names} of the {len(rows)} rows {model.model} read"
    return None


def food_finding(
    line: ReviewedLine, first: UUID | None, keys: dict[UUID, str], label: str | None
) -> tuple[Kind, str] | None:
    """What matching gets wrong against the food the member kept. A food the catalog lacks is
    checked against `label`, the row's label in the capture's draft or approved receipt."""
    suggested = keys.get(first, str(first)) if first else None
    if line.outcome in ("not_food", "no_food") and suggested is not None:
        return "false_food", f"{line.outcome}, suggests {suggested}"
    if line.outcome != "added":
        return None
    assert line.food_id
    want = keys.get(line.food_id)
    if want is None:
        if label is None:
            return "custom_food", f"added as {line.food_name}"
        if (suggested or "none") in label.split("|"):
            return None
        return "custom_food", f"labelled {label}, suggests {suggested or 'nothing'}"
    if suggested is None:
        return "missed_food", f"added as {want}, suggests nothing"
    if first != line.food_id:
        return "wrong_first", f"added as {want}, suggests {suggested} first"
    return None


def aligned(line: ReviewedLine | ReceiptLine) -> tuple[str, str]:
    """What a reviewed line and today's row share: the text, else the name of a counter row."""
    return ("text", line.text) if line.text is not None else ("name", line.name)


async def review_findings(
    db: AsyncSession,
    review: Review,
    today: StoreReceipt | None,
    store: str,
    keys: dict[UUID, str],
    labels: dict[str, str],
) -> list[tuple[str, Kind, str]]:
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
    found: list[tuple[str, Kind, str]] = []
    for line, row, item in zip(review.lines, replayed, receipt.items, strict=True):
        first = item.match.food_ids[0] if isinstance(item.match, Suggested) else None
        name = row.name if row else line.name
        if finding := food_finding(line, first, keys, labels.get(name)):
            found.append((line.name, *finding))
        if today and row is None:
            found.append((line.name, "unaligned", "no row of this text today, matched by name"))
        read = units[aligned(line)]
        if row and line.outcome == "added" and read != line.units:
            found.append((line.name, "units", f"reads {read}, kept {line.units}"))
    return found


class Pulled(Struct, frozen=True):
    """A capture as pulled, with what today's OCR makes of it."""

    name: str
    capture: Capture
    review: Review | None
    today: OcrRead
    images: str | None  # sha256 over every image record.json counts, None when one is missing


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
    """Every capture with a `record.json`."""
    pulled = []
    for name, path in folders.items():
        if not (path / "record.json").exists():
            continue
        capture = msgspec.json.decode((path / "record.json").read_bytes(), type=Capture)
        review = None
        if (path / "review.json").exists():
            review = msgspec.json.decode((path / "review.json").read_bytes(), type=Review)
        paths = images_of(path)
        images = [p.read_bytes() for p in paths]
        text = photo_text(images) if ocr else capture.ocr.text
        complete = [p.name for p in paths] == [f"{n}.jpg" for n in range(1, capture.images + 1)]
        digest = hashlib.sha256(b"".join(hashlib.sha256(image).digest() for image in images))
        pulled.append(
            Pulled(name, capture, review, ocr_read(text), digest.hexdigest() if complete else None)
        )
    return pulled


def incomplete(folders: dict[str, Path], now: float) -> list[str]:
    """The captures with files but no `record.json`, the newest file a day old or older."""
    stale = []
    for name, path in folders.items():
        files = [file for file in path.iterdir() if file.is_file()]
        newest = max((file.stat().st_mtime for file in files), default=now)
        if not (path / "record.json").exists() and now - newest >= DAY:
            stale.append(name)
    return stale


def kept_of(group: list[Pulled]) -> Pulled:
    """The capture a group keeps: the reviewed one, else the first received."""
    return min(group, key=lambda c: (c.review is None, c.capture.received_at, c.capture.id))


def grouped(pulled: list[Pulled], key: Callable[[Pulled], Hashable | None]) -> dict[str, str]:
    """Each capture of one household that shares a `key` with another, mapped to the capture its
    group keeps, which maps to nothing."""
    groups: dict[tuple[UUID, Hashable], list[Pulled]] = {}
    for capture in pulled:
        if (value := key(capture)) is not None:
            groups.setdefault((capture.capture.household_id, value), []).append(capture)
    found = {}
    for group in groups.values():
        kept = kept_of(group)
        found |= {capture.name: kept.name for capture in group if capture is not kept}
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
    findings: list[Finding] = []
    gone = set() if listed is None else folders.keys() - listed
    findings += [
        Finding(name, OTHER, "expired", None, "not in the receipts bucket") for name in gone
    ]
    stale = incomplete({k: v for k, v in folders.items() if k not in gone}, now or time.time())
    findings += [Finding(name, OTHER, "incomplete", None, "no record.json") for name in stale]
    live = {name: path for name, path in folders.items() if name not in gone}
    pulled = await asyncio.to_thread(read_captures, live, ocr=ocr)
    dropped = grouped(pulled, lambda capture: capture.images)
    kept = [capture for capture in pulled if capture.name not in dropped]
    possible = grouped(kept, lambda capture: read_key(capture.capture, capture.today))
    keys = {food.id: food.key for food in load_catalog().foods}
    labels = receipt_labels(folder, eval_set or eval_root())
    engine = create_async_engine(database_url)
    try:
        async with AsyncSession(engine) as db:
            for capture in pulled:
                store = store_of(capture.today, reference(capture.capture))
                if of := dropped.get(capture.name):
                    findings.append(Finding(capture.name, store, "duplicate", None, f"of {of}", of))
                    continue
                if of := possible.get(capture.name):
                    detail = f"reads the rows of {of}"
                    findings.append(
                        Finding(capture.name, store, "possible_duplicate", None, detail, of)
                    )
                if read := read_finding(capture.capture, capture.today, store):
                    kind, detail = read
                    findings.append(Finding(capture.name, store, kind, None, detail))
                if capture.review:
                    # The member's matching ran with `other` for a store no parser reads.
                    matched = store if store in PHOTO_PARSERS else OTHER
                    found = await review_findings(
                        db,
                        capture.review,
                        capture.today.receipt,
                        matched,
                        keys,
                        labels.get(capture.name, {}),
                    )
                    for row, kind, detail in found:
                        findings.append(Finding(capture.name, store, kind, row, detail))
    finally:
        await engine.dispose()
    return Triage(findings, len(folders))


def receipt_labels(captures: Path, eval_set: Path) -> dict[str, dict[str, str]]:
    """The labels of each promoted capture's receipt, approved, else drafted, by row name."""
    found = {}
    for key, entry in read_ledger(captures).items():
        paths = [eval_set / stage / str(entry.receipt) / "labels.tsv" for stage in STAGES[::-1]]
        if entry.receipt and (path := next((p for p in paths if p.exists()), None)):
            lines = path.read_text().splitlines()
            found[key] = dict(line.split("\t", 1) for line in lines if "\t" in line)
    return found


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


def write_details(findings: list[Finding], path: Path) -> None:
    """One tab-separated line per finding, in the summary's order, readable only by this user:
    kind, store, capture, row, detail, each escaped."""
    _, ordered_findings = ordered(findings)
    rows = (
        [finding.kind, finding.store, finding.capture, finding.row or "", finding.detail]
        for finding in ordered_findings
    )
    write_private(path, "".join("\t".join(map(escaped, row)) + "\n" for row in rows))


def keys(findings: list[Finding], kind: Kind | None, store: str | None) -> list[str]:
    """One line per capture with a selected finding: its key, and the key of the capture kept for
    a (possible) duplicate. Both are keys of capture folders, never text a member wrote."""
    lines = (
        " ".join(filter(None, [finding.capture, finding.of]))
        for finding in ordered(findings)[1]
        if kind in (None, finding.kind) and store in (None, finding.store)
    )
    return list(dict.fromkeys(lines))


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
    return {"/".join(key.split("/")[1:3]) for key in listing}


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
    options = args.parse_args()
    listed = bucket_listing(AwsCli())
    with local_database() as url:
        config = Config(Path(__file__).parents[1] / "alembic.ini")
        config.attributes["database_url"] = url
        config.attributes["configure_logging"] = False
        command.upgrade(config, "head")
        asyncio.run(run_sync_foods(url))
        result = asyncio.run(triage(options.folder, url, ocr=options.ocr, listed=listed))
    if options.keys:
        for line in keys(result.findings, options.kind, options.store):
            print(line)
        return
    print(summary(result), end="")
    if options.details:
        details = options.folder / "triage.tsv"
        write_details(result.findings, details)
        print(f"Findings in {details}")


if __name__ == "__main__":
    main()
