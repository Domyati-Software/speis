"""From backend run:

  uv run --group dspy python -m scripts.optimize_prompt --dry-run
  uv run --group dspy python -m scripts.optimize_prompt --include-extended --flex \\
    --token-weight 0.1 --target-output-tokens 600 --max-calls 45 --threads 2

Offline DSPy instruction and `dspy.Flex` optimizer for `PROMPT` in `speis.receipts.model_read`.
Supports local subscription CLIs (`claude/<model>`, `agy/<model>`) as well as standard DSPy API
model IDs (`gemini/...`, `anthropic/...`).
"""

from __future__ import annotations

import argparse
import base64
import json
from collections.abc import Sequence
from pathlib import Path
from typing import Any

from scripts.add_receipt import CORPUS
from scripts.dspy_opt.cli_lms import (
    CLI_TIMEOUT_SECONDS,
    DEFAULT_MODEL,
    DEFAULT_REFLECTION_MODEL,
    make_lm,
)
from scripts.dspy_opt.scoring import (
    DEFAULT_TARGET_OUTPUT_TOKENS,
    DEFAULT_TOKEN_WEIGHT,
    EvalSummary,
    ReceiptCase,
    ReceiptScore,
    answer_from_prediction,
    extended_corpus_path,
    load_photo_cases,
    score_receipt,
    stratified_split,
)
from speis.receipts.model_read import IMAGES, PROMPT, STORES, answered_or_none
from speis.receipts.photo import Photo, for_models


def _require_dspy() -> Any:
    try:
        import dspy  # pyright: ignore[reportMissingImports]
    except ImportError as error:
        raise SystemExit(
            "dspy is not installed. Run with: uv run --group dspy python -m scripts.optimize_prompt"
        ) from error
    return dspy


def _extract_output_tokens(usage_map: dict[str, dict[str, Any]]) -> int | None:
    if not usage_map:
        return None
    total = 0
    found = False
    for counts in usage_map.values():
        val = counts.get("completion_tokens")
        if isinstance(val, int):
            total += val
            found = True
    return total if found else None


def _run_with_token_tracking(
    dspy: Any,
    callable_module: Any,
    cache_key: tuple[str, tuple[str, ...]],
    token_cache: dict[tuple[str, tuple[str, ...]], int],
    **inputs: Any,
) -> Any:
    with dspy.track_usage() as tracker:
        pred = callable_module(**inputs)
    out_tok = _extract_output_tokens(tracker.get_total_tokens())
    if out_tok is not None:
        token_cache[cache_key] = out_tok
    else:
        out_tok = token_cache.get(cache_key)
    pred.output_tokens = out_tok
    return pred


def build_reader(
    dspy: Any,
    instructions: str,
    token_cache: dict[tuple[str, tuple[str, ...]], int] | None = None,
) -> Any:
    from pydantic import BaseModel, Field

    class PredictedReceipt(BaseModel):
        r: bool = Field(description="True for a shop receipt, false otherwise.")
        s: str = Field(description=f"Store key, one of: {', '.join(STORES)}")
        l: list[str] = Field(  # noqa: E741
            description="Lines formatted as '<name>|<units>|<unit_price_cents>'."
        )

    signature = dspy.make_signature(
        {
            "context": (str, dspy.InputField(desc="What kind of receipt input this is.")),
            "images": (
                list[dspy.Image],
                dspy.InputField(desc="Receipt photo or store app screenshots in order."),
            ),
            "receipt": (PredictedReceipt, dspy.OutputField(desc="Compact receipt JSON.")),
        },
        instructions=instructions,
        signature_name="ReadReceipt",
    )
    shared_cache = token_cache if token_cache is not None else {}

    class ReceiptReader(dspy.Module):
        def __init__(self) -> None:
            super().__init__()
            self.predict = dspy.Predict(signature)

        def forward(self, context: str, images: list[Any]) -> Any:
            key = (
                self.predict.signature.instructions,
                tuple(str(getattr(img, "url", ""))[:64] for img in images),
            )
            return _run_with_token_tracking(
                dspy, self.predict, key, shared_cache, context=context, images=images
            )

    return ReceiptReader()


