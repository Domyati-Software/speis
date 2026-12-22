"""Add a real receipt to the regression corpus, tests/receipts/corpus/<store>-<name>/.

    uv run python scripts/add_receipt.py <store>-<name> <file>...

A PDF becomes `receipt.txt`: its text, cut after the total, so the payment lines under it stay
out of the repo, and the PDF itself never goes in. Wolt prints the customer's name and the order
ID above the items; the script blanks both. Flink prints the customer's address there; the
script drops every line between the first and the items that the rows do not need. Images are
copied as 1.jpg, 2.jpg … in the order given, as they are: crop or blank a photo below the items
first. Then the script writes `expected.json` from what Speis reads today and prints the rows to
check against the receipt. With no files it reads the folder's inputs again and rewrites
`expected.json`, after a rule changed on purpose.
"""

import json
import re
import sys
import time
from pathlib import Path

import msgspec

from speis.receipts.lines import NotAReceipt, NotGrocery, ParsedReceipt
from speis.receipts.pdf import pdf_texts
from speis.receipts.photo import photo_text
from speis.receipts.stores import PHOTO_PARSERS, UPLOAD_PARSERS, Parsers, parse_receipt

CORPUS = Path(__file__).parents[1] / "tests" / "receipts" / "corpus"
_NAME = re.compile(r"[a-z]+-[a-z0-9-]+")
# REWE's `SUMME EUR 67,86`, Kaufland's and EDEKA's `Summe 37,62`, Wolt's
# `Total in EUR (incl. VAT)  31.25`, Flink's `Rechnungsbetrag 34,38 €`, and generic stores'
# `Zu zahlen` / `Endsumme` / `Gesamt`, but never `Zwischensumme`.
_TOTAL = re.compile(
    r"\s*(?:(?:summe|endsumme|gesamt\w*|total|zu\s+zahlen|rechnungsbetrag)\b"
    r"|eur\s+\d+[.,]\d\d\s*$).*",
    re.IGNORECASE,
)
_SUBTOTAL = re.compile(r"\s*zwischensumme\b.*", re.IGNORECASE)
# Wolt's `Customer Anna Muster` and `Order ID 6ae31edd…`, in German `Kunde` and `Bestellnummer`.
_PRIVATE = re.compile(r"(?P<label>\s*(?:Customer|Order ID|Kunde|Bestellnummer))\s.*")


def main(name: str, paths: list[Path]) -> None:
    folder = CORPUS / name
    if not _NAME.fullmatch(name):
        sys.exit(f"{name}: name it <store>-<name>, such as aldi-sued")
    if paths and folder.exists():
        sys.exit(f"{folder} exists: give no files to read it again")
    if not paths and not folder.is_dir():
        sys.exit(f"{folder} does not exist: give the receipt's files")
    inputs = given(paths) if paths else {p.name: p.read_bytes() for p in inputs_of(folder)}
    started = time.monotonic()
    parsed = read(inputs)
    seconds = time.monotonic() - started
    folder.mkdir(exist_ok=True)
    for file, content in inputs.items():
        (folder / file).write_bytes(content)
    (folder / "expected.json").write_text(expected(parsed))
    for line in parsed.lines:
        print(f"{line.units:>3}  {line.name}  [{line.text}]")
    units = sum(line.units for line in parsed.lines)
    print(f"{len(parsed.lines)} rows, {units} units, missing {parsed.missing}, {seconds:.1f} s")


def given(paths: list[Path]) -> dict[str, bytes]:
    if any(path.suffix.lower() == ".pdf" for path in paths):
        if len(paths) > 1:
            sys.exit("a receipt is one PDF")
        candidates = list(pdf_texts(paths[0].read_bytes()))
        chosen = candidates[0]
        for candidate in candidates:
            try:
                parse_receipt(candidate, UPLOAD_PARSERS)
            except NotGrocery:
                chosen = candidate
                break
            except NotAReceipt:
                continue
            else:
                chosen = candidate
                break
        return {"receipt.txt": cut(chosen).encode()}
    return {f"{n}{path.suffix.lower()}": path.read_bytes() for n, path in enumerate(paths, 1)}


def cut(text: str) -> str:
    """The text up to and with the first total line that preserves the parsed rows, without the
    lines after the first that the rows do not need. Refuses a text without one, or one whose
    rows every candidate cut would change."""
    lines = [_PRIVATE.sub(r"\g<label>", line) for line in text.splitlines()]
    candidates = [
        i
        for i, line in enumerate(lines)
        if _TOTAL.fullmatch(line) and not _SUBTOTAL.fullmatch(line)
    ]
    if not candidates:
        sys.exit("no total line to cut the text at: nothing added")
    full = parse(text, UPLOAD_PARSERS)
    for end in candidates:
        if reads_as(full, lines[: end + 1]):
            # The latest start that keeps the rows. Lines 1 to start - 1 are dropped.
            start = next(
                start
                for start in range(end, 0, -1)
                if reads_as(full, [lines[0], *lines[start : end + 1]])
            )
            return "\n".join([lines[0], *lines[start : end + 1]]) + "\n"
    sys.exit("cut at the total line, the receipt reads differently: nothing added")


def reads_as(full: ParsedReceipt, lines: list[str]) -> bool:
    try:
        return parse_receipt("\n".join(lines) + "\n", UPLOAD_PARSERS) == full
    except NotAReceipt:
        return False


def inputs_of(folder: Path) -> list[Path]:
    """A receipt's text, or its images in upload order."""
    if (folder / "receipt.txt").exists():
        return [folder / "receipt.txt"]
    return images_of(folder)


def images_of(folder: Path) -> list[Path]:
    """A receipt's numbered images in upload order."""
    return sorted((p for p in folder.iterdir() if p.stem.isdigit()), key=lambda p: int(p.stem))


def read(inputs: dict[str, bytes]) -> ParsedReceipt:
    if text := inputs.get("receipt.txt"):
        return parse(text.decode(), UPLOAD_PARSERS)
    return parse(photo_text(list(inputs.values())), PHOTO_PARSERS)


def parse(text: str, parsers: Parsers) -> ParsedReceipt:
    try:
        return parse_receipt(text, parsers)
    except NotAReceipt:
        sys.exit("no store's parser reads it: nothing added")


def expected(parsed: ParsedReceipt) -> str:
    """One row per line, so a diff shows which row changed."""
    rows = ",\n".join(
        "    "
        + json.dumps(
            {"text": line.text, "name": line.name, "units": line.units},
            ensure_ascii=False,
        )
        for line in parsed.lines
    )
    missing = json.dumps(msgspec.to_builtins(parsed.missing))
    return f'{{\n  "rows": [\n{rows}\n  ],\n  "missing": {missing}\n}}\n'


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    main(sys.argv[1], [Path(arg) for arg in sys.argv[2:]])
