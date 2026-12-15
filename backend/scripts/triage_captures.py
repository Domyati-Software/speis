"""From backend run `uv run python -m scripts.triage_captures [folder] [--ocr] [--details]`.

Replays today's code on the receipt captures that `mise run captures:pull` copied from the
bucket, and prints only how much it still gets wrong: a count per kind and store, largest first.
With `--details` it writes one tab-separated line per finding, in the same order, to
`<folder>/triage.tsv`, which only this user reads: the lines name captures, rows and foods, which
stay out of terminal logs. A problem that a change fixed drops out on the next run. The store is
the chain the receipt's header names, so a chain Speis does not read gets a parser (`new_chain`),
a store Speis reads only in uploads gets a photo parser (`photo_parser_missing`), and a local
shop improves the generic parser (`generic_miss`).

`folder` holds `<household>/<capture>/` folders and defaults to $SPEIS_CAPTURES, else
~/.local/share/speis/captures. The OCR text stored in `record.json` is parsed again. With
`--ocr`, OCR reads the images again, for a change to `receipts/photo.py`. A capture that was
promoted to the extended set, or could teach nothing, is gone from the folder after
`scripts.forget_capture`.

A receipt scanned again in the same household counts once. Its other captures, with the same
images or the same read, are reported as `duplicate` of the one kept: the reviewed one, else the
first received.

Matching a review runs on a database of its own on the Compose server (`mise run db`), with this
checkout's migrations and catalog, made for the run and dropped after it, as the tests do.
"""

import argparse
import asyncio
import hashlib
from collections import Counter
from collections.abc import Hashable
from pathlib import Path
from typing import Literal
from uuid import UUID

import msgspec
from alembic import command
from alembic.config import Config
from msgspec import Struct
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from scripts.add_receipt import images_of
from scripts.captures import captures_root, chain_of, reference, write_private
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
    "duplicate",  # a receipt the household scanned again: the detail names the capture kept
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
]


class Finding(Struct, frozen=True):
    """`capture` is `<household>/<capture>`. `store` is a `PHOTO_PARSERS` key, a `CHAINS` slug or
    `other`. `row` is the printed name."""

    capture: str
    store: str
    kind: Kind
    row: str | None
    detail: str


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
    if model is None:
        return None
    assert model.receipt
    rows = model.receipt.lines
    kind: Kind = "generic_miss" if store == OTHER else "rows_missed"
    if today.receipt is None:
        return kind, f"OCR {today.error}, {model.model} read {len(rows)} rows"
    if today.receipt.store != store:
        return kind, f"read as {today.receipt.store}"
    expected = [{"name": row.name, "units": row.units} for row in rows]
    names, _ = score(expected, today.receipt.lines)
    if names < len(rows):
        return kind, f"OCR read {names} of the {len(rows)} rows {model.model} read"
    return None


def food_finding(
    line: ReviewedLine, first: UUID | None, keys: dict[UUID, str]
) -> tuple[Kind, str] | None:
    """What matching gets wrong against the food the member kept."""
    if line.outcome in ("not_food", "no_food") and first is not None:
        return "false_food", f"{line.outcome}, suggests {keys.get(first, first)}"
    if line.outcome != "added":
        return None
    assert line.food_id
    want = keys.get(line.food_id)
    if want is None:
        return "custom_food", f"added as {line.food_name}"
    if first is None:
        return "missed_food", f"added as {want}, suggests nothing"
    if first != line.food_id:
        return "wrong_first", f"added as {want}, suggests {keys.get(first, first)} first"
    return None


def units_finding(line: ReviewedLine, today: dict[str | None, int]) -> str | None:
    """What today's read gets wrong about the units the member kept. `today` holds the units of
    each text today's read gives. Without a row of the same text, only the member's correction of
    the read they got is left to report."""
    if line.text is not None and line.text in today:
        read = today[line.text]
        return None if read == line.units else f"reads {read}, kept {line.units}"
    if line.units == line.read_units:
        return None
    return f"no row of this text today, then read {line.read_units}, kept {line.units}"


async def review_findings(
    db: AsyncSession, review: Review, today: StoreReceipt | None, store: str, keys: dict[UUID, str]
) -> list[tuple[str, Kind, str]]:
    lines = [ReceiptLine(line.text, line.name, line.read_units) for line in review.lines]
    receipt = await match_receipt(db, NEW_HOUSEHOLD, ParsedReceipt(lines), store)
    units = Counter[str | None]()
    for row in today.lines if today else []:
        units[row.text] += row.units
    found = []
    for line, item in zip(review.lines, receipt.items, strict=True):
        first = item.match.food_ids[0] if isinstance(item.match, Suggested) else None
        if finding := food_finding(line, first, keys):
            found.append((line.name, *finding))
        if line.outcome == "added" and (detail := units_finding(line, units)):
            found.append((line.name, "units", detail))
    return found