def build_flex_reader(
    dspy: Any,
    instructions: str,
    max_predictor_calls: int = 2,
    token_cache: dict[tuple[str, tuple[str, ...]], int] | None = None,
) -> Any:
    flex_instructions = (
        f"{instructions}\n"
        f"Return a JSON object with keys r (bool), s (one of {', '.join(STORES)}), "
        "and l (list of '<name>|<units>|<unit_price_cents>' strings)."
    )
    signature = dspy.make_signature(
        {
            "context": (str, dspy.InputField(desc="What kind of receipt input this is.")),
            "images": (
                list[dspy.Image],
                dspy.InputField(desc="Receipt photo or store app screenshots in order."),
            ),
            "receipt_json": (
                str,
                dspy.OutputField(desc="Compact JSON string matching {r, s, l}."),
            ),
        },
        instructions=flex_instructions,
        signature_name="ReadReceipt",
    )
    shared_cache = token_cache if token_cache is not None else {}

    class FlexReceiptReader(dspy.Module):
        def __init__(self) -> None:
            super().__init__()
            self.flex = dspy.Flex(signature, max_predictor_calls=max_predictor_calls)

        def forward(self, context: str, images: list[Any]) -> Any:
            key = (
                self.flex.module_src,
                tuple(str(getattr(img, "url", ""))[:64] for img in images),
            )
            return _run_with_token_tracking(
                dspy, self.flex, key, shared_cache, context=context, images=images
            )

    return FlexReceiptReader()


def _to_examples(dspy: Any, cases: Sequence[ReceiptCase]) -> list[Any]:
    def to_image(path: Path) -> Any:
        prepared = for_models(Photo.checked(path.read_bytes()))
        encoded = base64.b64encode(prepared.content).decode()
        return dspy.Image(f"data:{prepared.media_type};base64,{encoded}")

    return [
        dspy.Example(
            context=IMAGES,
            images=[to_image(path) for path in case.image_paths],
            expected_rows=case.expected_rows,
            receipt_name=case.name,
        ).with_inputs("context", "images")
        for case in cases
    ]


def score_prediction(
    gold: Any,
    pred: Any,
    *,
    token_weight: float = DEFAULT_TOKEN_WEIGHT,
    target_output_tokens: int = DEFAULT_TARGET_OUTPUT_TOKENS,
) -> ReceiptScore:
    raw_receipt = getattr(pred, "receipt", None)
    if raw_receipt is None:
        raw_receipt = getattr(pred, "receipt_json", None)
    answer = answer_from_prediction(raw_receipt)
    receipt = answered_or_none(answer) if answer is not None else None
    out_tok = getattr(pred, "output_tokens", None)
    return score_receipt(
        gold.expected_rows,
        receipt,
        getattr(gold, "receipt_name", ""),
        output_tokens=out_tok if isinstance(out_tok, int) else None,
        token_weight=token_weight,
        target_output_tokens=target_output_tokens,
    )


def evaluate_reader(
    dspy: Any,
    reader: Any,
    examples: Sequence[Any],
    *,
    token_weight: float = DEFAULT_TOKEN_WEIGHT,
    target_output_tokens: int = DEFAULT_TARGET_OUTPUT_TOKENS,
) -> EvalSummary:
    scores: list[ReceiptScore] = []
    with dspy.track_usage() as tracker:
        for example in examples:
            try:
                pred = reader(context=example.context, images=example.images)
            except Exception as error:
                expected = example.expected_rows
                scores.append(
                    ReceiptScore(
                        0.0,
                        0.0,
                        len(expected),
                        0,
                        0,
                        0,
                        tuple(f"{r.name} x{r.units}" for r in expected),
                        (),
                        (),
                        f"[{example.receipt_name}] Model call failed: {error}",
                    )
                )
                continue
            scores.append(
                score_prediction(
                    example,
                    pred,
                    token_weight=token_weight,
                    target_output_tokens=target_output_tokens,
                )
            )
    mean_score = sum(s.score for s in scores) / len(scores) if scores else 0.0
    mean_accuracy = sum(s.accuracy for s in scores) / len(scores) if scores else 0.0
    return EvalSummary(
        mean_score=mean_score,
        mean_accuracy=mean_accuracy,
        expected_rows=sum(s.expected_count for s in scores),
        matched_rows=sum(s.matched_rows for s in scores),
        matched_units=sum(s.matched_units for s in scores),
        extra_rows=sum(s.extra_rows for s in scores),
        cases=len(scores),
        output_tokens=sum(s.output_tokens or 0 for s in scores),
        tokens=tracker.get_total_tokens(),
    )


def _format_tokens(tokens: dict[str, dict[str, int]]) -> str:
    if not tokens:
        return "n/a"
    parts = []
    for model, counts in tokens.items():
        total = counts.get("total_tokens", sum(v for v in counts.values() if isinstance(v, int)))
        prompt = counts.get("prompt_tokens", 0)
        completion = counts.get("completion_tokens", 0)
        parts.append(f"{model}: {total} (in={prompt}, out={completion})")
    return "; ".join(parts)


