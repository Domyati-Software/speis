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

from speis.receipts.generic import parse_generic
from speis.receipts.lines import NotAReceipt, merged
from speis.receipts.photo import photo_text

TESTS = Path(__file__).parents[1] / "tests" / "receipts"
CORPUS = TESTS / "corpus"
GENERIC = TESTS / "generic"


def outcome(text: str, expected: list[dict[str, object]] | None) -> str:
    """`same`, `diff` and the rows that differ, `read` for a text with no rows to expect, or
    `rejected`."""
    try:
        lines = merged(parse_generic(text).lines)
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


def text_of(receipt: Path, photos: bool) -> str | None:
    if (receipt / "receipt.txt").exists():
        return (receipt / "receipt.txt").read_text()
    if not photos:
        return None
    paths = sorted((p for p in receipt.iterdir() if p.stem.isdigit()), key=lambda p: int(p.stem))
    return photo_text([path.read_bytes() for path in paths])


def main(photos: bool) -> None:
    for folder in (CORPUS, GENERIC / "receipts"):
        for receipt in sorted(path for path in folder.iterdir() if path.is_dir()):
            text = text_of(receipt, photos)
            if text is None:
                continue
            rows = json.loads((receipt / "expected.json").read_text())["rows"]
            print(f"{folder.name}/{receipt.name}: {outcome(text, rows)}")
    for other in sorted((GENERIC / "not").glob("*.txt")):
        print(f"not/{other.name}: {outcome(other.read_text(), None)}")


if __name__ == "__main__":
    main("--photos" in sys.argv[1:])
