"""From backend run:

  uv run --group dspy python -m scripts.optimize_identify --test dm-ebon lidl-app --dry-run
  uv run --group dspy python -m scripts.optimize_identify --test dm-ebon lidl-app --save out
  uv run --group dspy python -m scripts.optimize_identify --test dm-ebon lidl-app --save out \\
    --candidate out/prompt.txt --source out/module_src.py

Offline `dspy.Flex` optimizer for `INSTRUCTIONS` in `speis.receipts.identify`, the sibling of
`scripts.optimize_prompt`. GEPA rewrites the source of a Flex module (needs Deno). Production makes
one call and takes one string from here, so of each source only its instructions count. With
`--free-source` the whole source counts, which shows what more code or a second call would gain. It
writes `module_src.py` instead.

It learns from the labelled lines of the public corpus only, because the result is published. The
first run with `--save` writes `prompt.txt`, found without the `--test` receipts. The run with
`--candidate` scores that text and today's on them, and says which to keep. `--source` adds a free
source to that comparison.

Models are local CLIs, `agy/<model>` or `claude/<model>:<effort>`. A CLI may add a system text of
its own, so its token counts are not what production pays.
"""

from __future__ import annotations

import argparse
import ast
import json
import subprocess
import threading
import time
from collections import Counter
from collections.abc import Callable, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass
from pathlib import Path
from statistics import fmean
from typing import Any

import msgspec

from scripts.add_receipt import CORPUS
from scripts.dspy_opt.cli_lms import (
    CLI_TIMEOUT_SECONDS,
    DEFAULT_REFLECTION_MODEL,
    CliAnswer,
    ask_cli,
    make_ask_lm,
    make_lm,
    require_dspy,
)
from scripts.dspy_opt.identify_cases import (
    CatalogView,
    IdentifyCase,
    LabelledLine,
    LineScore,
    feedback,
    hide_foods,
    load_receipts,
    mean_score,
    quoted_lines,
    score_case,
    split_test,
)
from scripts.dspy_opt.scoring import stratified_split
from speis.foods.catalog import load_catalog
from speis.receipts.identify import (
    ANSWER_FORMAT,
    INSTRUCTIONS,
    SCHEMA,
    Identified,
    lines_text,
    parse_answer,
    system_text,
)

MODEL = "agy/gemini-helium-low"
CHECK_MODEL = "claude/haiku:medium"
MAX_CHARS = 2500
REWRITES = 3
FREE_CALLS = 2
RETRY_WAITS = (20, 60, 180)

type Ask = Callable[[str, str], CliAnswer]


def logged_ask(spec: str, log: Path, timeout: int) -> Ask:
    """The CLI model `spec`, asked with SCHEMA. Each answer adds a row to `log`. A failed call, such
    as one over the quota, waits and tries again."""
    model, _, effort = spec.partition(":")
    lock = threading.Lock()

    def answer_to(system: str, user: str) -> CliAnswer:
        def once() -> CliAnswer:
            return ask_cli(
                model, system, user, schema=SCHEMA, effort=effort or None, timeout=timeout
            )

        for wait in RETRY_WAITS:
            try:
                return once()
            except (RuntimeError, subprocess.TimeoutExpired) as error:
                print(f"  {spec} failed, waiting {wait} s: {str(error)[-300:]}", flush=True)
            time.sleep(wait)
        return once()

    def ask(system: str, user: str) -> CliAnswer:
        answer = answer_to(system, user)
        row = {
            "model": spec,
            "prompt_chars": len(system) + len(user),
            "answer_chars": len(answer.text),
            "answer": answer.text,
            "cli_usage": answer.usage,
        }
        with lock, log.open("a") as file:
            file.write(json.dumps(row, ensure_ascii=False) + "\n")
        return answer

    return ask


def answers_in(text: str, case: IdentifyCase, view: CatalogView) -> dict[str, Identified]:
    try:
        return parse_answer(text, case.names, view.shown)
    except msgspec.DecodeError:
        return {}


def _signature(dspy: Any, instructions: str) -> Any:
    return dspy.make_signature(
        "store: str, names: list[str] -> answer: str",
        instructions=instructions,
        signature_name="IdentifyLines",
    )


