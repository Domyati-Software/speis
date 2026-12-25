"""Paint over the header of each corpus photo: everything above its first item row.

    uv run python scripts/blank_header.py <out-dir>

For each photo receipt of tests/receipts/corpus it writes <out-dir>/<receipt>/1.png … upright,
white above the first row of its expected.json (store name, logo, address gone) and over every
word naming the store. Then it reads each blanked receipt the way the photo route does and
prints `same` when it gives exactly the names and units of its expected.json, `diff` with the
rows that differ, or `rejected`. tests/test_corpus.py reads the same pages.
"""

import json
import re
import sys
from difflib import SequenceMatcher
from io import BytesIO
from pathlib import Path

import msgspec
from PIL import Image, ImageDraw

from speis.receipts import photo
from speis.receipts.lines import NotAReceipt
from speis.receipts.stores import PHOTO_PARSERS, parse_receipt

CORPUS = Path(__file__).parents[1] / "tests" / "receipts" / "corpus"
# A word that names the store, wherever it stands: the footer's `ALDI SÜD`, `K-U-N-D-E-N-B-E-L-E-G`,
# Lidl's `Lidl Plus Rabatt`. SPAR only where it ends the line, as its own label starts an item:
# `SPAR BIO-KAISERSEMM.`. Netto's `Marken-Discount`, not `Netto`, which heads a tax column.
# Rossmann's logo, which OCR may read as `RSSMANN`. HOFER's name heads its total too: `HOFER PREIS`.
STORE = re.compile(
    r"ALDI|HOFER|S[UÜ]D\b|REWE|[NH] *A *H *K *A *U *[FE]|EDEKA|E.?CENTER|PATSCHULL"
    r"|KAUFLAND|K-?U-?N-?D-?E-?N|L[i1l]DL|\bSPAR$|MARKEN\W?DISC|\bdm\b|DROGERIE"
    r"|R[O0]?(?:SS|ß)MANN",
    re.I,
)


def blanked_pages(receipt: Path) -> list[bytes]:
    """The receipt's pages upright as PNG, the first white above its first row, each with the
    words naming the store painted over."""
    first_row = json.loads((receipt / "expected.json").read_text())["rows"][0]["name"]
    paths = sorted((p for p in receipt.iterdir() if p.stem.isdigit()), key=lambda p: int(p.stem))
    pages = []
    for i, path in enumerate(paths):
        image, read, _ = photo.upright_image(path.read_bytes())
        draw = ImageDraw.Draw(image)
        if i == 0:
            _paint_above(draw, image, read, first_row)
        for text, box in read.boxes:
            if STORE.search(text):
                # The box's own corners, so a tilted word does not take the rows beside it along.
                draw.polygon([(float(x), float(y)) for x, y in box], fill="white", width=4)
        png = BytesIO()
        image.save(png, "PNG")
        pages.append(png.getvalue())
    return pages


def _paint_above(
    draw: ImageDraw.ImageDraw, image: Image.Image, read: photo.Read, name: str
) -> None:
    """Mask above the first item's row, or above the row over it when that row is its price,
    printed a line above the name."""
    words = [photo.box_word(text, box) for text, box in read.boxes]
    corners = {id(word): box for word, (_, box) in zip(words, read.boxes, strict=True)}
    squeeze = name.replace(" ", "").upper()
    first = max(
        words, key=lambda w: SequenceMatcher(None, w.text.replace(" ", "").upper(), squeeze).ratio()
    )
    (x0, y0), *_ = corners[id(first)]
    rows = photo.lines(words)
    n = next(i for i, row in enumerate(rows) if any(word is first for word in row))
    row = rows[n]
    slope = first.slope
    top = min(y - slope * x for word in row for x, y in corners[id(word)][:2])
    left = y0 - slope * x0 - 4
    if n and top < left:
        header = max(y - slope * x for word in rows[n - 1] for x, y in corners[id(word)][2:])
        if header + 8 <= top:
            left = header + 4
        elif header > left and row[-1].x > row[0].x:
            slope = (row[-1].y - row[0].y) / (row[-1].x - row[0].x)
            left = min(y - slope * x for word in row for x, y in corners[id(word)][:2]) - 4
    span = max(1, int(row[-1].x - row[0].x) // 16)
    samples = [
        px
        for x in range(int(row[0].x), int(row[-1].x) + 1, span)
        if 0 <= x < image.width
        and 0 <= (y := int(left + slope * x + first.height)) < image.height
        and isinstance(px := image.getpixel((x, y)), tuple)
    ]
    paper = tuple(int(sorted(c)[len(c) // 2]) for c in zip(*samples, strict=True))
    fill: str | tuple[int, ...] = paper if paper and max(paper) < 180 else "white"
    draw.polygon(
        [(0, 0), (image.width, 0), (image.width, left + slope * image.width), (0, left)],
        fill=fill,
    )
    for header_row in rows[:n]:
        for word in header_row:
            draw.polygon([(float(x), float(y)) for x, y in corners[id(word)]], fill=fill, width=4)


def main(out: Path) -> None:
    for receipt in sorted(p for p in CORPUS.iterdir() if (p / "1.jpg").exists()):
        pages = blanked_pages(receipt)
        target = out / receipt.name
        target.mkdir(parents=True, exist_ok=True)
        for i, page in enumerate(pages, 1):
            (target / f"{i}.png").write_bytes(page)
        try:
            parsed = parse_receipt(photo.photo_text(pages), PHOTO_PARSERS)
        except NotAReceipt:
            print(f"{receipt.name}: rejected", flush=True)
            continue
        rows = json.loads((receipt / "expected.json").read_text())["rows"]
        read = [{k: r[k] for k in ("name", "units")} for r in msgspec.to_builtins(parsed.lines)]
        want = [{k: r[k] for k in ("name", "units")} for r in rows]
        if read == want:
            print(f"{receipt.name}: same ({parsed.store})", flush=True)
            continue
        lost = [r for r in want if r not in read]
        extra = [r for r in read if r not in want]
        print(f"{receipt.name}: diff ({parsed.store})\n  expected only: {lost}\n  read: {extra}")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