def _print_summary(label: str, summary: EvalSummary) -> None:
    mean_out = summary.output_tokens / summary.cases if summary.cases else 0.0
    print(
        f"{label:12} score={summary.mean_score:.4f}  acc={summary.mean_accuracy:.4f}  "
        f"rows={summary.matched_rows}/{summary.expected_rows}  "
        f"units={summary.matched_units}/{summary.expected_rows}  "
        f"extra={summary.extra_rows}  "
        f"out_tok={summary.output_tokens} ({mean_out:.0f}/img)  "
        f"tokens={_format_tokens(summary.tokens)}"
    )


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Offline DSPy instruction and Flex optimizer for Speis receipt reading."
    )
    parser.add_argument(
        "--corpus",
        type=Path,
        action="append",
        help=f"Folder of receipt folders (repeatable; default: {CORPUS}).",
    )
    parser.add_argument(
        "--include-extended",
        action="store_true",
        help="Include approved private extended receipts (SPEIS_EXTENDED_CORPUS or local eval).",
    )
    parser.add_argument("--only", nargs="*", help="Limit to specific corpus folder names.")
    parser.add_argument(
        "--val-fraction", type=float, default=0.3, help="Held-out validation share."
    )
    parser.add_argument("--seed", type=int, default=0, help="Split and optimizer random seed.")
    parser.add_argument(
        "--token-weight",
        type=float,
        default=DEFAULT_TOKEN_WEIGHT,
        help="Weight in [0, 1) for penalizing output tokens above --target-output-tokens.",
    )
    parser.add_argument(
        "--target-output-tokens",
        type=int,
        default=DEFAULT_TARGET_OUTPUT_TOKENS,
        help=f"Output-token target per receipt (default: {DEFAULT_TARGET_OUTPUT_TOKENS}).",
    )
    parser.add_argument(
        "--flex",
        action="store_true",
        help="Use dspy.Flex so GEPA can rewrite Python + DSPy module structure (requires Deno).",
    )
    parser.add_argument(
        "--max-predictor-calls",
        type=int,
        default=2,
        help="Max LM calls per receipt when --flex is enabled (default: 2).",
    )
    parser.add_argument(
        "--optimizer",
        choices=["gepa", "mipro"],
        default="gepa",
        help="Instruction-only optimizer to run.",
    )
    parser.add_argument(
        "--budget",
        choices=["light", "medium", "heavy"],
        default="light",
        help="Optimizer auto budget (ignored when --max-calls is set for GEPA).",
    )
    parser.add_argument("--max-calls", type=int, help="Hard cap on GEPA metric calls.")
    parser.add_argument("--threads", type=int, default=2, help="Parallel evaluation threads.")
    parser.add_argument(
        "--model",
        default=DEFAULT_MODEL,
        help=f"Task LM (default: {DEFAULT_MODEL}; claude/<m>, agy/<m>, or provider/model).",
    )
    parser.add_argument(
        "--reflection-model",
        default=DEFAULT_REFLECTION_MODEL,
        help=f"Reflection/prompt LM (default: {DEFAULT_REFLECTION_MODEL}).",
    )
    parser.add_argument(
        "--timeout",
        type=int,
        default=CLI_TIMEOUT_SECONDS,
        help="Per-call timeout in seconds for local CLI invocations.",
    )
    parser.add_argument("--save", type=Path, help="Directory to save compiled program and prompt.")
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Load corpus, print train/val split, and verify DSPy signature without API calls.",
    )
    return parser.parse_args(argv)


def _compile(
    dspy: Any,
    baseline: Any,
    options: argparse.Namespace,
    task_lm: Any,
    reflection_lm: Any,
    train_examples: list[Any],
    val_examples: list[Any],
    score_kwargs: dict[str, Any],
) -> Any:
    if options.optimizer == "gepa":

        def gepa_metric(
            gold: Any,
            pred: Any,
            trace: Any = None,
            pred_name: str | None = None,
            pred_trace: Any = None,
            program_trace: Any = None,
        ) -> Any:
            result = score_prediction(gold, pred, **score_kwargs)
            return dspy.Prediction(score=result.score, feedback=result.feedback)

        gepa_kwargs: dict[str, Any] = {
            "metric": gepa_metric,
            "reflection_lm": reflection_lm,
            "num_threads": options.threads,
            "seed": options.seed,
        }
        if options.max_calls is not None:
            gepa_kwargs["max_metric_calls"] = options.max_calls
        else:
            gepa_kwargs["auto"] = options.budget
        return dspy.GEPA(**gepa_kwargs).compile(
            baseline, trainset=train_examples, valset=val_examples
        )

    def scalar_metric(gold: Any, pred: Any, trace: Any = None) -> float:
        return score_prediction(gold, pred, **score_kwargs).score

    return dspy.MIPROv2(
        metric=scalar_metric,
        prompt_model=reflection_lm,
        task_model=task_lm,
        auto=options.budget,
        max_bootstrapped_demos=0,
        max_labeled_demos=0,
        num_threads=options.threads,
        seed=options.seed,
    ).compile(
        baseline,
        trainset=train_examples,
        valset=val_examples,
        max_bootstrapped_demos=0,
        max_labeled_demos=0,
    )


