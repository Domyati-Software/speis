"""Corpus loading, stratified splitting, and receipt scoring for offline DSPy optimization."""

from __future__ import annotations

import json
import os
import random
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

import msgspec

from scripts.add_receipt import images_of
from scripts.captures import eval_root
from scripts.receipt_benchmark import paired
from speis.receipts.model_read import (
    Answer,
    CompactAnswer,
    parse_answer,
    parse_compact,
)
from speis.receipts.stores import StoreReceipt

ROW_WEIGHT = 0.4
UNIT_WEIGHT = 0.4
PRECISION_WEIGHT = 0.2
DEFAULT_TOKEN_WEIGHT = 0.0
DEFAULT_TARGET_OUTPUT_TOKENS = 800


@dataclass(frozen=True)
class ExpectedRow:
    name: str
    units: int


@dataclass(frozen=True)
class ReceiptCase:
    name: str
    store_prefix: str
    image_paths: tuple[Path, ...]
    expected_rows: tuple[ExpectedRow, ...]


@dataclass(frozen=True)
class ReceiptScore:
    score: float
    accuracy: float
    expected_count: int
    matched_rows: int
    matched_units: int
    extra_rows: int
    missed: tuple[str, ...]
    extra: tuple[str, ...]
    wrong_units: tuple[str, ...]
    feedback: str
    output_tokens: int | None = None


@dataclass(frozen=True)
class EvalSummary:
    mean_score: float
    mean_accuracy: float
    expected_rows: int
    matched_rows: int
    matched_units: int
    extra_rows: int
    cases: int
    output_tokens: int
    tokens: dict[str, dict[str, int]]


def extended_corpus_path() -> Path:
    """Path to the approved private extended corpus (`SPEIS_EXTENDED_CORPUS` or local eval dir)."""
    env = os.environ.get("SPEIS_EXTENDED_CORPUS")
    return Path(env) if env else eval_root() / "approved"


def load_photo_cases(
    corpora: Path | Sequence[Path], only: Sequence[str] | None = None
) -> list[ReceiptCase]:
    """Load photo receipts from one or more corpus folders that have `1.jpg` and `expected.json`."""
    roots = [corpora] if isinstance(corpora, Path) else list(corpora)
    selected = set(only) if only else None
    seen: set[str] = set()
    cases: list[ReceiptCase] = []
    for root in roots:
        resolved = root.resolve()
        if not resolved.is_dir():
            raise SystemExit(f"Corpus folder does not exist: {resolved}")
        for folder in sorted(resolved.iterdir()):
            if not folder.is_dir() or folder.name in seen:
                continue
            if selected is not None and folder.name not in selected:
                continue
            if not (folder / "1.jpg").is_file() or not (folder / "expected.json").is_file():
                continue
            seen.add(folder.name)
            data = json.loads((folder / "expected.json").read_text())
            expected = tuple(ExpectedRow(row["name"], int(row["units"])) for row in data["rows"])
            cases.append(
                ReceiptCase(
                    name=folder.name,
                    store_prefix=folder.name.split("-", 1)[0],
                    image_paths=tuple(images_of(folder)),
                    expected_rows=expected,
                )
            )
    return cases


class StoreCase(Protocol):
    @property
    def name(self) -> str: ...
    @property
    def store_prefix(self) -> str: ...


def stratified_split[C: StoreCase](
    cases: Sequence[C], val_fraction: float = 0.3, seed: int = 0
) -> tuple[list[C], list[C]]:
    """Deterministically split cases into `(train, val)` stratified by `store_prefix`."""
    if not 0.0 <= val_fraction < 1.0:
        raise ValueError("val_fraction must be in [0.0, 1.0)")
    by_store: dict[str, list[C]] = defaultdict(list)
    for case in cases:
        by_store[case.store_prefix].append(case)
    rng = random.Random(seed)
    train: list[C] = []
    val: list[C] = []
    for store in sorted(by_store):
        group = list(by_store[store])
        rng.shuffle(group)
        if val_fraction == 0.0 or len(group) < 2:
            train.extend(group)
            continue
        n_val = max(1, min(len(group) - 1, round(len(group) * val_fraction)))
        val.extend(group[:n_val])
        train.extend(group[n_val:])
    if not val and val_fraction > 0.0 and len(train) >= 2:
        rng.shuffle(train)
        val.append(train.pop())
    train.sort(key=lambda c: c.name)
    val.sort(key=lambda c: c.name)
    return train, val


