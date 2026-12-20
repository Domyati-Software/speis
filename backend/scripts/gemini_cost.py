"""From backend run 'GEMINI_API_KEY=... uv run python -m scripts.gemini_cost'.

Sends every photo receipt in the corpus to Gemini once and prints, per receipt, the tokens Gemini
billed, the cost at the given prices, the latency, and how many expected rows it read with the
right name and units. Prices are USD per million tokens; check the current pricing page.
"""

import argparse
import asyncio
import json
import os
from statistics import median
from time import perf_counter

import httpx
import msgspec

from scripts.receipt_benchmark import (
    Pdf,
    Sent,
    add_inputs,
    photos,
    prepare,
    prompt_for,
    receipts,
    score,
)
from speis.receipts.gemini import (
    MODEL,
    THINKING,
    GeminiRead,
    Parts,
    image_parts,
    inline_data,
    read_with_gemini,
    retryable,
)


def parts_for(sent: Sent) -> Parts:
    if isinstance(sent, list):
        return image_parts(photos(sent))
    parts: Parts = []
    if isinstance(sent, Pdf):
        parts.append(inline_data(sent.content, "application/pdf"))
    parts.append({"text": prompt_for(sent)})
    return parts


async def patient_read(
    client: httpx.AsyncClient, key: str, options: argparse.Namespace, sent: Sent
) -> tuple[GeminiRead, float]:
    """Gemini's read and the seconds the successful call took. The free tier allows 5 calls a
    minute and the model is often overloaded, so a 429 or 5xx waits and tries again."""
    parts = parts_for(sent)
    for wait in (15, 30, 60, 60, 60):
        start = perf_counter()
        try:
            read = await read_with_gemini(
                client, key, options.model, parts, options.thinking, options.resolution
            )
        except httpx.HTTPStatusError as error:
            status = error.response.status_code
            if not retryable(status):
                raise
            print(f"  {status}, waiting {wait} s", flush=True)
            await asyncio.sleep(wait)
            continue
        return read, perf_counter() - start
    raise TimeoutError("Gemini kept refusing")


async def main() -> None:
    args = argparse.ArgumentParser()
    args.add_argument("--model", default=MODEL)
    args.add_argument("--thinking", default=THINKING, choices=["minimal", "low", "medium", "high"])
    args.add_argument("--resolution", default="high", choices=["low", "medium", "high"])
    args.add_argument("--input-price", type=float, required=True, help="USD per 1M input tokens")
    args.add_argument("--output-price", type=float, required=True, help="USD per 1M output tokens")
    add_inputs(args)
    options = args.parse_args()
    key = os.environ["GEMINI_API_KEY"]

    costs, seconds, totals = [], [], [0, 0, 0]
    sending = (
        "PDF"
        if options.pdf
        else "OCR text"
        if options.from_ocr
        else f"images at resolution={options.resolution}"
    )
    print(f"{options.model} thinking={options.thinking}, {sending}")
    print("receipt               imgs  in_tok img_tok out_tok think   USD     s  rows  units")
    async with httpx.AsyncClient(timeout=120) as client:
        for receipt in receipts(options):
            sent, count = await prepare(receipt, options)
            try:
                read, took = await patient_read(client, key, options, sent)
            except httpx.HTTPStatusError as error:
                print(f"{receipt.name:22}{count:4}  failed: {error.response.text[:300]}")
                continue
            except (httpx.HTTPError, ValueError, TimeoutError) as error:
                print(f"{receipt.name:22}{count:4}  failed: {error!r}")
                continue
            if options.save:
                options.save.mkdir(parents=True, exist_ok=True)
                (options.save / f"{receipt.name}.json").write_bytes(
                    msgspec.json.format(msgspec.json.encode(read), indent=2)
                )
            u = read.usage
            usd = (
                u.prompt_tokens * options.input_price
                + (u.output_tokens + u.thinking_tokens) * options.output_price
            ) / 1e6
            rows = json.loads((receipt / "expected.json").read_text())["rows"]
            names, right_units = score(rows, read.receipt.lines if read.receipt else [])
            costs.append(usd)
            seconds.append(took)
            totals = [totals[0] + len(rows), totals[1] + names, totals[2] + right_units]
            print(
                f"{receipt.name:22}{count:4}{u.prompt_tokens:8}{u.image_tokens:8}"
                f"{u.output_tokens:8}{u.thinking_tokens:6}{usd:8.5f}{took:6.1f}"
                f"{names:4}/{len(rows):<3}{right_units:4}"
            )
    if costs:
        print(
            f"\n{len(costs)} receipts: median {median(costs):.5f} USD, max {max(costs):.5f}, "
            f"per 1000 receipts {1000 * sum(costs) / len(costs):.2f} USD; "
            f"median {median(seconds):.1f} s\n"
            f"rows read by name {totals[1]}/{totals[0]}, with right units {totals[2]}/{totals[0]}"
        )


if __name__ == "__main__":
    asyncio.run(main())