def build_identifier(
    dspy: Any, instructions: str, view: CatalogView, source: str | None = None, calls: int = 1
) -> Any:
    """A Flex program that starts as one call with `instructions`, or as `source`. Whatever its
    code does, each model call goes out as production sends it, with any input besides the store
    and the names on a line of its own below them."""
    from dspy.adapters.base import Prompt  # pyright: ignore[reportMissingImports]
    from dspy.lm15 import Message  # pyright: ignore[reportMissingImports]

    class ProductionAdapter(dspy.Adapter):
        """Production's own system and user text, without the format text dspy would add."""

        def format(self, signature: Any, demos: Any, inputs: dict[str, Any]) -> Any:
            more = [f"{key}: {inputs[key]}" for key in inputs if key not in ("store", "names")]
            user = "\n".join([lines_text(inputs["store"], inputs["names"]), *more])
            return Prompt(
                system=system_text(view.shown, signature.instructions),
                messages=(Message.user(user),),
            )

        def parse(self, signature: Any, completion: str) -> dict[str, Any]:
            [output] = signature.output_fields
            return {output: completion}

    class Identifier(dspy.Module):
        def __init__(self) -> None:
            super().__init__()
            self.flex = dspy.Flex(_signature(dspy, instructions), max_predictor_calls=calls)
            if source is not None:
                self.flex.load_state({"module_src": source})

        def forward(self, store: str, names: list[str]) -> Any:
            with dspy.context(adapter=ProductionAdapter()):
                return self.flex(store=store, names=names)

    return Identifier()


def instructions_in(source: str) -> str | None:
    """The instructions of the only `dspy.Signature` in a Flex module's source, None if it has
    none or several, or builds them at run time."""
    found: list[str | None] = []
    try:
        nodes = list(ast.walk(ast.parse(source)))
    except SyntaxError:
        return None
    for node in nodes:
        if isinstance(node, ast.Call) and ast.unparse(node.func) == "dspy.Signature":
            given = [*node.args[1:2], *(k.value for k in node.keywords if k.arg == "instructions")]
            texts = [arg.value for arg in given if isinstance(arg, ast.Constant)]
            found.append(texts[0] if texts and isinstance(texts[0], str) else None)
        elif isinstance(node, ast.ClassDef) and "dspy.Signature" in map(ast.unparse, node.bases):
            found.append(ast.get_docstring(node))
    return found[0].strip() if len(found) == 1 and found[0] else None


def to_examples(dspy: Any, cases: Sequence[IdentifyCase]) -> list[Any]:
    return [
        dspy.Example(store=case.store_prefix, names=case.names, case=case).with_inputs(
            "store", "names"
        )
        for case in cases
    ]


def make_metric(dspy: Any, view: CatalogView) -> Callable[..., Any]:
    def metric(
        gold: Any, pred: Any, trace: Any = None, pred_name: Any = None, pred_trace: Any = None
    ) -> Any:
        text = getattr(pred, "answer", None) or ""
        scores = score_case(gold.case, answers_in(text, gold.case, view), view)
        return dspy.Prediction(score=mean_score(scores), feedback=feedback(scores))

    return metric


def _guidance(view: CatalogView, free: bool) -> str:
    categories = ", ".join(f"{c.key} ({c.name.de})" for c in view.shown.categories)
    shape = (
        "Change the structure where that helps: Python that prepares the names or checks and mends "
        f"the answer, and at most {FREE_CALLS} model calls, for instance a second look at doubtful "
        "lines. Every call costs money, so it must earn its place. A predictor's signature takes "
        "`store: str` and `names: list[str]`, may take more inputs, and has one `str` output: the "
        "JSON text of the answer format, numbered from 1 in the order of the names of that call. "
        "`forward` returns `answer`, the same JSON text for all names it was given, in their "
        "order. The code cannot see the catalog, the model does.\n"
        if free
        else "Keep the source as it is, one `dspy.Predict` over one `dspy.Signature` with the same "
        "fields, and change only the instructions string: nothing else of it is used. It is a "
        f"literal of at most {MAX_CHARS} characters.\n"
    )
    return (
        f"{shape}"
        "The instruction opens a system prompt. After it the program always adds the answer format "
        "below and the whole catalog, so neither repeat nor change the format and do not list "
        "catalog foods.\n"
        f"<answer_format>\n{ANSWER_FORMAT}\n</answer_format>\n"
        f"The catalog's categories: {categories}.\n"
        "The instruction is published and used on receipts nobody has seen yet. Teach general "
        "rules that decode any line: how tills cut and join words, what brand, own-label, size, "
        "flavour and packing words mean for the food, how to choose between a broad and a narrow "
        "food, when a food is new instead of a near match, and what is `none`. Never quote a "
        "printed line from the examples, and never list lines or products with their answers. "
        "The model answers at once with little thinking, so write short, plain rules."
    )


