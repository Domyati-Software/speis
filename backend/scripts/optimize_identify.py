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
source to that comparison. `--bench` only compares models on today's prompt.

Cost counts beside accuracy. While searching, `--cost-weight` of each score is for the price of our
own prompt and the model's output. In the comparison a better text may cost at most a quarter more,
and an equally good one has to be a tenth cheaper.

Models are local CLIs: `agy/<model>`, `claude/<model>:<effort>`, or `codex/<model>:<effort>`.
A CLI may add a system text of its own, so its token counts are not what production pays.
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
from statistics import fmean, median
from typing import Any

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
    split_test,
)
from scripts.dspy_opt.identify_task import (
    Ask,
    IdentifyTask,
    Meter,
    Price,
    Spent,
    price_of,
    remembering,
    with_cost,
)
from scripts.dspy_opt.scoring import stratified_split
from speis.foods.catalog import load_catalog
from speis.receipts.identify import (
    ANSWER_FORMAT,
    INSTRUCTIONS,
    SCHEMA,
    lines_text,
)

MODEL = "agy/gemini-helium-low"
CHECK_MODEL = "claude/haiku:medium"
MAX_CHARS = 2500
REWRITES = 3
FREE_CALLS = 2
RETRY_WAITS = (20, 60, 180)
MAX_COST = 1.25
CHEAPER = 0.9


def logged_ask(spec: str, log: Path, timeout: int) -> Ask:
    """The CLI model `spec`, asked with SCHEMA. Each answer adds a row to `log`. A failed call, such
    as one over the quota, waits and tries again."""
    lock = threading.Lock()

    def answer_to(system: str, user: str) -> CliAnswer:
        def once() -> CliAnswer:
            return ask_cli(spec, system, user, schema=SCHEMA, timeout=timeout)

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


def _signature(dspy: Any, instructions: str) -> Any:
    return dspy.make_signature(
        "store: str, names: list[str] -> answer: str",
        instructions=instructions,
        signature_name="IdentifyLines",
    )


def build_identifier(
    dspy: Any,
    instructions: str,
    task: IdentifyTask,
    ask: Ask,
    source: str | None = None,
    calls: int = 1,
) -> Any:
    """A Flex program that starts as one call with `instructions`, or as `source`. Whatever its
    code does, each model call goes out as production sends it, with any input besides the store
    and the names on a line of its own below them. Its prediction carries what it `spent`."""
    from dspy.adapters.base import Prompt  # pyright: ignore[reportMissingImports]
    from dspy.lm15 import Message  # pyright: ignore[reportMissingImports]

    class ProductionAdapter(dspy.Adapter):
        """Production's own system and user text, without the format text dspy would add."""

        def format(self, signature: Any, demos: Any, inputs: dict[str, Any]) -> Any:
            more = [f"{key}: {inputs[key]}" for key in inputs if key not in ("store", "names")]
            user = "\n".join([lines_text(inputs["store"], inputs["names"]), *more])
            return Prompt(
                system=task.system(signature.instructions),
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
            meter = Meter(ask)
            lm = make_ask_lm(dspy, "identify", meter, cache=False)
            with dspy.context(lm=lm, adapter=ProductionAdapter()):
                prediction = self.flex(store=store, names=names)
            prediction.spent = meter.spent
            return prediction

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


def make_metric(
    dspy: Any, task: IdentifyTask, price: Price, cost_weight: float
) -> Callable[..., Any]:
    def metric(
        gold: Any, pred: Any, trace: Any = None, pred_name: Any = None, pred_trace: Any = None
    ) -> Any:
        scores = task.score(gold.case, getattr(pred, "answer", None) or "")
        dollars = pred.spent.dollars(price)
        usual = task.usual_dollars(gold.case, price)
        cost = (
            f"Cost: {dollars / usual:.2f} times today's prompt, {pred.spent.calls} call(s), "
            f"{pred.spent.output_tokens} output tokens with thinking."
        )
        return dspy.Prediction(
            score=with_cost(mean_score(scores), dollars, usual, cost_weight),
            feedback=f"{feedback(scores)}\n{cost}",
        )

    return metric


def _guidance(task: IdentifyTask, free: bool) -> str:
    categories = ", ".join(f"{c.key} ({c.name.de})" for c in task.view.shown.categories)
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
        "The score counts cost beside accuracy: each character is paid for on every call, and "
        "the model's thinking costs most. Write few, short, plain rules it can answer by at once, "
        "and drop a rule that does not earn its length."
    )