def _apply_token_penalty(
    accuracy: float,
    output_tokens: int | None,
    token_weight: float,
    target_output_tokens: int,
) -> tuple[float, str | None]:
    if token_weight <= 0.0 or output_tokens is None:
        return accuracy, None
    if output_tokens <= target_output_tokens:
        return (1.0 - token_weight) * accuracy + token_weight, None
    excess = min(1.0, (output_tokens - target_output_tokens) / max(1, target_output_tokens))
    efficiency = 1.0 - excess
    combined = (1.0 - token_weight) * accuracy + token_weight * efficiency
    note = (
        f"Output tokens: {output_tokens} (target <= {target_output_tokens}; "
        "be concise and avoid unnecessary reasoning)"
    )
    return combined, note


def score_receipt(
    expected: Sequence[ExpectedRow],
    predicted: StoreReceipt | None,
    receipt_name: str = "",
    *,
    output_tokens: int | None = None,
    token_weight: float = DEFAULT_TOKEN_WEIGHT,
    target_output_tokens: int = DEFAULT_TARGET_OUTPUT_TOKENS,
) -> ReceiptScore:
    """Score one predicted receipt against expected rows and produce diagnostic feedback."""
    prefix = f"[{receipt_name}] " if receipt_name else ""
    expected_dicts = [{"name": row.name, "units": row.units} for row in expected]
    expected_count = len(expected_dicts)
    if predicted is None:
        if expected_count == 0:
            total, tok_note = _apply_token_penalty(
                1.0, output_tokens, token_weight, target_output_tokens
            )
            fb = f"{prefix}Correctly rejected."
            if tok_note:
                fb = f"{fb} | {tok_note}"
            return ReceiptScore(total, 1.0, 0, 0, 0, 0, (), (), (), fb, output_tokens)
        missed = tuple(f"{row.name} x{row.units}" for row in expected)
        return ReceiptScore(
            0.0,
            0.0,
            expected_count,
            0,
            0,
            0,
            missed,
            (),
            (),
            f"{prefix}Returned is_receipt=False on a real receipt with {expected_count} items.",
            output_tokens,
        )

    pairs, unmatched = paired(expected_dicts, predicted.lines)
    matched_rows = sum(line is not None for _, line in pairs)
    matched_units = sum(line is not None and line.units == row["units"] for row, line in pairs)
    extra_rows = len(unmatched)
    missed = tuple(f"{row['name']} x{row['units']}" for row, line in pairs if line is None)
    extra = tuple(f"{line.name} x{line.units}" for line in unmatched)
    wrong_units = tuple(
        f"{row['name']}: expected x{row['units']}, got x{line.units}"
        for row, line in pairs
        if line is not None and line.units != row["units"]
    )

    if expected_count == 0:
        accuracy = 1.0 if extra_rows == 0 else 0.0
    else:
        row_recall = matched_rows / expected_count
        unit_accuracy = matched_units / expected_count
        total_predicted = matched_rows + extra_rows
        precision = matched_rows / total_predicted if total_predicted else 0.0
        accuracy = (
            ROW_WEIGHT * row_recall + UNIT_WEIGHT * unit_accuracy + PRECISION_WEIGHT * precision
        )

    total_score, tok_note = _apply_token_penalty(
        accuracy, output_tokens, token_weight, target_output_tokens
    )

    notes: list[str] = []
    if missed:
        notes.append("Missed rows: " + "; ".join(missed))
    if wrong_units:
        notes.append("Wrong units: " + "; ".join(wrong_units))
    if extra:
        notes.append("Extra/non-product rows: " + "; ".join(extra))
    if tok_note:
        notes.append(tok_note)
    feedback = f"{prefix}Perfect match." if not notes else f"{prefix}" + " | ".join(notes)
    return ReceiptScore(
        score=total_score,
        accuracy=accuracy,
        expected_count=expected_count,
        matched_rows=matched_rows,
        matched_units=matched_units,
        extra_rows=extra_rows,
        missed=missed,
        extra=extra,
        wrong_units=wrong_units,
        feedback=feedback,
        output_tokens=output_tokens,
    )


def _strip_fences(text: str) -> str:
    lines = text.strip().splitlines()
    if lines and lines[0].strip().startswith("```"):
        lines = lines[1:]
    if lines and lines[-1].strip().startswith("```"):
        lines = lines[:-1]
    return "\n".join(lines).strip()


def answer_from_prediction(predicted: Any) -> Answer | None:
    """Convert a DSPy compact prediction (Pydantic model, dict, or JSON string) into `Answer`."""
    if predicted is None:
        return None
    if isinstance(predicted, Answer):
        return predicted
    if isinstance(predicted, str):
        try:
            return parse_answer(_strip_fences(predicted))
        except (msgspec.DecodeError, ValueError):
            return None
    data = predicted.model_dump() if hasattr(predicted, "model_dump") else predicted
    if not isinstance(data, dict):
        return None
    try:
        return parse_compact(msgspec.convert(data, CompactAnswer))
    except (msgspec.ValidationError, TypeError, ValueError):
        return None