def build_proposer(dspy: Any, view: CatalogView, lines: Sequence[LabelledLine], free: bool) -> Any:
    """GEPA's own Flex proposer. A `free` source stays as written unless it quotes `lines`. Any
    other source becomes production's one call with its instructions, rewritten until they quote
    none of `lines`. A source of no use gives way to the one it started from."""
    from dspy.teleprompt.gepa.gepa_flex_utils import (  # pyright: ignore[reportMissingImports]
        propose_code,
    )

    rewrite = dspy.Predict(
        dspy.make_signature(
            {
                "draft": (str, dspy.InputField()),
                "quoted": (list[str], dspy.InputField(desc="Receipt lines the draft quotes.")),
                "max_chars": (int, dspy.InputField()),
                "new_instruction": (str, dspy.OutputField()),
            },
            instructions=(
                "The draft instruction is too long or quotes lines of its training receipts, "
                "which is an answer key and not a rule. Write it again: keep its general rules, "
                "and replace each quoted line by the rule behind it, without another product as "
                "its example."
            ),
        )
    )

    def rule(draft: str) -> str | None:
        for left in range(REWRITES, -1, -1):
            quoted = quoted_lines(draft, lines, view.full)
            if draft and not quoted and len(draft) <= MAX_CHARS:
                return draft
            print(f"  draft of {len(draft)} characters quotes {len(quoted)} lines", flush=True)
            if left:
                with dspy.context(adapter=dspy.JSONAdapter()):
                    draft = rewrite(
                        draft=draft, quoted=[line.name for line in quoted], max_chars=MAX_CHARS
                    ).new_instruction.strip()
        return None

    def propose(
        candidate: dict[str, str],
        reflective_dataset: Any,
        components_to_update: list[str],
        task_descriptions: dict[str, str],
        context_blurbs: dict[str, str],
    ) -> dict[str, str]:
        sources = propose_code(
            components_to_update,
            candidate,
            reflective_dataset,
            task_descriptions,
            dict.fromkeys(context_blurbs, _guidance(view, free)),
            dspy.settings.lm,
        )
        kept: dict[str, str] = {}
        for name, source in sources.items():
            if free:
                quoted = quoted_lines(source, lines, view.full)
                print(f"  source quotes {len(quoted)} lines", flush=True)
                kept[name] = candidate[name] if quoted else source
                continue
            draft = instructions_in(source)
            instructions = rule(draft) if draft else None
            if instructions is None:
                print("  proposal without usable instructions dropped", flush=True)
                kept[name] = candidate[name]
            else:
                kept[name] = dspy.Flex(_signature(dspy, instructions)).module_src
        return kept

    return propose


def optimize(
    dspy: Any,
    view: CatalogView,
    train: Sequence[IdentifyCase],
    val: Sequence[IdentifyCase],
    options: argparse.Namespace,
) -> str:
    """The best instructions, or with `--free-source` the best source."""
    lines = [line for case in (*train, *val) for line in case.lines]
    ask = logged_ask(options.model, options.save / "calls.jsonl", options.timeout)
    gepa = dspy.GEPA(
        metric=make_metric(dspy, view),
        reflection_lm=make_lm(dspy, options.reflection_model, timeout=options.timeout),
        code_proposer=build_proposer(dspy, view, lines, options.free_source),
        max_metric_calls=options.max_calls,
        num_threads=options.threads,
        seed=options.seed,
        track_stats=True,
    )
    with dspy.context(lm=make_ask_lm(dspy, options.model, ask)):
        best = gepa.compile(
            build_identifier(
                dspy, INSTRUCTIONS, view, calls=FREE_CALLS if options.free_source else 1
            ),
            trainset=to_examples(dspy, train),
            valset=to_examples(dspy, val),
        )
    results = best.detailed_results
    for number, score in enumerate(results.val_aggregate_scores):
        print(f"candidate {number}: val={score:.4f}")
    if options.free_source:
        return best.flex.module_src
    instructions = instructions_in(best.flex.module_src)
    if instructions is None:
        raise SystemExit("The best candidate has no instructions.")
    if instructions != INSTRUCTIONS and quoted_lines(instructions, lines, view.full):
        raise SystemExit("The best candidate quotes training lines.")
    return instructions