def build_proposer(dspy: Any, task: IdentifyTask, lines: Sequence[LabelledLine], free: bool) -> Any:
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
            quoted = quoted_lines(draft, lines, task.view.full)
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
            dict.fromkeys(context_blurbs, _guidance(task, free)),
            dspy.settings.lm,
        )
        kept: dict[str, str] = {}
        for name, source in sources.items():
            if free:
                quoted = quoted_lines(source, lines, task.view.full)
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
    task: IdentifyTask,
    train: Sequence[IdentifyCase],
    val: Sequence[IdentifyCase],
    options: argparse.Namespace,
) -> str:
    """The best instructions, or with `--free-source` the best source."""
    lines = [line for case in (*train, *val) for line in case.lines]
    ask = remembering(logged_ask(options.model, options.save / "calls.jsonl", options.timeout))
    gepa = dspy.GEPA(
        metric=make_metric(dspy, task, price_of(options.model), options.cost_weight),
        reflection_lm=make_lm(dspy, options.reflection_model, timeout=options.timeout),
        code_proposer=build_proposer(dspy, task, lines, options.free_source),
        max_metric_calls=options.max_calls,
        num_threads=options.threads,
        seed=options.seed,
        track_stats=True,
    )
    with dspy.context(lm=make_ask_lm(dspy, options.model, ask, cache=False)):
        best = gepa.compile(
            build_identifier(
                dspy, INSTRUCTIONS, task, ask, calls=FREE_CALLS if options.free_source else 1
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
    if instructions != INSTRUCTIONS and quoted_lines(instructions, lines, task.view.full):
        raise SystemExit("The best candidate quotes training lines.")
    return instructions


@dataclass(frozen=True)
class Accuracy:
    """Shares of all lines. `category` counts a wrong food in the right category as right, and
    `variety` is the mean over the right catalog foods."""

    strict: float
    category: float
    lines: int
    unanswered: int
    by_kind: dict[str, float]
    variety: float | None = None


def accuracy(scores: Sequence[LineScore], view: CatalogView) -> Accuracy:
    def kind(line: LabelledLine) -> str:
        if not line.foods:
            return "none"
        return "food" if line.foods - view.hidden else "new"

    totals = Counter(kind(score.line) for score in scores)
    # A right food scores less than 1 only for its variety.
    right = Counter(
        kind(score.line) for score in scores if score.score == 1 or score.variety is not None
    )
    varieties = [score.variety for score in scores if score.variety is not None]
    return Accuracy(
        strict=sum(right.values()) / len(scores),
        category=sum(score.score > 0 for score in scores) / len(scores),
        lines=len(scores),
        unanswered=sum(score.answer is None for score in scores),
        by_kind={key: right[key] / totals[key] for key in sorted(totals)},
        variety=fmean(varieties) if varieties else None,
    )


def spread(runs: Sequence[Accuracy]) -> float:
    strict = [run.strict for run in runs]
    return max(strict) - min(strict)


def gain(baseline: Sequence[Accuracy], optimized: Sequence[Accuracy]) -> tuple[float, float]:
    """How much the mean strict accuracy rose, and the larger spread of the two."""
    rise = fmean(run.strict for run in optimized) - fmean(run.strict for run in baseline)
    return rise, max(spread(baseline), spread(optimized))


def worth_keeping(model: tuple[float, float], check: tuple[float, float], cost: float) -> bool:
    """Whether the check model does not get worse by more than chance, and the model either gets
    better by more than chance for at most MAX_COST, or as good for at most CHEAPER. `cost` is a
    multiple of today's."""
    if check[0] < -check[1]:
        return False
    better, worse = model[0] > model[1], model[0] < -model[1]
    return cost <= MAX_COST if better else not worse and cost <= CHEAPER


type Answer = Callable[[IdentifyCase], tuple[str, Spent]]


@dataclass(frozen=True)
class Arm:
    """One of the compared ways to ask."""

    task: IdentifyTask
    answer: Answer


@dataclass(frozen=True)
class Run:
    """An arm's score on all receipts once, and what it used on average for each."""

    accuracy: Accuracy
    calls: float
    prompt_chars: float
    answer_chars: float
    output_tokens: float
    dollars: float
    median_seconds: float


def text_arm(ask: Ask, instructions: str, task: IdentifyTask) -> Arm:
    system = task.system(instructions)

    def answer(case: IdentifyCase) -> tuple[str, Spent]:
        meter = Meter(ask)
        return meter(system, lines_text(case.store_prefix, case.names)).text, meter.spent

    return Arm(task, answer)


def source_arm(dspy: Any, ask: Ask, source: str, task: IdentifyTask) -> Arm:
    """`source` run by Flex. Where its code fails, the receipt has no answer."""

    def answer(case: IdentifyCase) -> tuple[str, Spent]:
        # Counts here, as calls made before the code failed were paid for too.
        meter = Meter(ask)
        program = build_identifier(dspy, INSTRUCTIONS, task, meter, source, FREE_CALLS)
        try:
            prediction = program(store=case.store_prefix, names=case.names)
        except dspy.CodeInterpreterError as error:
            print(f"  source failed on {case.name}: {str(error)[-300:]}", flush=True)
            return "", meter.spent
        return prediction.answer, meter.spent

    return Arm(task, answer)


def run_arm(arm: Arm, cases: Sequence[IdentifyCase], price: Price, threads: int) -> Run:
    with ThreadPoolExecutor(threads) as pool:
        answers = list(pool.map(arm.answer, cases))
    scores = [
        line
        for case, (text, _) in zip(cases, answers, strict=True)
        for line in arm.task.score(case, text)
    ]
    spent = [used for _, used in answers]
    return Run(
        accuracy(scores, arm.task.view),
        calls=fmean(used.calls for used in spent),
        prompt_chars=fmean(used.prompt_chars for used in spent),
        answer_chars=fmean(used.answer_chars for used in spent),
        output_tokens=fmean(used.output_tokens for used in spent),
        dollars=fmean(used.dollars(price) for used in spent),
        median_seconds=median(used.seconds for used in spent),
    )


def bench(test: Sequence[IdentifyCase], view: CatalogView, options: argparse.Namespace) -> None:
    """Scores production's prompt with each model in `--bench`, for the table in the docs."""

    def score_model(spec: str) -> str:
        ask = logged_ask(spec, options.save / "calls.jsonl", options.timeout)
        arm = text_arm(ask, INSTRUCTIONS, IdentifyTask(view))
        runs = [run_arm(arm, test, price_of(spec), options.threads) for _ in range(options.repeats)]
        strict = [run.accuracy.strict for run in runs]
        variety = fmean(run.accuracy.variety or 0 for run in runs)
        return (
            f"{spec}: food {fmean(strict):.1%} ({min(strict):.1%} to {max(strict):.1%}), category "
            f"{fmean(run.accuracy.category for run in runs):.1%}, variety {variety:.1%}, "
            f"unanswered {sum(run.accuracy.unanswered for run in runs)}, "
            f"${1000 * fmean(run.dollars for run in runs):.2f} per 1000 receipts, "
            f"{fmean(run.output_tokens for run in runs):.0f} output tokens, "
            f"{fmean(run.median_seconds for run in runs):.1f} s"
        )

    with ThreadPoolExecutor(len(options.bench)) as pool:
        for line in pool.map(score_model, options.bench):
            print(line, flush=True)


def compare(test: Sequence[IdentifyCase], view: CatalogView, options: argparse.Namespace) -> None:
    """Scores today's instructions and each candidate on `test`, taking turns so that a model that
    changes with the hour changes for all. Both models run at once."""
    task = IdentifyTask(view)

    def score_model(spec: str) -> dict[str, list[Run]]:
        ask = logged_ask(spec, options.save / "calls.jsonl", options.timeout)
        arms = {
            "baseline": text_arm(ask, INSTRUCTIONS, task),
            "optimized": text_arm(ask, options.candidate.read_text().strip(), task),
        }
        if options.source:
            arms["source"] = source_arm(require_dspy(), ask, options.source.read_text(), task)
        runs: dict[str, list[Run]] = {name: [] for name in arms}
        for repeat in range(1, options.repeats + 1):
            for name, arm in arms.items():
                run = run_arm(arm, test, price_of(spec), options.threads)
                runs[name].append(run)
                right = run.accuracy
                kinds = " ".join(f"{key}={value:.3f}" for key, value in right.by_kind.items())
                variety = "" if right.variety is None else f" variety={right.variety:.3f}"
                print(
                    f"{spec:22} {name:9} #{repeat} strict={right.strict:.4f} "
                    f"category={right.category:.4f}{variety} "
                    f"unanswered={right.unanswered}/{right.lines} {kinds} "
                    f"${run.dollars * 1000:.2f}/1000 calls={run.calls:.2f} "
                    f"tokens={run.output_tokens:.0f} {run.median_seconds:.1f}s",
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
    for name in list(scored[options.model])[1:]:
        gains: list[tuple[float, float]] = []
        costs: list[float] = []
        for spec, runs in scored.items():
            before, after = runs["baseline"], runs[name]
            gains.append(gain([run.accuracy for run in before], [run.accuracy for run in after]))
            costs.append(fmean(r.dollars for r in after) / fmean(r.dollars for r in before))
            print(
                f"{spec:22} {name:9} strict {gains[-1][0]:+.4f}, spread between repeats "
                f"{gains[-1][1]:.4f}, cost x{costs[-1]:.2f}"
            )
        kept = worth_keeping(gains[0], gains[1], costs[0])
        print(f"{name}: {'better, keep it' if kept else 'not better, keep today'}")


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Offline DSPy optimizer for the instructions that identify receipt lines."
    )
    parser.add_argument(
        "--test", nargs="+", required=True, help="Corpus receipts the optimizer never sees."
    )
    parser.add_argument("--candidate", type=Path, help="Score this text on the test receipts.")
    parser.add_argument(
        "--bench", nargs="+", metavar="MODEL", help="Only score today's prompt with these models."
    )
    parser.add_argument("--source", type=Path, help="With --candidate: also score this source.")
    parser.add_argument(
        "--free-source", action="store_true", help="Let Flex change the program's structure too."
    )
    parser.add_argument(
        "--cost-weight", type=float, default=0.1, help="Share of a score that is for cost."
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
    if options.candidate is not None and options.model == options.check_model:
        parser.error("--check-model has to be another model than --model")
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
    if options.bench:
        bench(test, view, options)
        return
    if options.candidate is not None:
        compare(test, view, options)
        return
    best = optimize(require_dspy(), IdentifyTask(view), train, val, options)
    (options.save / ("module_src.py" if options.free_source else "prompt.txt")).write_text(
        best + "\n"
    )
    print(f"\n--- best ---\n\n{best}")


if __name__ == "__main__":
    main()
