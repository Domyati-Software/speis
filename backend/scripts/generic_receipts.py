"""How the rules for a store without rules of its own read every receipt Speis has, alone.

    uv run python scripts/generic_receipts.py [--photos]

For each receipt of tests/receipts/corpus and tests/receipts/generic/receipts it prints `same`
when those rules give exactly the rows of its expected.json, `diff` with the rows that differ,
or `rejected`. Each text of tests/receipts/generic/not must print `rejected`. With `--photos`
it reads the corpus photos too, with the real OCR, about 2 s per image.
"""

import json
import sys
from pathlib import Path

from speis.receipts.lines import NotAReceipt
from speis.receipts.photo import Word, photo_read
from speis.receipts.relevance import Channel
from speis.receipts.stores import read_other

TESTS = Path(__file__).parents[1] / "tests" / "receipts"
CORPUS = TESTS / "corpus"
GENERIC = TESTS / "generic"


def outcome(
    text: str,
    expected: list[dict[str, object]] | None,
    *,
    channel: Channel = "pdf",
    rows_boxes: list[list[Word]] | None = None,
) -> str:
    """`same`, `diff` and the rows that differ, `read` for a text with no rows to expect, or
    `rejected`."""
    try:
        lines = read_other(text, channel, rows=rows_boxes, proven_only=channel == "pdf").lines
    except NotAReceipt:
        return "rejected"
    rows = [{"text": line.text, "name": line.name, "units": line.units} for line in lines]
    if expected is None:
        return f"read {[row['name'] for row in rows]}"
    if rows == expected:
        return "same"
    extra = [row for row in rows if row not in expected]
    lost = [row for row in expected if row not in rows]
    return f"diff\n      read only: {extra}\n      expected only: {lost}"


def text_of(receipt: Path, photos: bool) -> tuple[str, Channel, list[list[Word]] | None] | None:
    if (receipt / "receipt.txt").exists():
        return (receipt / "receipt.txt").read_text(), "pdf", None
    if not photos:
        return None
    paths = sorted((p for p in receipt.iterdir() if p.stem.isdigit()), key=lambda p: int(p.stem))
    scanned = photo_read([path.read_bytes() for path in paths])
    return scanned.text, "photo", scanned.rows


def main(photos: bool) -> None:
    for folder in (CORPUS, GENERIC / "receipts"):
        for receipt in sorted(path for path in folder.iterdir() if path.is_dir()):
            loaded = text_of(receipt, photos)
            if loaded is None:
                continue
            text, channel, rows_boxes = loaded
            rows = json.loads((receipt / "expected.json").read_text())["rows"]
            print(
                f"{folder.name}/{receipt.name}: "
                f"{outcome(text, rows, channel=channel, rows_boxes=rows_boxes)}"
            )
    for other in sorted((GENERIC / "not").glob("*.txt")):
        print(f"not/{other.name}: {outcome(other.read_text(), None)}")


if __name__ == "__main__":
    main("--photos" in sys.argv[1:])
