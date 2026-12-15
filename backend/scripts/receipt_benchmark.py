"""Inputs and row scoring shared by both receipt benchmarks."""

import argparse
import asyncio
import re
from difflib import SequenceMatcher
from pathlib import Path
from time import perf_counter

from msgspec import Struct

from loadtest.payloads import text_to_pdf
from scripts.add_receipt import CORPUS, images_of
from speis.receipts.lines import ReceiptLine, receipt_text
from speis.receipts.model_read import IMAGES, PROMPT
from speis.receipts.photo import Photo, photo_text

SIMILAR = 0.75
PDF = "This is a supermarket receipt as a PDF, such as a store's eBon."
OCR_TEXT = """This is the OCR text of a supermarket receipt, read from a photo or from screenshots
of a store app in order. OCR may misread letters, split a line, or put a price on the wrong line.
"""


class Pdf(Struct, frozen=True):
    content: bytes


type Sent = list[Path] | str | Pdf


def add_inputs(args: argparse.ArgumentParser) -> None:
    args.add_argument("--only", nargs="*", help="corpus folder names")
    args.add_argument("--save", type=Path, help="folder to write each answer to")
    args.add_argument("--corpus", type=Path, default=CORPUS, help="folder of receipt folders")
    mode = args.add_mutually_exclusive_group()
    mode.add_argument("--pdf", action="store_true", help="the PDF receipts, sent as PDFs")
    mode.add_argument("--from-ocr", action="store_true", help="send our OCR's text")


def receipts(options: argparse.Namespace) -> list[Path]:
    marker = "receipt.txt" if options.pdf else "1.jpg"
    return sorted(
        path
        for path in options.corpus.resolve().iterdir()
        if (path / marker).is_file() and (not options.only or path.name in options.only)
    )


async def prepare(receipt: Path, options: argparse.Namespace) -> tuple[Sent, int]:
    """Return one input and its image count, including images read locally for OCR."""
    if options.pdf:
        lines = (receipt / "receipt.txt").read_text().splitlines()
        return Pdf(text_to_pdf(lines)), 0
    paths = images_of(receipt)
    if options.from_ocr:
        start = perf_counter()
        text = await asyncio.to_thread(photo_text, [path.read_bytes() for path in paths])
        print(f"  OCR {perf_counter() - start:.1f} s, {len(text)} characters", flush=True)
        return text, len(paths)
    return paths, len(paths)


def photos(paths: list[Path]) -> list[Photo]:
    return [Photo.checked(path.read_bytes()) for path in paths]


def prompt_for(sent: Sent) -> str:
    if isinstance(sent, str):
        return f"{OCR_TEXT}\n{sent}\n\n{PROMPT}"
    return f"{PDF}\n{PROMPT}" if isinstance(sent, Pdf) else f"{IMAGES}\n{PROMPT}"


def comparable(name: str) -> str:
    """A name without a leading article number, as Aldi prints and the parsers drop."""
    return re.sub(r"^\d{4,}\s+", "", receipt_text(name))


def paired(
    expected: list[dict], got: list[ReceiptLine]
) -> tuple[list[tuple[dict, ReceiptLine | None]], list[ReceiptLine]]:
    """Each expected row with the most similar line, using each line at most once, and the lines
    no row took."""
    left = list(got)
    pairs: list[tuple[dict, ReceiptLine | None]] = []
    for row in expected:
        want = comparable(row["name"])
        ratio, best = max(
            ((SequenceMatcher(None, want, comparable(line.name)).ratio(), line) for line in left),
            key=lambda pair: pair[0],
            default=(0.0, None),
        )
        if best is not None and ratio >= SIMILAR:
            left.remove(best)
            pairs.append((row, best))
        else:
            pairs.append((row, None))
    return pairs, left


def score(expected: list[dict], got: list[ReceiptLine]) -> tuple[int, int]:
    """Count similar names and correct quantities, using each model row at most once."""
    found = [(row, line) for row, line in paired(expected, got)[0] if line is not None]
    return len(found), sum(line.units == row["units"] for row, line in found)
