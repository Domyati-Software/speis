"""From backend run 'uv run python -m scripts.rules_vs_model <folder>...'.

Finds the receipts whose store rules Speis is missing. For every receipt in the folders, it reads
the photo with the rules, as the app does, and with Claude Haiku through the local `claude` CLI,
then reports where they disagree, grouped by store. A receipt is one image file, or a subfolder
whose numbered images are the screenshots of one receipt. The folders may be outside the
repository, and nothing is written into it: OCR text and model answers are kept in
`<folder>/.rules-vs-model/`, so after a rule changes a second run only reads the rules again.

Each receipt gets one verdict:
- agree: the rules give the model's rows with the same units, or both say it is no receipt.
- model refused: the rules list products, but the model says it is no receipt.
- rules refused: no store's rules read it, but the model lists products.
- rules empty: a store's rules took it and found no products, but the model lists some.
- differ: both list products, not the same ones.
- store missed: only the generic rules read it, but the model names a store with rules of its own.
- no store rules: only the generic rules read it, and the model names a store Speis has no rules
  for yet, such as dm: a candidate for rules of its own.
- model empty: the rules list products and the model none.
"""

import argparse
import asyncio
import hashlib
import json
from collections import Counter, defaultdict
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path

import msgspec

from scripts.cli_receipts import ask_claude
from scripts.receipt_benchmark import paired
from speis.receipts.lines import NotAReceipt
from speis.receipts.model_read import Answer, answered_or_none
from speis.receipts.photo import photo_text
from speis.receipts.stores import OTHER, PHOTO_PARSERS, StoreReceipt, parse_receipt

IMAGE_SUFFIXES = {".jpg", ".jpeg", ".png", ".webp"}
CACHE = ".rules-vs-model"
# One OCR at a time: it uses every core already, and its engine is shared.
OCR_AT_ONCE = asyncio.Lock()


class Verdict(StrEnum):
    AGREE = "agree"
    RULES_REFUSED = "rules refused"
    RULES_EMPTY = "rules empty"
    DIFFER = "differ"
    STORE_MISSED = "store missed"
    NO_STORE_RULES = "no store rules"
    MODEL_EMPTY = "model empty"
    MODEL_REFUSED = "model refused"


@dataclass(frozen=True)
class Compared:
    verdict: Verdict
    store: str
    rules_store: str | None
    rules: int
    model: int
    # Model rows that no rule line matched, with the units the model read, and rule lines
    # that matched no model row.
    model_only: list[str]
    rules_only: list[str]
    wrong_units: list[str]


def compare(rules: StoreReceipt | None, model: StoreReceipt | None) -> Compared:
    """The verdict on one receipt, from what the rules read and what the model read, each None
    when it says it is no receipt."""
    got = rules.lines if rules else []
    rows = [{"name": line.name, "units": line.units} for line in model.lines] if model else []
    pairs, unmatched = paired(rows, got)
    model_only = [f"{row['name']} x{row['units']}" for row, line in pairs if line is None]
    wrong_units = [
        f"{row['name']}: rules x{line.units}, model x{row['units']}"
        for row, line in pairs
        if line is not None and line.units != row["units"]
    ]
    rules_only = [f"{line.name} x{line.units}" for line in unmatched]
    if model is None:
        verdict = Verdict.MODEL_REFUSED if got else Verdict.AGREE
    elif rules is None:
        verdict = Verdict.RULES_REFUSED if rows else Verdict.AGREE
    elif not got:
        verdict = Verdict.RULES_EMPTY if rows else Verdict.AGREE
    elif not rows:
        verdict = Verdict.MODEL_EMPTY
    elif model_only or rules_only or wrong_units:
        verdict = Verdict.DIFFER
    elif rules.store == OTHER and model.store in PHOTO_PARSERS and model.store != OTHER:
        verdict = Verdict.STORE_MISSED
    elif rules.store == OTHER and model.store != OTHER:
        verdict = Verdict.NO_STORE_RULES
    else:
        verdict = Verdict.AGREE
    # The store the model names, else the one the rules found, else `other`.
    store = model.store if model and model.store != OTHER else rules.store if rules else OTHER
    return Compared(
        verdict,
        store,
        rules.store if rules else None,
        len(got),
        len(rows),
        model_only,
        rules_only,
        wrong_units,
    )


