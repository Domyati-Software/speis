"""From backend run 'uv run python -m scripts.evaluate_generic'.

PDF inputs are extracted text. Photo negatives render the same nine negative texts.
The secondary photo score accounts for article numbers recorded in the fixture item keys.
Time local OCR and line reconstruction per valid image, excluding stitching and parsing.
Set --ocr-dir to retain OCR text locally for inspecting rejected lines.
"""

import argparse
import json
import re
from collections import Counter
from dataclasses import dataclass, field
from math import ceil
from pathlib import Path
from statistics import median
from time import perf_counter
from unittest.mock import patch

from PIL import Image

from speis.receipts import photo as scanner
from speis.receipts.lines import NotAReceipt, NotGrocery, ReceiptLine, receipt_text
from speis.receipts.relevance import Channel
from speis.receipts.stores import read_other
from tests.receipt_image import photo

ROOT = Path(__file__).resolve().parents[1] / "tests" / "receipts"
ALDI_ARTICLE = re.compile(r"ALDI ([0-9]{6})")


def article_name(row: ReceiptLine, article_items: set[tuple[str, str]]) -> str:
    """Omit a printed article number when the fixture pairs it with the same item name."""
    name = receipt_text(row.name)
    first, separator, rest = name.partition(" ")
    if separator and (first, rest) in article_items:
        return rest
    rest, separator, last = name.rpartition(" ")
    return rest if separator and (last, rest) in article_items else name


@dataclass
class Score:
    valid: int = 0
    accepted: int = 0
    negatives: int = 0
    false_accepts: int = 0
    predicted: int = 0
    expected: int = 0
    matches: int = 0
    exact: int = 0
    article_matches: int = 0
    article_exact: int = 0
    failures: Counter[str] = field(default_factory=Counter)

    def evaluate(
        self,
        key: str,
        text: str,
        truth: list[ReceiptLine] | None,
        *,
        channel: Channel = "pdf",
        rows_boxes: list[list[scanner.Word]] | None = None,
    ) -> None:
        reason: str | None = None
        try:
            rows = read_other(text, channel, rows=rows_boxes, proven_only=channel == "pdf").lines
        except NotGrocery as error:
            rows = None
            reason = f"not grocery: {error.reason}"
        except NotAReceipt:
            rows = None
            reason = "unrecognized layout or total mismatch"
        if truth is None:
            self.negatives += 1
            self.false_accepts += rows is not None
            if rows is not None:
                print(f"{key}: false acceptance")
            return
        self.valid += 1
        self.accepted += rows is not None
        if rows is None:
            label = reason or "rejected"
            print(f"{key}: {label}")
            self.failures[label] += 1
            rows = []
        self.predicted += len(rows)
        self.expected += len(truth)
        names = Counter(receipt_text(r.name) for r in rows)
        wanted = Counter(receipt_text(r.name) for r in truth)
        self.matches += (names & wanted).total()
        # Pair duplicate names one-to-one, preferring equal quantities.
        pairs = Counter((receipt_text(r.name), r.units) for r in rows)
        wanted_pairs = Counter((receipt_text(r.name), r.units) for r in truth)
        self.exact += (pairs & wanted_pairs).total()

        article_items = {
            (match[1], receipt_text(row.name))
            for row in truth
            if (match := ALDI_ARTICLE.fullmatch(row.text or ""))
        }
        article_rows = [(article_name(row, article_items), row.units) for row in rows]
        article_names = Counter(name for name, _ in article_rows)
        article_pairs = Counter(article_rows)
        self.article_matches += (article_names & wanted).total()
        self.article_exact += (article_pairs & wanted_pairs).total()

    def report(self, *, article_numbers: bool = False) -> None:
        metrics = [
            ("accepted", self.accepted, self.valid),
            ("FAR", self.false_accepts, self.negatives),
            ("precision", self.matches, self.predicted),
            ("recall", self.matches, self.expected),
            ("F1", 2 * self.matches, self.predicted + self.expected),
            ("units", self.exact, self.matches),
        ]
        if article_numbers:
            metrics += [
                ("article-aware precision", self.article_matches, self.predicted),
                ("article-aware recall", self.article_matches, self.expected),
                ("article-aware F1", 2 * self.article_matches, self.predicted + self.expected),
                ("article-aware units", self.article_exact, self.article_matches),
            ]
        for label, n, d in metrics:
            rate = f"{100 * n / d:.2f}%" if d else "n/a"
            print(f"{label}: {n}/{d} ({rate})")
        print(dict(self.failures.most_common()))


