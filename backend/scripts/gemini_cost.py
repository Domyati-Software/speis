"""From backend run 'GEMINI_API_KEY=... uv run python -m scripts.gemini_cost'.

Sends every photo receipt in the corpus to Gemini once and prints, per receipt, the tokens Gemini
billed, the cost at the given prices, the latency, and how many expected rows it read with the
right name and units. Prices are USD per million tokens; check the current pricing page.
"""

import argparse
import asyncio
import json
import os
import re
from difflib import SequenceMatcher
from pathlib import Path
from statistics import median
from time import perf_counter

import httpx
import msgspec

from loadtest.payloads import text_to_pdf
from speis.receipts.gemini import GeminiRead, read_with_gemini, retryable
from speis.receipts.lines import ReceiptLine, receipt_text
from speis.receipts.model_read import Pdf, Sent
from speis.receipts.photo import Photo, photo_text

SIMILAR = 0.75
CORPUS = Path(__file__).resolve().parents[1] / "tests" / "receipts" / "corpus"


def photo_receipts(root: Path = CORPUS) -> list[Path]:
    return sorted(p for p in root.iterdir() if p.is_dir() and (p / "1.jpg").exists())


def pdf_receipts() -> list[Path]:
    return sorted(p for p in CORPUS.iterdir() if p.is_dir() and (p / "receipt.txt").exists())


def receipt_pdf(receipt: Path) -> Pdf:
    """A PDF with the receipt's text layer, as the load test builds it. The corpus keeps only
    a PDF's text: the repository is public."""
    return Pdf(text_to_pdf((receipt / "receipt.txt").read_text().splitlines()))


def images(receipt: Path) -> list[bytes]:
    paths = sorted((p for p in receipt.iterdir() if p.stem.isdigit()), key=lambda p: int(p.stem))
    return [path.read_bytes() for path in paths]


def comparable(name: str) -> str:
    """A name without a leading article number, as Aldi prints and the parsers drop."""
    return re.sub(r"^\d{4,}\s+", "", receipt_text(name))


def similarity(want: str, got: str) -> float:
    return 1.0 if got.startswith(want) else SequenceMatcher(None, want, got).ratio()


def score(expected: list[dict], got: list[ReceiptLine]) -> tuple[int, int]:
    """Expected rows that Gemini read, and of those the ones with the right units. A row counts
    as read when one of Gemini's lines, each used once, is at least SIMILAR to it or starts
    with it, as an EDEKA department line does with `BED / PREPACK` after it: the parsers
    spell some names their own way, such as BILLA's `CV` as `CLEVER`, and the corpus keeps our
    OCR's misreadings, such as `K1.` for `Kl.`."""
    left = list(got)
    names = units = 0
    for row in expected:
        want = comparable(row["name"])
        ratio, best = max(
            ((similarity(want, comparable(line.name)), line) for line in left),
            key=lambda pair: pair[0],
            default=(0.0, None),
        )
        if best is not None and ratio >= SIMILAR:
            left.remove(best)
            names += 1
            units += best.units == row["units"]
    return names, units


async def patient_read(
    client: httpx.AsyncClient, key: str, options: argparse.Namespace, sent: Sent
) -> tuple[GeminiRead, float]:
    """Gemini's read and the seconds the successful call took. The free tier allows 5 calls a
    minute and the model is often overloaded, so a 429 or 5xx waits and tries again."""
    for wait in (15, 30, 60, 60, 60):
        start = perf_counter()
        try:
            read = await read_with_gemini(
                client, key, options.model, sent, options.thinking, options.resolution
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
    args.add_argument("--model", default="gemini-4-hydrogen")
    args.add_argument("--thinking", default="low", choices=["minimal", "low", "medium", "high"])
    args.add_argument("--resolution", default="high", choices=["low", "medium", "high"])
    args.add_argument("--input-price", type=float, required=True, help="USD per 1M input tokens")
    args.add_argument("--output-price", type=float, required=True, help="USD per 1M output tokens")
    args.add_argument("--only", nargs="*", help="corpus folder names")
    args.add_argument("--save", type=Path, help="folder to write each answer to")
    args.add_argument("--corpus", type=Path, default=CORPUS, help="folder of receipt folders")
    args.add_argument("--pdf", action="store_true", help="the PDF receipts, sent as PDFs")
    args.add_argument(
        "--from-ocr", action="store_true", help="send the text our OCR reads, not the images"
    )
    options = args.parse_args()
    key = os.environ["GEMINI_API_KEY"]

    corpus = pdf_receipts() if options.pdf else photo_receipts(options.corpus)
    receipts = [r for r in corpus if not options.only or r.name in options.only]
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
        for receipt in receipts:
            pictures = [] if options.pdf else images(receipt)
            sent: Sent = receipt_pdf(receipt) if options.pdf else list(map(Photo.checked, pictures))
            if options.from_ocr:
                start = perf_counter()
                sent = await asyncio.to_thread(photo_text, pictures)
                print(f"  OCR {perf_counter() - start:.1f} s, {len(sent)} characters", flush=True)
            try:
                read, took = await patient_read(client, key, options, sent)
            except httpx.HTTPStatusError as error:
                print(f"{receipt.name:22}{len(pictures):4}  failed: {error.response.text[:300]}")
                continue
            except (httpx.HTTPError, ValueError, TimeoutError) as error:
                print(f"{receipt.name:22}{len(pictures):4}  failed: {error!r}")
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
            names, right_units = score(rows, read.receipt.lines)
            costs.append(usd)
            seconds.append(took)
            totals = [totals[0] + len(rows), totals[1] + names, totals[2] + right_units]
            print(
                f"{receipt.name:22}{len(pictures):4}{u.prompt_tokens:8}{u.image_tokens:8}"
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