class Pulled(Struct, frozen=True):
    """A capture as pulled, with what today's OCR makes of it."""

    name: str
    capture: Capture
    review: Review | None
    today: OcrRead
    images: str | None  # sha256 over the images in upload order, None without images


def read_captures(folder: Path, *, ocr: bool) -> list[Pulled]:
    """Every capture with a `record.json`."""
    pulled = []
    for record in sorted(folder.glob("*/*/record.json")):
        path = record.parent
        capture = msgspec.json.decode(record.read_bytes(), type=Capture)
        review = None
        if (path / "review.json").exists():
            review = msgspec.json.decode((path / "review.json").read_bytes(), type=Review)
        images = [p.read_bytes() for p in images_of(path)]
        text = photo_text(images) if ocr else capture.ocr.text
        digest = hashlib.sha256(b"".join(hashlib.sha256(image).digest() for image in images))
        name = path.relative_to(folder).as_posix()
        pulled.append(
            Pulled(name, capture, review, ocr_read(text), digest.hexdigest() if images else None)
        )
    return pulled


def duplicates(pulled: list[Pulled]) -> dict[str, str]:
    """Each duplicate capture's name, mapped to the name of the capture kept in its stead. Captures
    of one household with the same images or the same `read_key` are one receipt, also through a
    third. The kept one is reviewed, else received first."""
    root = list(range(len(pulled)))

    def find(index: int) -> int:
        while root[index] != index:
            index = root[index]
        return index

    first: dict[Hashable, int] = {}
    for index, capture in enumerate(pulled):
        household = capture.capture.household_id
        keys = [("images", capture.images), ("read", read_key(capture.capture, capture.today))]
        for key in [(household, kind, value) for kind, value in keys if value is not None]:
            root[find(index)] = find(first.setdefault(key, index))
    groups: dict[int, list[Pulled]] = {}
    for index, capture in enumerate(pulled):
        groups.setdefault(find(index), []).append(capture)
    dropped = {}
    for group in groups.values():
        kept = min(group, key=lambda c: (c.review is None, c.capture.received_at, c.capture.id))
        dropped |= {capture.name: kept.name for capture in group if capture is not kept}
    return dropped


async def triage(folder: Path, database_url: str, *, ocr: bool = False) -> Triage:
    pulled = await asyncio.to_thread(read_captures, folder, ocr=ocr)
    dropped = duplicates(pulled)
    keys = {food.id: food.key for food in load_catalog().foods}
    findings: list[Finding] = []
    engine = create_async_engine(database_url)
    try:
        async with AsyncSession(engine) as db:
            for capture in pulled:
                store = store_of(capture.today, reference(capture.capture))
                if kept := dropped.get(capture.name):
                    findings.append(Finding(capture.name, store, "duplicate", None, f"of {kept}"))
                    continue
                if read := read_finding(capture.capture, capture.today, store):
                    kind, detail = read
                    findings.append(Finding(capture.name, store, kind, None, detail))
                if capture.review:
                    # The member's matching ran with `other` for a store no parser reads.
                    matched = store if store in PHOTO_PARSERS else OTHER
                    found = await review_findings(
                        db, capture.review, capture.today.receipt, matched, keys
                    )
                    for row, kind, detail in found:
                        findings.append(Finding(capture.name, store, kind, row, detail))
    finally:
        await engine.dispose()
    return Triage(findings, len(pulled))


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
    kind, store, capture, row, detail."""
    _, ordered_findings = ordered(findings)
    rows = (
        [finding.kind, finding.store, finding.capture, finding.row or "", finding.detail]
        for finding in ordered_findings
    )
    write_private(path, "".join("\t".join(row) + "\n" for row in rows))


def main() -> None:
    args = argparse.ArgumentParser(description="Print what today's code gets wrong on captures")
    args.add_argument("folder", type=Path, nargs="?", default=captures_root())
    args.add_argument("--ocr", action="store_true", help="read the images with OCR again")
    args.add_argument(
        "--details", action="store_true", help="write one line per finding to <folder>/triage.tsv"
    )
    options = args.parse_args()
    with local_database() as url:
        config = Config(Path(__file__).parents[1] / "alembic.ini")
        config.attributes["database_url"] = url
        config.attributes["configure_logging"] = False
        command.upgrade(config, "head")
        asyncio.run(run_sync_foods(url))
        result = asyncio.run(triage(options.folder, url, ocr=options.ocr))
    print(summary(result), end="")
    if options.details:
        details = options.folder / "triage.tsv"
        write_details(result.findings, details)
        print(f"Findings in {details}")


if __name__ == "__main__":
    main()
