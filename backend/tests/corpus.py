"""The public corpus in tests/receipts and the private extended set beside it. Reading the
extended set can stop the run, so only `with_extended` does, and only the corpus suites call it."""

import os
from functools import cache
from pathlib import Path
from typing import Any

import pytest

from scripts.captures import Refused
from scripts.extended_receipt import check_receipt

CORPUS = Path(__file__).parent / "receipts" / "corpus"
LABELS = CORPUS.parent / "labels.tsv"


def extended(folder: str | None) -> list[Path]:
    """The private extended set, approved receipts laid out like the corpus, as `mise run
    captures:pull-eval` copies it from the training bucket. CI never sets it. Every folder must
    pass `check_receipt`, and there must be one. A label may name a food this checkout's catalog
    lacks, so a run on main before a fix that adds it still counts: that matching case fails."""
    if not folder:
        return []
    if not Path(folder).is_dir():
        pytest.exit(f"SPEIS_EXTENDED_CORPUS={folder} is no folder: run mise run captures:pull-eval")
    receipts = sorted(path.resolve() for path in Path(folder).iterdir() if path.is_dir())
    if not receipts:
        pytest.exit(f"SPEIS_EXTENDED_CORPUS={folder} holds no receipt")
    for receipt in receipts:
        try:
            check_receipt(receipt, catalog=False)
        except Refused as refused:
            pytest.exit(f"SPEIS_EXTENDED_CORPUS holds a receipt that is not approved: {refused}")
    return receipts


@cache
def _extended_set() -> list[Path]:
    return extended(os.environ.get("SPEIS_EXTENDED_CORPUS"))


def with_extended(receipts: list[Path]) -> list[Any]:
    """`receipts` and then the extended set, marked `extended`, so `-m extended` runs it alone."""
    marked = [pytest.param(receipt, marks=pytest.mark.extended) for receipt in _extended_set()]
    return [*receipts, *marked]


def receipt_id(receipt: Path) -> str:
    return receipt.name if receipt.parent == CORPUS else f"extended-{receipt.name}"