@dataclass(frozen=True)
class Accuracy:
    """Shares of all lines. `category` counts a wrong food in the right category as right."""

    strict: float
    category: float
    lines: int
    unanswered: int
    by_kind: dict[str, float]


def accuracy(scores: Sequence[LineScore], view: CatalogView) -> Accuracy:
    def kind(line: LabelledLine) -> str:
        if not line.foods:
            return "none"
        return "food" if line.foods - view.hidden else "new"

    totals = Counter(kind(score.line) for score in scores)
    right = Counter(kind(score.line) for score in scores if score.score == 1.0)
    return Accuracy(
        strict=sum(right.values()) / len(scores),
        category=sum(score.score > 0 for score in scores) / len(scores),
        lines=len(scores),
        unanswered=sum(score.answer is None for score in scores),
        by_kind={key: right[key] / totals[key] for key in sorted(totals)},
    )


def spread(runs: Sequence[Accuracy]) -> float:
    strict = [run.strict for run in runs]
    return max(strict) - min(strict)


def gain(baseline: Sequence[Accuracy], optimized: Sequence[Accuracy]) -> tuple[float, float]:
    """How much the mean strict accuracy rose, and the larger spread of the two."""
    rise = fmean(run.strict for run in optimized) - fmean(run.strict for run in baseline)
    return rise, max(spread(baseline), spread(optimized))


def worth_keeping(model: tuple[float, float], check: tuple[float, float]) -> bool:
    """Whether the model's gain is more than chance, and the check model's loss, if any, is not."""
    return model[0] > model[1] and check[0] >= -check[1]


type Answer = Callable[[IdentifyCase], str]


def answer_with_text(ask: Ask, instructions: str, view: CatalogView) -> Answer:
    system = system_text(view.shown, instructions)
    return lambda case: ask(system, lines_text(case.store_prefix, case.names)).text


def answer_with_source(dspy: Any, ask: Ask, spec: str, source: str, view: CatalogView) -> Answer:
    """`source` run by Flex. Where its code fails, the receipt has no answer."""
    program = build_identifier(dspy, INSTRUCTIONS, view, source, FREE_CALLS)
    lm = make_ask_lm(dspy, spec, ask, cache=False)

    def answer(case: IdentifyCase) -> str:
        with dspy.context(lm=lm):
            try:
                return program(store=case.store_prefix, names=case.names).answer
            except dspy.CodeInterpreterError as error:
                print(f"  source failed on {case.name}: {str(error)[-300:]}", flush=True)
                return ""

    return answer


def score_receipts(
    answer: Answer, cases: Sequence[IdentifyCase], view: CatalogView, threads: int
) -> list[LineScore]:
    def score(case: IdentifyCase) -> list[LineScore]:
        return score_case(case, answers_in(answer(case), case, view), view)

    with ThreadPoolExecutor(threads) as pool:
        return [line for lines in pool.map(score, cases) for line in lines]