def main(argv: Sequence[str] | None = None) -> None:
    options = parse_args(argv)
    if not 0.0 <= options.token_weight < 1.0:
        raise SystemExit("--token-weight must be in [0.0, 1.0).")
    if options.flex and options.optimizer != "gepa":
        raise SystemExit("--flex requires --optimizer gepa.")
    corpora = list(options.corpus) if options.corpus else [CORPUS]
    if options.include_extended:
        corpora.append(extended_corpus_path())

    cases = load_photo_cases(corpora, options.only)
    if len(cases) < 2:
        raise SystemExit(f"Need at least 2 photo receipts in {corpora}, found {len(cases)}.")
    train_cases, val_cases = stratified_split(cases, options.val_fraction, options.seed)

    print(f"Loaded {len(cases)} photo receipts -> train={len(train_cases)}, val={len(val_cases)}")
    print("  train:", ", ".join(c.name for c in train_cases))
    print("  val:  ", ", ".join(c.name for c in val_cases))

    dspy = _require_dspy()
    token_cache: dict[tuple[str, tuple[str, ...]], int] = {}
    baseline = (
        build_flex_reader(dspy, PROMPT, options.max_predictor_calls, token_cache)
        if options.flex
        else build_reader(dspy, PROMPT, token_cache)
    )

    if options.dry_run:
        sample = _to_examples(dspy, val_cases[:1])
        artifact = (
            f"flex module_src ({len(baseline.flex.module_src)} chars)"
            if options.flex
            else f"baseline instruction ({len(baseline.predict.signature.instructions)} chars)"
        )
        print(
            f"Dry run OK: model={options.model}, reflection={options.reflection_model}, "
            f"flex={options.flex}, token_weight={options.token_weight}, "
            f"target_out={options.target_output_tokens}, "
            f"encoded {len(sample[0].images)} image(s) for {sample[0].receipt_name}, {artifact}."
        )
        return

    task_lm = make_lm(
        dspy, options.model, timeout=options.timeout, cache=(options.token_weight == 0.0)
    )
    reflection_lm = make_lm(dspy, options.reflection_model, timeout=options.timeout, cache=True)
    train_examples = _to_examples(dspy, train_cases)
    val_examples = _to_examples(dspy, val_cases)
    score_kwargs = {
        "token_weight": options.token_weight,
        "target_output_tokens": options.target_output_tokens,
    }

    with dspy.context(lm=task_lm, adapter=dspy.JSONAdapter()):
        baseline_summary = evaluate_reader(dspy, baseline, val_examples, **score_kwargs)
        _print_summary("baseline", baseline_summary)
        optimized = _compile(
            dspy,
            baseline,
            options,
            task_lm,
            reflection_lm,
            train_examples,
            val_examples,
            score_kwargs,
        )
        optimized_summary = evaluate_reader(dspy, optimized, val_examples, **score_kwargs)
        _print_summary("optimized", optimized_summary)

    if options.flex:
        artifact_name, artifact_text = "module_src.py", optimized.flex.module_src
        print("\n--- Optimized Flex module_src ---\n")
    else:
        artifact_name, artifact_text = "prompt.txt", optimized.predict.signature.instructions
        print("\n--- Optimized PROMPT ---\n")
    print(artifact_text)

    if options.save:
        options.save.mkdir(parents=True, exist_ok=True)
        optimized.save(str(options.save / "program.json"))
        (options.save / artifact_name).write_text(artifact_text + "\n")
        report = {
            "model": options.model,
            "reflection_model": options.reflection_model,
            "optimizer": options.optimizer,
            "flex": options.flex,
            "seed": options.seed,
            "token_weight": options.token_weight,
            "target_output_tokens": options.target_output_tokens,
            "corpora": [str(p) for p in corpora],
            "train": [c.name for c in train_cases],
            "val": [c.name for c in val_cases],
            "baseline": baseline_summary.__dict__,
            "optimized": optimized_summary.__dict__,
        }
        (options.save / "report.json").write_text(json.dumps(report, indent=2) + "\n")
        print(f"\nSaved program, {artifact_name}, and report to {options.save}")


if __name__ == "__main__":
    main()