def receipts(folders: list[Path]) -> list[tuple[Path, list[Path]]]:
    """Each receipt in the folders with its images in upload order."""
    found = []
    for folder in folders:
        for entry in sorted(folder.iterdir()):
            if entry.name.startswith("."):
                continue
            if entry.is_file() and entry.suffix.lower() in IMAGE_SUFFIXES:
                found.append((entry, [entry]))
            elif entry.is_dir():
                images = sorted(
                    (p for p in entry.iterdir() if p.suffix.lower() in IMAGE_SUFFIXES),
                    key=lambda p: (len(p.stem), p.stem),
                )
                if images:
                    found.append((entry, images))
    return found


def digest(images: list[Path]) -> str:
    sha = hashlib.sha256()
    for image in images:
        sha.update(image.read_bytes())
    return sha.hexdigest()[:24]


def rules_read(text: str) -> StoreReceipt | None:
    try:
        return parse_receipt(text, PHOTO_PARSERS)
    except NotAReceipt:
        return None


async def ocr_text(images: list[Path], cache: Path) -> str:
    stored = cache / "ocr.txt"
    if stored.exists():
        return stored.read_text()
    async with OCR_AT_ONCE:
        text = await asyncio.to_thread(photo_text, [image.read_bytes() for image in images])
    stored.write_text(text)
    return text


async def model_answer(options: argparse.Namespace, images: list[Path], cache: Path) -> Answer:
    stored = cache / f"{options.model}.json"
    if stored.exists():
        return msgspec.json.decode(stored.read_bytes(), type=Answer)
    run = await ask_claude(options, images)
    stored.write_bytes(msgspec.json.encode(run.answer))
    return run.answer


async def compared(
    options: argparse.Namespace, receipt: Path, images: list[Path], limit: asyncio.Semaphore
) -> tuple[Path, Compared | Exception]:
    cache = receipt.parent / CACHE / digest(images)
    cache.mkdir(parents=True, exist_ok=True)
    async with limit:
        try:
            text, answer = await asyncio.gather(
                ocr_text(images, cache), model_answer(options, images, cache)
            )
        except Exception as error:
            return receipt, error
    return receipt, compare(rules_read(text), answered_or_none(answer))


def report(results: list[tuple[Path, Compared | Exception]], details: bool) -> None:
    by_store: dict[str, Counter[Verdict]] = defaultdict(Counter)
    for receipt, outcome in results:
        if isinstance(outcome, Exception):
            print(f"{receipt.name:28} failed: {str(outcome)[:200]}")
            continue
        by_store[outcome.store][outcome.verdict] += 1
        rules = outcome.rules_store or "-"
        print(
            f"{receipt.name:28} {outcome.verdict:14} store {outcome.store:8} rules {rules:8}"
            f" rows {outcome.rules:3} / model {outcome.model:3}"
        )
        if details and outcome.verdict != Verdict.AGREE:
            for label, rows in (
                ("model only", outcome.model_only),
                ("rules only", outcome.rules_only),
                ("units", outcome.wrong_units),
            ):
                if rows:
                    print(f"    {label}: {'; '.join(rows)}")
    print(f"\n{'store':10}{'receipts':>9}" + "".join(f"{v:>15}" for v in Verdict))
    for store, counts in sorted(by_store.items(), key=lambda item: -item[1].total()):
        print(f"{store:10}{counts.total():9}" + "".join(f"{counts[v]:15}" for v in Verdict))


async def main() -> None:
    args = argparse.ArgumentParser(description="Where the store rules and a model disagree.")
    args.add_argument("folders", nargs="+", type=Path)
    args.add_argument("--model", default="haiku", help="model for the claude CLI")
    args.add_argument("--effort", help="reasoning effort for the claude CLI")
    args.add_argument("--parallel", type=int, default=4)
    args.add_argument("--details", action="store_true", help="the rows behind each disagreement")
    args.add_argument("--json", type=Path, help="write every verdict to this file")
    options = args.parse_args()
    found = receipts([folder.resolve() for folder in options.folders])
    if not found:
        args.error("no images in the folders")
    limit = asyncio.Semaphore(options.parallel)
    results = await asyncio.gather(*(compared(options, r, i, limit) for r, i in found))
    report(results, options.details)
    if options.json:
        options.json.write_text(
            json.dumps(
                {
                    str(receipt): (
                        {"error": str(outcome)}
                        if isinstance(outcome, Exception)
                        else msgspec.to_builtins(outcome)
                    )
                    for receipt, outcome in results
                },
                ensure_ascii=False,
                indent=1,
            )
        )


if __name__ == "__main__":
    asyncio.run(main())
