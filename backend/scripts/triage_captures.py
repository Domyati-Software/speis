"""From backend run `uv run python -m scripts.triage_captures [folder] [--ocr]`.

Replays today's code on the receipt captures that `mise run captures:pull` copied from the
bucket, and prints only what it still gets wrong: a count per kind and store, largest first,
then one tab-separated line per finding in the same order. A problem that a change fixed drops
out on the next run.

`folder` holds `<household>/<capture>/` folders and defaults to $SPEIS_CAPTURES, else
~/.local/share/speis/captures. A capture folder with a `skip` file, one line saying why, is left
out and counted. The OCR text stored in `record.json` is parsed again. With `--ocr`, OCR reads
the images again, for a change to `receipts/photo.py`.

Matching a review runs on a database of its own on the Compose server (`mise run db`), with this
checkout's migrations and catalog, made for the run and dropped after it, as the tests do.
"""

import argparse
import asyncio
import os
from collections import Counter
from pathlib import Path
from typing import Literal
from uuid import UUID

import msgspec
from alembic import command
from alembic.config import Config
from msgspec import Struct
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from scripts.add_receipt import images_of
from scripts.receipt_benchmark import score
from speis.barcodes.routes import Suggested
from speis.cli import run_sync_foods
from speis.foods.catalog import load_catalog
from speis.receipts.collect import Capture, ModelRead, OcrRead, Review, ReviewedLine, ocr_read
from speis.receipts.lines import ParsedReceipt, ReceiptLine
from speis.receipts.photo import photo_text
from speis.receipts.routes import match_receipt
from speis.receipts.stores import OTHER
from tests.database import local_database

CAPTURES = Path.home() / ".local" / "share" / "speis" / "captures"
# Matching as a new household sees it: no saved links.
NEW_HOUSEHOLD = UUID(int=0)

type Kind = Literal[
    "unreadable",  # neither today's OCR nor any model read lines
    "new_store",  # today's OCR reads no receipt, a model read lines
    "rows_missed",  # today's OCR misses rows that the reference model read
    "wrong_first",  # added with a catalog food, matching suggests another one first
    "missed_food",  # added with a catalog food, matching suggests none
    "false_food",  # not food or left without a food, matching suggests a food
    "custom_food",  # added with a food the catalog lacks
    "units",  # the member changed the units read
]


class Finding(Struct, frozen=True):
    """`capture` is `<household>/<capture>`. `store` is today's OCR's, else the reference model's.
    `row` is the printed name."""

    capture: str
    store: str | None
    kind: Kind
    row: str | None
    detail: str


class Triage(Struct, frozen=True):
    findings: list[Finding]
    checked: int
    skipped: int


def reference(capture: Capture) -> ModelRead | None:
    """The model read the member got, else the first model read with lines."""
    reads = [read for read in capture.models if read.receipt and read.receipt.lines]
    answered = [read for read in reads if read.model == capture.answered_by]
    return next(iter(answered or reads), None)


def read_finding(capture: Capture, ocr: OcrRead) -> tuple[Kind, str] | None:
    """What today's OCR gets wrong against the reference model's read."""
    model = reference(capture)
    if ocr.receipt is None and model is None:
        errors = [f"{read.model} {read.error or 'no lines'}" for read in capture.models]
        return "unreadable", ", ".join([f"OCR {ocr.error}", *errors])
    if model is None:
        return None
    assert model.receipt
    rows = model.receipt.lines
    if ocr.receipt is None:
        return "new_store", f"OCR {ocr.error}, {model.model} read {len(rows)} rows"
    expected = [{"name": row.name, "units": row.units} for row in rows]
    names, _ = score(expected, ocr.receipt.lines)
    if names < len(rows):
        return "rows_missed", f"OCR read {names} of the {len(rows)} rows {model.model} read"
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


