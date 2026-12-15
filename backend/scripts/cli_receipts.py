"""From backend run 'uv run python -m scripts.cli_receipts --cli claude' or '--cli codex'.

Reads every photo receipt in the corpus with a cheap Claude or OpenAI model through the local
`claude` or `codex` CLI, with the prompt and JSON schema that `receipts/gemini.py` sends Gemini,
and scores the answers like `scripts.gemini_cost`. Claude reports its cost at list prices. Codex
reports tokens only, and its agent instructions add input tokens that an API call would not have,
so the script measures them once with an empty prompt and subtracts them.
"""

import argparse
import asyncio
import base64
import json
import tempfile
from dataclasses import dataclass
from pathlib import Path
from statistics import median
from time import perf_counter

import msgspec

from scripts.gemini_cost import CORPUS, images, pdf_receipts, photo_receipts, receipt_pdf, score
from speis.receipts.model_read import (
    IMAGES,
    OCR_TEXT,
    PDF,
    PROMPT,
    SCHEMA,
    Answer,
    Pdf,
    answered_receipt,
)
from speis.receipts.photo import photo_text

SYSTEM = "You read supermarket receipts and answer only with the requested JSON."


@dataclass
class Run:
    answer: Answer
    seconds: float
    input_tokens: int
    output_tokens: int
    usd: float | None


def image_paths(receipt: Path) -> list[Path]:
    paths = (p for p in receipt.iterdir() if p.stem.isdigit())
    return sorted(paths, key=lambda p: int(p.stem))


type CliSent = list[Path] | str | Pdf


def prompt_for(sent: CliSent) -> str:
    if isinstance(sent, str):
        return f"{OCR_TEXT}\n{sent}\n\n{PROMPT}"
    return f"{PDF}\n{PROMPT}" if isinstance(sent, Pdf) else f"{IMAGES}\n{PROMPT}"


async def run(command: list[str], stdin: bytes | None = None, cwd: Path | None = None) -> bytes:
    process = await asyncio.create_subprocess_exec(
        *command,
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        cwd=cwd,
    )
    out, err = await process.communicate(stdin)
    if process.returncode:
        raise RuntimeError(err.decode()[-500:] or out.decode()[-500:])
    return out


async def ask_claude(options: argparse.Namespace, sent: CliSent) -> Run:
    content: list[dict] = [
        {
            "type": "image",
            "source": {
                "type": "base64",
                "media_type": "image/jpeg",
                "data": base64.b64encode(path.read_bytes()).decode(),
            },
        }
        for path in (sent if isinstance(sent, list) else [])
    ]
    if isinstance(sent, Pdf):
        data = base64.b64encode(sent.content).decode()
        content.append(
            {
                "type": "document",
                "source": {"type": "base64", "media_type": "application/pdf", "data": data},
            }
        )
    content.append({"type": "text", "text": prompt_for(sent)})
    message = {"type": "user", "message": {"role": "user", "content": content}}
    command = [
        "claude", "-p", "--model", options.model, "--tools", "", "--setting-sources", "",
        "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence",
        "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
        "--json-schema", json.dumps(SCHEMA), "--system-prompt", SYSTEM,
    ]  # fmt: skip
    if options.effort:
        command += ["--effort", options.effort]
    start = perf_counter()
    out = await run(command, json.dumps(message).encode() + b"\n")
    took = perf_counter() - start
    result = next(e for e in map(json.loads, out.splitlines()) if e.get("type") == "result")
    if result.get("is_error") or not result.get("structured_output"):
        raise RuntimeError(str(result.get("result"))[:500])
    (usage,) = result["modelUsage"].values()
    return Run(
        msgspec.convert(result["structured_output"], Answer),
        took,
        usage["inputTokens"] + usage["cacheCreationInputTokens"] + usage["cacheReadInputTokens"],
        usage["outputTokens"],
        usage["costUSD"],
    )


async def ask_codex(options: argparse.Namespace, sent: CliSent, overhead: int) -> Run:
    if isinstance(sent, Pdf):
        raise ValueError("codex exec takes images only, no PDF")
    with tempfile.TemporaryDirectory() as folder:
        work = Path(folder)
        (work / "schema.json").write_text(json.dumps(SCHEMA))
        command = [
            "codex", "exec", "--ephemeral", "--skip-git-repo-check", "-s", "read-only",
            "-m", options.model, "-c", f'model_reasoning_effort="{options.effort or "low"}"',
            "--output-schema", "schema.json", "-o", "answer.json", "--json",
        ]  # fmt: skip
        for path in sent if isinstance(sent, list) else []:
            command += ["-i", str(path)]
        start = perf_counter()
        out = await run([*command, "--", prompt_for(sent)], cwd=work)
        took = perf_counter() - start
        answer = msgspec.json.decode((work / "answer.json").read_bytes(), type=Answer)
    usage = next(
        e["usage"] for e in map(json.loads, out.splitlines()) if e.get("type") == "turn.completed"
    )
    tokens_in, tokens_out = usage["input_tokens"] - overhead, usage["output_tokens"]
    usd = None
    if options.input_price is not None and options.output_price is not None:
        usd = (tokens_in * options.input_price + tokens_out * options.output_price) / 1e6
    return Run(answer, took, tokens_in, tokens_out, usd)


