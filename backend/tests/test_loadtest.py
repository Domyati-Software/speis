"""Unit tests for the Locust load test suite (no live server required)."""

import subprocess
import sys
from pathlib import Path

from loadtest.payloads import get_payloads, text_to_pdf
from speis.receipts.pdf import pdf_text

BACKEND_DIR = Path(__file__).resolve().parents[1]


def test_text_to_pdf_roundtrips_through_pdf_text() -> None:
    lines = ["REWE Markt GmbH", "EUR", "MILCH 3,5% 1,19 B", "SUMME EUR 1,19"]
    content = text_to_pdf(lines)
    extracted = pdf_text(content)
    assert "REWE Markt GmbH" in extracted
    assert "MILCH 3,5%" in extracted


def test_payloads_load_fixtures() -> None:
    payloads = get_payloads()
    assert len(payloads.retail_barcodes) > 0
    assert len(payloads.pdfs) > 0
    assert len(payloads.photos) > 0


def test_locustfile_exposes_all_user_classes() -> None:
    result = subprocess.run(
        [sys.executable, "-m", "locust", "-f", "loadtest/locustfile.py", "--list"],
        cwd=BACKEND_DIR,
        capture_output=True,
        text=True,
        check=True,
    )
    output = result.stdout + result.stderr
    for user_class in ("InventoryUser", "BarcodeUser", "PdfReceiptUser", "OcrReceiptUser"):
        assert user_class in output
    assert "SpeisUser" not in output