async def review_findings(
    db: AsyncSession, review: Review, store: str, keys: dict[UUID, str]
) -> list[tuple[str, Kind, str]]:
    lines = [ReceiptLine(line.text, line.name, line.read_units) for line in review.lines]
    receipt = await match_receipt(db, NEW_HOUSEHOLD, ParsedReceipt(lines), store)
    found = []
    for line, item in zip(review.lines, receipt.items, strict=True):
        first = item.match.food_ids[0] if isinstance(item.match, Suggested) else None
        if finding := food_finding(line, first, keys):
            found.append((line.name, *finding))
        if line.outcome == "added" and line.units != line.read_units:
            found.append((line.name, "units", f"read {line.read_units}, kept {line.units}"))
    return found


def store_of(ocr: OcrRead, model: ModelRead | None) -> str | None:
    read = ocr.receipt or (model.receipt if model else None)
    return read.store if read else None


class Pulled(Struct, frozen=True):
    """A capture as pulled, with what today's OCR makes of it."""

    name: str
    capture: Capture
    review: Review | None
    today: OcrRead


def read_captures(folder: Path, *, ocr: bool) -> tuple[list[Pulled], int]:
    """Every capture with a `record.json`, and how many more have a `skip` file."""
    pulled = []
    skipped = 0
    for record in sorted(folder.glob("*/*/record.json")):
        path = record.parent
        if (path / "skip").exists():
            skipped += 1
            continue
        capture = msgspec.json.decode(record.read_bytes(), type=Capture)
        review = None
        if (path / "review.json").exists():
            review = msgspec.json.decode((path / "review.json").read_bytes(), type=Review)
        text = photo_text([p.read_bytes() for p in images_of(path)]) if ocr else capture.ocr.text
        pulled.append(Pulled(path.relative_to(folder).as_posix(), capture, review, ocr_read(text)))
    return pulled, skipped


async def triage(folder: Path, database_url: str, *, ocr: bool = False) -> Triage:
    pulled, skipped = await asyncio.to_thread(read_captures, folder, ocr=ocr)
    keys = {food.id: food.key for food in load_catalog().foods}
    findings: list[Finding] = []
    engine = create_async_engine(database_url)
    try:
        async with AsyncSession(engine) as db:
            for capture in pulled:
                store = store_of(capture.today, reference(capture.capture))
                if read := read_finding(capture.capture, capture.today):
                    kind, detail = read
                    findings.append(Finding(capture.name, store, kind, None, detail))
                if capture.review:
                    found = await review_findings(db, capture.review, store or OTHER, keys)
                    for row, kind, detail in found:
                        findings.append(Finding(capture.name, store, kind, row, detail))
    finally:
        await engine.dispose()
    return Triage(findings, len(pulled), skipped)


def ordered(
    findings: list[Finding],
) -> tuple[list[tuple[tuple[Kind, str | None], int]], list[Finding]]:
    """Groups of (kind, store) by size, largest first, and the findings in that order."""
    sizes = Counter[tuple[Kind, str | None]]((finding.kind, finding.store) for finding in findings)
    groups = sorted(sizes.items(), key=lambda group: (-group[1], group[0][0], group[0][1] or ""))
    rank = {group: index for index, (group, _) in enumerate(groups)}
    return groups, sorted(findings, key=lambda f: (rank[f.kind, f.store], f.capture, f.row or ""))


def main() -> None:
    args = argparse.ArgumentParser(description="Print what today's code gets wrong on captures")
    args.add_argument(
        "folder", type=Path, nargs="?", default=Path(os.environ.get("SPEIS_CAPTURES", CAPTURES))
    )
    args.add_argument("--ocr", action="store_true", help="read the images with OCR again")
    options = args.parse_args()
    with local_database() as url:
        config = Config(Path(__file__).parents[1] / "alembic.ini")
        config.attributes["database_url"] = url
        config.attributes["configure_logging"] = False
        command.upgrade(config, "head")
        asyncio.run(run_sync_foods(url))
        result = asyncio.run(triage(options.folder, url, ocr=options.ocr))
    groups, findings = ordered(result.findings)
    print(f"{result.checked} captures checked, {result.skipped} skipped")
    for (kind, store), size in groups:
        print(f"{size:5}  {kind:<12} {store or '-'}")
    print()
    for finding in findings:
        print(
            "\t".join(
                [
                    finding.kind,
                    finding.store or "-",
                    finding.capture,
                    finding.row or "",
                    finding.detail,
                ]
            )
        )


if __name__ == "__main__":
    main()
