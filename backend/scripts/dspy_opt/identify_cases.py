"""Labelled receipt lines for `speis.receipts.identify`: the split, the foods hidden from the
catalog, and the score of an answer. Pure but for `load_receipts`: no network and no dspy."""

from __future__ import annotations

import json
import random
import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from itertools import pairwise
from pathlib import Path

import msgspec

from speis.foods.catalog import Catalog
from speis.receipts.identify import (
    CatalogFoodAnswer,
    Identified,
    NewFoodAnswer,
    NotCovered,
)

MAX_LINES = 12
HIDDEN_FRACTION = 0.1


@dataclass(frozen=True)
class LabelledLine:
    """A printed name and the catalog foods that are right for it, none for what is no food."""

    name: str
    foods: frozenset[str]


@dataclass(frozen=True)
class IdentifyCase:
    """The lines of one receipt, or a part of them, that go to the model in one call."""

    name: str
    store_prefix: str
    lines: tuple[LabelledLine, ...]

    @property
    def names(self) -> list[str]:
        return [line.name for line in self.lines]


@dataclass(frozen=True)
class CatalogView:
    """The catalog as the model sees it, `shown`, and the whole one its answers are scored by."""

    full: Catalog
    shown: Catalog
    hidden: frozenset[str]


@dataclass(frozen=True)
class LineScore:
    line: LabelledLine
    answer: Identified | None
    score: float
    feedback: str | None
    # How good the variety beside a right food is, None where nobody asked for one.
    variety: float | None = None


def load_receipts(corpus: Path) -> list[IdentifyCase]:
    """Every receipt of the public corpus. Its folder name starts with the store key that
    production reads it as."""
    labels = dict(
        row.split("\t") for row in (corpus.parent / "labels.tsv").read_text().splitlines()
    )
    receipts: list[IdentifyCase] = []
    for path in sorted(corpus.glob("*/expected.json")):
        names = dict.fromkeys(row["name"] for row in json.loads(path.read_text())["rows"])
        lines = tuple(
            LabelledLine(name, frozenset(labels[name].split("|")) - {"none"}) for name in names
        )
        receipts.append(IdentifyCase(path.parent.name, path.parent.name.split("-", 1)[0], lines))
    return receipts


