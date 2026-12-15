"""From backend run `uv run python -m scripts.triage_captures [folder] [--ocr]`.

Replays today's code on the receipt captures that `mise run captures:pull` copied from the
bucket, and prints only what it still gets wrong: a count per kind and store, largest first,
then one tab-separated line per finding in the same order. A problem that a change fixed drops
out on the next run. The store is the chain the text names, so a chain without a parser gets one
(`new_chain`) and a local shop improves the generic parser (`generic_miss`).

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
import os
import re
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
from scripts.receipt_benchmark import score
from speis.barcodes.routes import Suggested
from speis.cli import run_sync_foods
from speis.foods.catalog import load_catalog
from speis.receipts.collect import Capture, ModelRead, OcrRead, Review, ReviewedLine, ocr_read
from speis.receipts.lines import ParsedReceipt, ReceiptLine
from speis.receipts.photo import photo_text
from speis.receipts.routes import match_receipt
from speis.receipts.stores import OTHER, PHOTO_PARSERS
from tests.database import local_database

CAPTURES = Path.home() / ".local" / "share" / "speis" / "captures"
# Matching as a new household sees it: no saved links.
NEW_HOUSEHOLD = UUID(int=0)

# The header of each major German and Austrian grocery or drugstore chain, as OCR reads it. A
# chain that no photo parser reads gets a parser of its own (add-store), a local shop only
# improves the generic parser. The models cannot say which: they name only the stores Speis reads.
CHAINS: dict[str, re.Pattern[str]] = {
    slug: re.compile(pattern, re.I)
    for slug, pattern in {
        "aldi": r"\baldi",
        "hofer": r"\bhofer\b",
        "lidl": r"\bl[i1l]dl\b",
        "nahkauf": r"\bnah\s*kauf",
        "edeka": r"\bedeka|\bmarktkauf|\bnah\s*(?:&|und)\s*gut\b|\be\s*center\b",
        "rewe": r"\brewe\b",
        "penny": r"\bpenny",
        # Netto Marken-Discount and the Danish Netto are different chains, and a till prints
        # `Netto` alone in its tax table.
        "netto": r"marken\s*-?\s*discount",
        "nettodk": r"\bnetto\b.*\baps\b|\bstavenhagen\b",
        "kaufland": r"\bkaufland",
        "norma": r"\bnorma\b",
        "globus": r"\bglobus\b",
        "tegut": r"\btegut",
        "alnatura": r"\balnatura",
        "denns": r"\bdenn'?s\b",
        "biocompany": r"\bbio\s*company",
        "famila": r"\bfamila",
        "combi": r"\bcombi\b",
        "hit": r"\bhit\s+(?:markt|handel|ullrich)",
        "real": r"\breal\s*,\s*-|\breal\s+(?:gmbh|markt)",
        "dm": r"\bdm\s*-?\s*drogerie|drogerie\s*markt",
        "rossmann": r"\bro(?:ss|ß)mann",
        # Müller is also a dairy brand on every other receipt.
        "mueller": r"\bm(?:ü|ue|u)ller\s+(?:drogerie|handels)|drogerie\s+m(?:ü|ue|u)ller",
        "budni": r"\bbudni",
        "metro": r"\bmetro\b",
        "spar": r"\b(?:euro|inter)?spar\b",
        "billa": r"\bbilla\b",
        "mpreis": r"\bm\s*-?\s*preis\b",
        "flink": r"\bflink\b",
        "wolt": r"\bwolt\b",
    }.items()
}

type Kind = Literal[
    "duplicate",  # a receipt the household scanned again: the detail names the capture kept
    "unreadable",  # neither today's OCR nor any model read lines
    "new_chain",  # a chain no photo parser reads
    "generic_miss",  # no chain: the generic parser rejects it or misses rows the model read
    "rows_missed",  # a store with a parser: it rejects the receipt or misses rows the model read
    "wrong_first",  # added with a catalog food, matching suggests another one first
    "missed_food",  # added with a catalog food, matching suggests none
    "false_food",  # not food or left without a food, matching suggests a food
    "custom_food",  # added with a food the catalog lacks
    "units",  # the member changed the units read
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


def reference(capture: Capture) -> ModelRead | None:
    """The model read the member got, else the first model read with lines."""
    reads = [read for read in capture.models if read.receipt and read.receipt.lines]
    answered = [read for read in reads if read.model == capture.answered_by]
    return next(iter(answered or reads), None)


def read_key(capture: Capture, today: OcrRead) -> Hashable | None:
    """The store and the multiset of rows (name, units, unit price) of today's read, else the
    reference model's. None below 2 rows, so one-line receipts never count as the same."""
    model = reference(capture)
    receipt = today.receipt or (model.receipt if model else None)
    if receipt is None or len(receipt.lines) < 2:
        return None
    rows = Counter((row.name, row.units, row.unit_price_cents) for row in receipt.lines)
    return store_of(today, model), frozenset(rows.items())


def chain_of(text: str) -> str | None:
    """The chain named first in the text, so the header wins over a brand among the items."""
    for line in text.splitlines():
        for slug, header in CHAINS.items():
            if header.search(line):
                return slug
    return None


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
    """What today's parsers get wrong against the reference model's read."""
    model = reference(capture)
    if today.receipt is None and model is None:
        errors = [f"{read.model} {read.error or 'no lines'}" for read in capture.models]
        return "unreadable", ", ".join([f"OCR {today.error}", *errors])
    if model is None:
        return None
    assert model.receipt
    rows = model.receipt.lines
    if store not in PHOTO_PARSERS:
        return "new_chain", f"{model.model} read {len(rows)} rows"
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
                    found = await review_findings(db, capture.review, matched, keys)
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
    print(f"{result.checked} captures checked")
    for (kind, store), size in groups:
        print(f"{size:5}  {kind:<12} {store}")
    print()
    for finding in findings:
        print(
            "\t".join(
                [
                    finding.kind,
                    finding.store,
                    finding.capture,
                    finding.row or "",
                    finding.detail,
                ]
            )
        )


if __name__ == "__main__":
    main()
