"""One way of asking what receipt lines are, with or without their variety, and what it costs.
Pure: no network and no dspy."""

from __future__ import annotations

import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from functools import cached_property

import msgspec

from scripts.dspy_opt.cli_lms import CliAnswer
from scripts.dspy_opt.identify_cases import CatalogView, IdentifyCase, LineScore, score_case
from scripts.dspy_opt.variety import (
    split_varieties,
    unsaid_words,
    variety_faults,
    variety_format,
)
from speis.receipts.identify import (
    ANSWER_FORMAT,
    INSTRUCTIONS,
    CatalogFoodAnswer,
    lines_text,
    parse_answer,
    system_text,
)

# Dollars per million input and output tokens of the API that production would call.
PRICES = {"agy/gemini-helium": (1.50, 7.50), "claude/haiku": (0.10, 0.50)}
CHARS_PER_TOKEN = 3.5
# Gemini Helium's output for today's prompt, thinking included, over 47 examples.
USUAL_TOKENS, USUAL_TOKENS_PER_LINE = 39, 42
# How much of a right line its variety is worth.
VARIETY_SHARE = 0.2

type Ask = Callable[[str, str], CliAnswer]


def price_of(spec: str) -> tuple[float, float]:
    for prefix, price in PRICES.items():
        if spec.startswith(prefix):
            return price
    raise ValueError(f"No price for {spec}, add it to PRICES.")


@dataclass(frozen=True)
class Spent:
    """What the calls for one receipt used. The prompt is our own text, without what a CLI adds.
    Output tokens include thinking, as the CLI counts them."""

    calls: int = 0
    prompt_chars: int = 0
    answer_chars: int = 0
    output_tokens: int = 0
    seconds: float = 0.0

    def dollars(self, price: tuple[float, float]) -> float:
        tokens = self.prompt_chars / CHARS_PER_TOKEN
        return (tokens * price[0] + self.output_tokens * price[1]) / 1e6


@dataclass
class Meter:
    """`ask` that adds up what its calls used."""

    ask: Ask
    spent: Spent = field(default_factory=Spent)

    def __call__(self, system: str, user: str) -> CliAnswer:
        started = time.monotonic()
        answer = self.ask(system, user)
        self.spent = Spent(
            self.spent.calls + 1,
            self.spent.prompt_chars + len(system) + len(user),
            self.spent.answer_chars + len(answer.text),
            self.spent.output_tokens + (answer.usage.get("output_tokens") or 0),
            self.spent.seconds + time.monotonic() - started,
        )
        return answer


def remembering(ask: Ask) -> Ask:
    """`ask` that answers the same texts the same way, so GEPA pays for each only once."""
    answers: dict[tuple[str, str], CliAnswer] = {}

    def remembered(system: str, user: str) -> CliAnswer:
        if (system, user) not in answers:
            answers[system, user] = ask(system, user)
        return answers[system, user]

    return remembered


@dataclass(frozen=True)
class IdentifyTask:
    view: CatalogView
    variety: bool = False

    @cached_property
    def answer_format(self) -> str:
        return variety_format(ANSWER_FORMAT, self.view.shown) if self.variety else ANSWER_FORMAT

    def system(self, instructions: str) -> str:
        return system_text(self.view.shown, instructions).replace(
            ANSWER_FORMAT, self.answer_format, 1
        )

    def score(self, case: IdentifyCase, text: str) -> list[LineScore]:
        varieties: dict[str, str] = {}
        if self.variety:
            text, varieties = split_varieties(text, case.names)
        try:
            answers = parse_answer(text, case.names, self.view.shown)
        except msgspec.DecodeError:
            answers = {}
        scores = score_case(case, answers, self.view)
        return self._with_varieties(case, scores, varieties) if self.variety else scores

    def _with_varieties(
        self, case: IdentifyCase, scores: Sequence[LineScore], varieties: Mapping[str, str]
    ) -> list[LineScore]:
        """A right catalog food earns VARIETY_SHARE of its point by its variety: all of it for one
        without fault, half for none where the line says more. Other lines keep their score."""
        foods = {food.key: food for food in self.view.full.foods}
        scored: list[LineScore] = []
        for line in scores:
            if line.score < 1 or not isinstance(line.answer, CatalogFoodAnswer):
                scored.append(line)
                continue
            food, variety = foods[line.answer.key], varieties.get(line.line.name, "")
            faults = variety_faults(line.line.name, case.store_prefix, food, variety)
            unsaid = [] if variety else unsaid_words(line.line.name, food)
            quality = 0.0 if faults else 0.5 if unsaid else 1.0
            said = "; ".join([*faults, *([f"is empty, but the line says {unsaid}"] * bool(unsaid))])
            scored.append(
                replace(
                    line,
                    score=1 - VARIETY_SHARE * (1 - quality),
                    feedback=f"{line.line.name}: variety {variety!r} {said}" if said else None,
                    variety=quality,
                )
            )
        return scored

    def usual_dollars(self, case: IdentifyCase, price: tuple[float, float]) -> float:
        """What today's instructions cost for `case` on average."""
        chars = len(self.system(INSTRUCTIONS)) + len(lines_text(case.store_prefix, case.names))
        tokens = USUAL_TOKENS + USUAL_TOKENS_PER_LINE * len(case.lines)
        return Spent(1, chars, 0, tokens).dollars(price)


def with_cost(score: float, dollars: float, usual: float, weight: float) -> float:
    """`score` with `weight` of it given for cost: half of that at the `usual` price, more the
    cheaper. At a weight of 0.1, twice the price has to buy almost 2 points of accuracy."""
    return (1 - weight) * score + weight * usual / (usual + dollars)
