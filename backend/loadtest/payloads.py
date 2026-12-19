"""Realistic payloads for the Speis Locust load test: barcodes, PDF receipts, and OCR photos."""

from __future__ import annotations

import csv
import gzip
import random
import zlib
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from speis.barcodes.rules import is_valid_barcode

BACKEND_DIR = Path(__file__).resolve().parents[1]
RETAIL_BARCODES_PATH = BACKEND_DIR / "migrations" / "data" / "retail_barcodes_v1.csv.gz"
CORPUS_DIR = BACKEND_DIR / "tests" / "receipts" / "corpus"

SEARCH_TERMS: tuple[str, ...] = (
    "milch",
    "butter",
    "käse",
    "brot",
    "eier",
    "joghurt",
    "apfel",
    "tomaten",
    "nudeln",
    "reis",
    "hähnchen",
    "sahne",
    "kartoffel",
    "banane",
    "kaffee",
    "wasser",
    "milk",
    "cheese",
    "bread",
    "pasta",
)


@dataclass(frozen=True)
class PdfFixture:
    name: str
    content: bytes


@dataclass(frozen=True)
class PhotoFixture:
    name: str
    images: list[tuple[str, bytes]]


@dataclass(frozen=True)
class LoadTestPayloads:
    retail_barcodes: list[str]
    pdfs: list[PdfFixture]
    photos: list[PhotoFixture]


def _pdf_escape(line: str) -> str:
    encoded = line.encode("latin-1", errors="replace").decode("latin-1")
    return encoded.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def text_to_pdf(lines: list[str], *, compress: bool = True) -> bytes:
    """Build a minimal single-page PDF containing `lines`, readable by `pypdf`. The page is at
    least A4 high and as long as the receipt, so every line is on it, as on a store's eBon."""
    height = max(842, 42 + 11 * len(lines))
    commands = " ".join(f"({_pdf_escape(line)}) '" for line in lines)
    stream = f"BT /F1 9 Tf 11 TL 20 {height - 42} Td {commands} ET".encode("latin-1")
    if compress:
        stream = zlib.compress(stream)
    filter_part = " /Filter /FlateDecode" if compress else ""
    contents = f"<< /Length {len(stream)}{filter_part} >>".encode("ascii")
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 360 {height}] /Contents 4 0 R".encode()
        + b" /Resources << /Font << /F1 5 0 R >> >> >>",
        contents + b"\nstream\n" + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>",
    ]
    pdf = b"%PDF-1.4\n"
    offsets: list[int] = []
    for number, body in enumerate(objects, 1):
        offsets.append(len(pdf))
        pdf += f"{number} 0 obj\n".encode("ascii") + body + b"\nendobj\n"
    xref = len(pdf)
    pdf += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode("ascii")
    pdf += "".join(f"{offset:010d} 00000 n \n" for offset in offsets).encode("ascii")
    trailer = f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    return pdf + trailer.encode("ascii")


def load_retail_barcodes(limit: int = 500, seed: int = 42) -> list[str]:
    """Load valid retail barcodes that have categories so resolution stays local (no OFF calls)."""
    if not RETAIL_BARCODES_PATH.exists():
        return []
    candidates: list[str] = []
    with gzip.open(RETAIL_BARCODES_PATH, "rt", encoding="utf-8") as handle:
        for row in csv.reader(handle):
            if len(row) < 7:
                continue
            code, categories = row[0].strip(), row[6].strip()
            if categories and categories != "[]" and is_valid_barcode(code):
                candidates.append(code)
    rng = random.Random(seed)
    if len(candidates) > limit:
        return rng.sample(candidates, limit)
    return candidates


def load_pdf_fixtures() -> list[PdfFixture]:
    """Generate realistic multi-store PDFs from the receipt corpus text fixtures."""
    fixtures: list[PdfFixture] = []
    if CORPUS_DIR.exists():
        for txt_path in sorted(CORPUS_DIR.glob("*/receipt.txt")):
            lines = txt_path.read_text(encoding="utf-8").splitlines()
            if lines:
                fixtures.append(PdfFixture(name=txt_path.parent.name, content=text_to_pdf(lines)))
    if not fixtures:
        fallback = [
            "REWE Markt GmbH",
            "EUR",
            "BIO VOLLMILCH 3,5%                1,39 B",
            "DEUTSCHE MARKENBUTTER             2,29 B",
            "EIER BODENHALTUNG 10ER            2,99 B",
            "SPAGHETTI NO.12                   1,79 B",
            "----------------------------------------",
            "SUMME                   EUR       8,46",
        ]
        fixtures.append(PdfFixture(name="fallback-rewe", content=text_to_pdf(fallback)))
    return fixtures


def load_photo_fixtures(*, max_images_per_receipt: int = 2) -> list[PhotoFixture]:
    """Load real receipt photo fixtures from the corpus for OCR load testing."""
    fixtures: list[PhotoFixture] = []
    if not CORPUS_DIR.exists():
        return fixtures
    for case_dir in sorted(CORPUS_DIR.iterdir()):
        if not case_dir.is_dir():
            continue
        jpgs = sorted(case_dir.glob("*.jpg"))
        if not jpgs or len(jpgs) > max_images_per_receipt:
            continue
        images = [(jpg.name, jpg.read_bytes()) for jpg in jpgs]
        fixtures.append(PhotoFixture(name=case_dir.name, images=images))
    return fixtures


@lru_cache(maxsize=1)
def get_payloads() -> LoadTestPayloads:
    """Load and cache all fixtures once per Locust worker process."""
    return LoadTestPayloads(
        retail_barcodes=load_retail_barcodes(),
        pdfs=load_pdf_fixtures(),
        photos=load_photo_fixtures(),
    )