def compare(test: Sequence[IdentifyCase], view: CatalogView, options: argparse.Namespace) -> None:
    """Scores today's instructions, the candidate and the free source on `test`, taking turns so
    that a model that changes with the hour changes for all. Both models run at once."""
    candidate = options.candidate.read_text().strip()
    source = options.source.read_text() if options.source else None

    def score_model(spec: str) -> dict[str, list[Accuracy]]:
        ask = logged_ask(spec, options.save / "calls.jsonl", options.timeout)
        arms = {
            "baseline": answer_with_text(ask, INSTRUCTIONS, view),
            "optimized": answer_with_text(ask, candidate, view),
        }
        if source is not None:
            arms["source"] = answer_with_source(require_dspy(), ask, spec, source, view)
        runs: dict[str, list[Accuracy]] = {name: [] for name in arms}
        for repeat in range(1, options.repeats + 1):
            for name, answer in arms.items():
                run = accuracy(score_receipts(answer, test, view, options.threads), view)
                runs[name].append(run)
                kinds = " ".join(f"{key}={value:.3f}" for key, value in run.by_kind.items())
                print(
                    f"{spec:22} {name:9} #{repeat} strict={run.strict:.4f} "
                    f"category={run.category:.4f} unanswered={run.unanswered}/{run.lines} {kinds}",
                    flush=True,
                )
        return runs

    specs = (options.model, options.check_model)
    with ThreadPoolExecutor(len(specs)) as pool:
        scored = dict(zip(specs, pool.map(score_model, specs), strict=True))
    report = {
        spec: {name: [asdict(run) for run in done] for name, done in runs.items()}
        for spec, runs in scored.items()
    }
    (options.save / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    for name in ("optimized", *(["source"] if source is not None else [])):
        gains = [gain(runs["baseline"], runs[name]) for runs in scored.values()]
        for spec, (rise, chance) in zip(specs, gains, strict=True):
            print(f"{spec:22} {name:9} strict {rise:+.4f}, spread between repeats {chance:.4f}")
        kept = worth_keeping(gains[0], gains[1])
        print(f"{name}: {'better, keep it' if kept else 'not better, keep today'}")


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Offline DSPy optimizer for the instructions that identify receipt lines."
    )
    parser.add_argument(
        "--test", nargs="+", required=True, help="Corpus receipts the optimizer never sees."
    )
    parser.add_argument("--candidate", type=Path, help="Score this text on the test receipts.")
    parser.add_argument("--source", type=Path, help="With --candidate: also score this source.")
    parser.add_argument(
        "--free-source", action="store_true", help="Let Flex change the program's structure too."
    )
    parser.add_argument("--save", type=Path, help="Directory for the prompt, calls and report.")
    parser.add_argument("--val-fraction", type=float, default=0.3)
    parser.add_argument("--seed", type=int, default=0, help="Split, hidden foods and GEPA.")
    parser.add_argument("--max-calls", type=int, default=250, help="GEPA metric calls.")
    parser.add_argument("--repeats", type=int, default=3)
    parser.add_argument("--threads", type=int, default=8)
    parser.add_argument("--timeout", type=int, default=CLI_TIMEOUT_SECONDS)
    parser.add_argument("--model", default=MODEL, help=f"Task model (default: {MODEL}).")
    parser.add_argument(
        "--check-model",
        default=CHECK_MODEL,
        help=f"Model the result must not make worse (default: {CHECK_MODEL}).",
    )
    parser.add_argument("--reflection-model", default=DEFAULT_REFLECTION_MODEL)
    parser.add_argument("--dry-run", action="store_true", help="Print the split, call no model.")
    options = parser.parse_args(argv)
    if options.save is None and not options.dry_run:
        parser.error("--save is required without --dry-run")
    return options


def main(argv: Sequence[str] | None = None) -> None:
    options = parse_args(argv)
    receipts = load_receipts(CORPUS)
    view = hide_foods(load_catalog(), receipts, seed=options.seed)
    test, rest = split_test(receipts, options.test)
    train, val = stratified_split(rest, options.val_fraction, options.seed)
    print(f"Hidden foods ({len(view.hidden)}): {', '.join(sorted(view.hidden))}")
    for name, cases in (("train", train), ("val", val), ("test", test)):
        lines = [line for case in cases for line in case.lines]
        new = sum(bool(line.foods) and line.foods <= view.hidden for line in lines)
        none = sum(not line.foods for line in lines)
        print(f"{name}: {len(cases)} examples, {len(lines)} lines, {new} new, {none} none")
        print("  " + ", ".join(case.name for case in cases))
    if options.dry_run:
        return
    options.save.mkdir(parents=True, exist_ok=True)
    if options.candidate is not None:
        compare(test, view, options)
        return
    best = optimize(require_dspy(), view, train, val, options)
    (options.save / ("module_src.py" if options.free_source else "prompt.txt")).write_text(
        best + "\n"
    )
    print(f"\n--- best ---\n\n{best}")


if __name__ == "__main__":
    main()