def main(directory: Path | None) -> None:
    pdf, images = Score(), Score()
    times: list[float] = []
    per_page_ms: list[float] = []
    upright = scanner.upright
    page_lines = scanner.page_lines
    retry_photo = scanner.retry_photo
    ocr = scanner.ocr

    def timed(
        content: bytes, page_number: int
    ) -> tuple[list[scanner.Word], Image.Image, scanner.Frame]:
        start = perf_counter()
        page = upright(content, page_number)
        times.append((perf_counter() - start) * 1000)
        per_page_ms.append(0.0)
        return page

    def timed_lines(
        words: list[scanner.Word],
        height: int,
        *,
        cut_top: bool,
        cut_bottom: bool,
        image: Image.Image | None = None,
    ) -> list[scanner.PhotoLine]:
        start = perf_counter()
        lines = page_lines(words, height, cut_top=cut_top, cut_bottom=cut_bottom, image=image)
        per_page_ms[-1] += (perf_counter() - start) * 1000
        return lines

    def timed_retry_ocr(image: Image.Image) -> scanner.Read:
        start = perf_counter()
        result = ocr(image)
        times[-1] += (perf_counter() - start) * 1000
        return result

    def timed_retry(
        image: Image.Image,
        words: list[scanner.Word],
        page: list[scanner.PhotoLine],
        frame: scanner.Frame,
    ) -> list[scanner.PhotoLine]:
        with patch.object(scanner, "ocr", timed_retry_ocr):
            return retry_photo(image, words, page, frame)

    if directory:
        directory.mkdir(parents=True, exist_ok=True)
    for root in (ROOT / "generic/receipts", ROOT / "corpus"):
        for expected in sorted(root.glob("*/expected.json")):
            folder = expected.parent
            truth = [ReceiptLine(**row) for row in json.loads(expected.read_text())["rows"]]
            source = folder / "receipt.txt"
            if source.exists():
                raw = source.read_text()
                pdf.evaluate(f"PDF/{folder.name}", raw, truth)
                if folder != ROOT / "generic/receipts/lidl":
                    continue
                pages = [photo(raw)]
            else:
                paths = (p for p in folder.iterdir() if p.stem.isdigit())
                pages = [p.read_bytes() for p in sorted(paths, key=lambda p: int(p.stem))]
            with (
                patch.object(scanner, "upright", timed),
                patch.object(scanner, "page_lines", timed_lines),
                patch.object(scanner, "retry_photo", timed_retry),
            ):
                scanned = scanner.photo_read(pages)
            if directory:
                (directory / f"{folder.name}.txt").write_text(scanned.text)
            images.evaluate(
                f"Photo/{folder.name}",
                scanned.text,
                truth,
                channel="photo",
                rows_boxes=scanned.rows,
            )
    for negative in sorted((ROOT / "generic/not").glob("*.txt")):
        raw = negative.read_text()
        pdf.evaluate(f"PDF/{negative.stem}", raw, None, channel="pdf")
        neg_scan = scanner.photo_read([photo(raw)])
        images.evaluate(
            f"Photo/{negative.stem}",
            neg_scan.text,
            None,
            channel="photo",
            rows_boxes=neg_scan.rows,
        )
    print("PDF")
    pdf.report()
    print("Photo")
    images.report(article_numbers=True)
    assert per_page_ms and median(per_page_ms) > 0, "reconstruction timing patch did not fire"
    print(
        f"OCR only: median {median(times):.1f} ms, "
        f"reconstruction: median {median(per_page_ms):.2f} ms"
    )
    times = [a + b for a, b in zip(times, per_page_ms, strict=True)]
    print(
        f"{len(times)} images: median {median(times):.1f} ms, "
        f"p95 {sorted(times)[ceil(0.95 * len(times)) - 1]:.1f} ms"
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ocr-dir", type=Path)
    main(parser.parse_args().ocr_dir)
