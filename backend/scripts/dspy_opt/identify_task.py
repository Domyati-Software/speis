"""Asking what receipt lines and their varieties are, and what it costs.
Pure: no network and no dspy."""

from __future__ import annotations

import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field, replace
from typing import NamedTuple

import msgspec

from scripts.dspy_opt.cli_lms import CliAnswer
from scripts.dspy_opt.identify_cases import CatalogView, IdentifyCase, LineScore, score_case
from scripts.dspy_opt.variety import unsaid_words
from speis.receipts.identify import (
    INSTRUCTIONS,
    CatalogFoodAnswer,
    lines_text,
    parse_answer,
    system_text,
)
from speis.receipts.variety import variety_faults


class Price(NamedTuple):
    """Dollars per million tokens of the API that production would call, and how many characters of
    our prompt make one, as that API counted them."""

    input: float
    output: float
    chars_per_token: float


PRICES = {
    "agy/gemini-helium": Price(1.50, 7.50, 2.74),
    "agy/gemini-4-neon": Price(3.00, 15.00, 2.74),
    "claude/haiku": Price(0.10, 0.50, 1.72),
    "claude/claude-sonnet-5-6": Price(2.00, 10.00, 1.72),
    "claude/claude-opus-5-6": Price(4.00, 20.00, 1.72),
    "claude/claude-fable-5-2": Price(8.00, 40.00, 1.72),
    "codex/gpt-6.2-sol": Price(2.00, 10.00, 2.60),
    "codex/gpt-6.1-terra": Price(1.00, 5.00, 2.60),
    "codex/gpt-6.3-astra": Price(8.00, 40.00, 2.60),
}
# Gemini Helium's output for today's prompt, thinking included, over 47 examples.
USUAL_TOKENS, USUAL_TOKENS_PER_LINE = 39, 42
# How much of a right line its variety is worth.
VARIETY_SHARE = 0.2

type Ask = Callable[[str, str], CliAnswer]


def price_of(spec: str) -> Price:
    base = spec.partition(":")[0]
    if base in PRICES:
        return PRICES[base]
    if base.startswith("agy/"):
        for prefix, price in PRICES.items():
            if base.startswith(prefix):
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

    def dollars(self, price: Price) -> float:
        tokens = self.prompt_chars / price.chars_per_token
        return (tokens * price.input + self.output_tokens * price.output) / 1e6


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

    def system(self, instructions: str) -> str:
        return system_text(self.view.shown, instructions)

    def score(self, case: IdentifyCase, text: str) -> list[LineScore]:
        try:
            answers = parse_answer(text, case.names, self.view.shown)
        except msgspec.DecodeError:
            answers = {}
        return self._with_varieties(case, score_case(case, answers, self.view))

    def _with_varieties(self, case: IdentifyCase, scores: Sequence[LineScore]) -> list[LineScore]:
        """A right catalog food earns VARIETY_SHARE of its point by its variety: all of it for one
        without fault, half for none where the line says more. Other lines keep their score."""
        foods = {food.key: food for food in self.view.full.foods}
        scored: list[LineScore] = []
        for line in scores:
            if line.score < 1 or not isinstance(line.answer, CatalogFoodAnswer):
                scored.append(line)
                continue
            food, variety = foods[line.answer.key], line.answer.variant or ""
            faults = variety_faults(
                line.line.name, case.store_prefix, food.name.de, food.variants, variety
            )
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

    def usual_dollars(self, case: IdentifyCase, price: Price) -> float:
        """What today's instructions cost for `case` on average."""
        chars = len(self.system(INSTRUCTIONS)) + len(lines_text(case.store_prefix, case.names))
        tokens = USUAL_TOKENS + USUAL_TOKENS_PER_LINE * len(case.lines)
        return Spent(1, chars, 0, tokens).dollars(price)


def with_cost(score: float, dollars: float, usual: float, weight: float) -> float:
    """`score` with `weight` of it given for cost: half of that at the `usual` price, more the
    cheaper. At a weight of 0.1, twice the price has to buy almost 2 points of accuracy."""
    return (1 - weight) * score + weight * usual / (usual + dollars)