def _parts(case: IdentifyCase, max_lines: int) -> list[IdentifyCase]:
    """`case` cut into parts of nearly equal length, so that no part is a leftover line."""
    count = -(-len(case.lines) // max_lines)
    if count < 2:
        return [case] if case.lines else []
    cuts = [len(case.lines) * n // count for n in range(count + 1)]
    return [
        IdentifyCase(f"{case.name}#{n}", case.store_prefix, case.lines[start:end])
        for n, (start, end) in enumerate(pairwise(cuts), 1)
    ]


def split_test(
    receipts: Sequence[IdentifyCase], test: Iterable[str], max_lines: int = MAX_LINES
) -> tuple[list[IdentifyCase], list[IdentifyCase]]:
    """The `test` receipts whole, and the rest for the optimizer: each printed name once, none
    that a test receipt prints too, in parts of at most `max_lines`."""
    wanted = set(test)
    if unknown := wanted - {receipt.name for receipt in receipts}:
        raise ValueError(f"No such receipts: {sorted(unknown)}")
    held_out = [receipt for receipt in receipts if receipt.name in wanted]
    seen = {name for receipt in held_out for name in receipt.names}
    rest: list[IdentifyCase] = []
    for receipt in receipts:
        if receipt.name in wanted:
            continue
        lines = tuple(line for line in receipt.lines if line.name not in seen)
        seen.update(line.name for line in lines)
        rest += _parts(IdentifyCase(receipt.name, receipt.store_prefix, lines), max_lines)
    return held_out, rest


def hide_foods(
    catalog: Catalog,
    receipts: Sequence[IdentifyCase],
    fraction: float = HIDDEN_FRACTION,
    seed: int = 0,
) -> CatalogView:
    """`catalog` without a sample of the labelled foods, as production meets foods it lacks."""
    labelled = sorted({key for receipt in receipts for line in receipt.lines for key in line.foods})
    if unknown := set(labelled) - {food.key for food in catalog.foods}:
        raise ValueError(f"Labels name foods the catalog lacks: {sorted(unknown)}")
    hidden = frozenset(random.Random(seed).sample(labelled, round(len(labelled) * fraction)))
    shown = msgspec.structs.replace(
        catalog,
        foods=[food for food in catalog.foods if food.key not in hidden],
        starter=[key for key in catalog.starter if key not in hidden],
    )
    return CatalogView(catalog, shown, hidden)


def _answer_text(answer: Identified | None) -> str:
    match answer:
        case CatalogFoodAnswer(key=key):
            return key
        case NewFoodAnswer(category=category, name=name):
            return f"new|{category}|{name}"
        case NotCovered():
            return "none"
        case None:
            return "no usable answer"


def score_line(line: LabelledLine, answer: Identified | None, view: CatalogView) -> LineScore:
    """1 for a right food, a right `none`, or `new` in the right category when every right food is
    hidden. 0.5 for any other food in the right category, one called new included. Else 0."""
    foods = {food.key: food for food in view.full.foods}
    shown = line.foods - view.hidden
    categories = {foods[key].category for key in line.foods}
    match answer:
        case CatalogFoodAnswer(key=key):
            score = 1.0 if key in shown else 0.5 if foods[key].category in categories else 0.0
        case NewFoodAnswer(category=category):
            score = (0.5 if shown else 1.0) if category in categories else 0.0
        case NotCovered():
            score = 0.0 if line.foods else 1.0
        case None:
            score = 0.0
    if score == 1.0:
        return LineScore(line, answer, score, None)
    if not line.foods:
        right = "none"
    elif shown:
        right = " or ".join(
            f"{key} ({foods[key].name.de}, category {foods[key].category})" for key in sorted(shown)
        )
    else:
        names = " or ".join(sorted(foods[key].name.de for key in line.foods))
        right = f"new|{' or '.join(sorted(categories))}|..., as the catalog has no {names}"
    said = f"{line.name}: answered {_answer_text(answer)}, right is {right}"
    return LineScore(line, answer, score, said)


def score_case(
    case: IdentifyCase, answers: Mapping[str, Identified], view: CatalogView
) -> list[LineScore]:
    return [score_line(line, answers.get(line.name), view) for line in case.lines]


def mean_score(scores: Sequence[LineScore]) -> float:
    return sum(score.score for score in scores) / len(scores)


def feedback(scores: Sequence[LineScore]) -> str:
    wrong = [score.feedback for score in scores if score.feedback is not None]
    return "\n".join(wrong) if wrong else "Every line is right."


def _words(text: str) -> str:
    return " ".join(text.casefold().split())


def quoted_lines(
    instructions: str, lines: Iterable[LabelledLine], catalog: Catalog
) -> list[LabelledLine]:
    """The `lines` that `instructions` quote as answers: a printed name of several words anywhere,
    or one word beside its food, since a word such as `Butter` can also stand in a rule."""
    foods = {food.key: food for food in catalog.foods}
    rows = [_words(row) for row in instructions.splitlines()]

    def has(row: str, phrase: str) -> bool:
        return re.search(rf"(?<!\w){re.escape(_words(phrase))}(?!\w)", row) is not None

    def quoted(line: LabelledLine) -> bool:
        name = _words(line.name)
        named = [row.replace(name, " ", 1) for row in rows if has(row, name)]
        if " " in name:
            return bool(named)
        answers = [text for key in line.foods for text in (key, foods[key].name.de)] or ["none"]
        return any(has(row, answer) for row in named for answer in answers)

    return [line for line in lines if quoted(line)]