async def codex_overhead(options: argparse.Namespace) -> int:
    """Input tokens that Codex sends for an empty task: its agent instructions."""
    with tempfile.TemporaryDirectory() as folder:
        out = await run(
            ["codex", "exec", "--ephemeral", "--skip-git-repo-check", "-s", "read-only",
             "-m", options.model, "-c", 'model_reasoning_effort="low"', "--json", "Reply OK."],
            cwd=Path(folder),
        )  # fmt: skip
    return next(
        e["usage"]["input_tokens"]
        for e in map(json.loads, out.splitlines())
        if e.get("type") == "turn.completed"
    )


async def main() -> None:
    args = argparse.ArgumentParser()
    args.add_argument("--cli", choices=["claude", "codex"], required=True)
    args.add_argument("--model", help="default haiku for claude, gpt-6-luna for codex")
    args.add_argument("--effort", help="reasoning effort; codex defaults to low")
    args.add_argument("--only", nargs="*", help="corpus folder names")
    args.add_argument("--corpus", type=Path, default=CORPUS, help="folder of receipt folders")
    args.add_argument("--pdf", action="store_true", help="the PDF receipts, sent as PDFs")
    args.add_argument("--from-ocr", action="store_true", help="send our OCR's text, not images")
    args.add_argument("--save", type=Path, help="folder to write each answer to")
    args.add_argument("--parallel", type=int, default=4)
    args.add_argument("--input-price", type=float, help="codex: USD per 1M input tokens")
    args.add_argument("--output-price", type=float, help="codex: USD per 1M output tokens")
    options = args.parse_args()
    options.model = options.model or ("haiku" if options.cli == "claude" else "gpt-6-luna")

    overhead = await codex_overhead(options) if options.cli == "codex" else 0
    sending = "PDF" if options.pdf else "OCR text" if options.from_ocr else "images"
    print(f"{options.cli} {options.model} effort={options.effort or 'default'}, {sending}")
    if overhead:
        print(f"codex instructions: {overhead} input tokens, subtracted below")
    corpus = pdf_receipts() if options.pdf else photo_receipts(options.corpus)
    receipts = [r for r in corpus if not options.only or r.name in options.only]
    limit = asyncio.Semaphore(options.parallel)

    async def one(receipt: Path) -> tuple[Path, Run | Exception]:
        async with limit:
            sent: CliSent = receipt_pdf(receipt) if options.pdf else image_paths(receipt)
            if options.from_ocr:
                sent = await asyncio.to_thread(photo_text, images(receipt))
            try:
                if options.cli == "claude":
                    return receipt, await ask_claude(options, sent)
                return receipt, await ask_codex(options, sent, overhead)
            except Exception as error:
                return receipt, error

    print("receipt               in_tok out_tok      USD     s  rows  units")
    results = await asyncio.gather(*map(one, receipts))
    costs, seconds, totals = [], [], [0, 0, 0]
    for receipt, outcome in results:
        if isinstance(outcome, Exception):
            print(f"{receipt.name:22}failed: {outcome}")
            continue
        rows = json.loads((receipt / "expected.json").read_text())["rows"]
        lines = answered_receipt(outcome.answer).lines
        names, right_units = score(rows, lines)
        totals = [totals[0] + len(rows), totals[1] + names, totals[2] + right_units]
        seconds.append(outcome.seconds)
        if outcome.usd is not None:
            costs.append(outcome.usd)
        if options.save:
            options.save.mkdir(parents=True, exist_ok=True)
            (options.save / f"{receipt.name}.json").write_bytes(
                msgspec.json.format(msgspec.json.encode(outcome.answer), indent=2)
            )
        usd = "       -" if outcome.usd is None else f"{outcome.usd:9.5f}"
        print(
            f"{receipt.name:22}{outcome.input_tokens:7}{outcome.output_tokens:8}{usd}"
            f"{outcome.seconds:6.1f}{names:4}/{len(rows):<3}{right_units:4}"
        )
    if not seconds:
        return
    print(
        f"\nrows read {totals[1]}/{totals[0]}, with right units {totals[2]}/{totals[0]}; "
        f"median {median(seconds):.1f} s"
        + (
            f"; median {median(costs):.5f} USD, per 1000 receipts "
            f"{1000 * sum(costs) / len(costs):.2f} USD"
            if costs
            else ""
        )
    )


if __name__ == "__main__":
    asyncio.run(main())
