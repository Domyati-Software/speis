"""The public corpus in tests/receipts and the private extended set beside it. Reading the
extended set can stop the run, so only `with_extended` does, and only the corpus suites call it."""

import json
import os
from collections.abc import Mapping, Sequence
from functools import cache
from pathlib import Path
from typing import Any, Literal

import pytest

from scripts.captures import Refused
from scripts.extended_receipt import (
    MANIFEST,
    TEXT,
    check_receipt,
    layout,
    manifest_of,
    receipt_files,
    text_receipt_files,
)

CORPUS = Path(__file__).parent / "receipts" / "corpus"
LABELS = CORPUS.parent / "labels.tsv"
SALAMI = {"text": "SALAMI", "name": "SALAMI", "units": 1}


def corpus_labels() -> dict[str, str]:
    """The public `labels.tsv`: each row name of the corpus with its label."""
    return dict(line.split("\t") for line in LABELS.read_text().splitlines())


def receipt(
    folder: Path,
    rows: Sequence[Mapping[str, Any]] = (SALAMI,),
    labels: Mapping[str, str] | None = None,
    pages: Sequence[bytes] = (b"jpeg",),
    *,
    text: str | bytes | None = None,
    missing: object = None,
    manifest: bool = False,
) -> Path:
    """`folder` laid out as a receipt of the extended set: `text` as `receipt.txt` or `pages` as
    its images, `rows` and `missing` in `expected.json`, and `labels` by row name, each row
    `salami` without. With `manifest` it is approved."""
    folder.mkdir(parents=True)
    labels = labels if labels is not None else {row["name"]: "salami" for row in rows}
    expected = json.dumps({"rows": list(rows), "missing": missing}).encode()
    tsv = "".join(f"{name}\t{label}\n" for name, label in labels.items()).encode()
    if text is not None:
        raw = text.encode() if isinstance(text, str) else text
        files = text_receipt_files(raw, expected, tsv)
    else:
        files = receipt_files(pages, expected, tsv)
    for file, content in files.items():
        (folder / file).write_bytes(content)
    if manifest:
        (folder / MANIFEST).write_bytes(manifest_of(layout(folder, approved=False)))
    return folder


def corpus_receipt(
    folder: Path,
    slug: str,
    pages: Sequence[bytes] | None = None,
    relabelled: Mapping[str, str] | None = None,
    *,
    manifest: bool = False,
) -> Path:
    """`folder` as a receipt with the rows and images of the corpus's `slug`, each row with its
    public label but those `relabelled`."""
    data = json.loads((CORPUS / slug / "expected.json").read_text())
    public = corpus_labels()
    labels = {row["name"]: public[row["name"]] for row in data["rows"]} | dict(relabelled or {})
    if pages is None:
        images = sorted((CORPUS / slug).glob("*.jpg"), key=lambda path: int(path.stem))
        pages = [path.read_bytes() for path in images]
    return receipt(folder, data["rows"], labels, pages, missing=data["missing"], manifest=manifest)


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


def with_extended(
    receipts: list[Path], *, kind: Literal["all", "text", "image"] = "all"
) -> list[Any]:
    """`receipts` and then the extended set (or its text/image subset), marked `extended`, so
    `-m extended` runs it alone."""
    subset = [
        item
        for item in _extended_set()
        if kind == "all"
        or (kind == "text" and (item / TEXT).exists())
        or (kind == "image" and not (item / TEXT).exists())
    ]
    marked = [pytest.param(item, marks=pytest.mark.extended) for item in subset]
    return [*receipts, *marked]


def receipt_id(receipt: Path) -> str:
    return receipt.name if receipt.parent == CORPUS else f"extended-{receipt.name}"
