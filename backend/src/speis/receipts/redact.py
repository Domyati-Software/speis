"""Blank sensitive data inside the receipt paper area while preserving photo structure.

`redact_receipt_bytes` strips EXIF/GPS metadata, preserves the ICC colour profile that the
scanner's corner detector relies on, and paints over sensitive areas using the local paper colour
only inside the detected receipt paper boundaries so the background and paper edges stay intact.

By default it:
1. Locates the total line (`Summe`, `Gesamt`, `Total`, `Zu zahlen`, `Endsumme`, or spaced
   `S u m m e`), including an adjacent amount row when OCR splits label and amount, and keeps
   one safe structural line directly below it when present (Aldi's `<N> Artikel` count or a
   payment-type summary like `Geg. Mastercard EUR 2,99` with no card digits).
2. Blanks the receipt paper interior below that cut line.
3. Blanks individual OCR boxes above the cut line that match personal or payment identifiers
   (customer name, order ID, IBAN, card/loyalty numbers, terminal/TSE fields), plus any extra
   `blank_patterns` regexes or `blank_boxes` rectangles.
4. Reruns OCR on the redacted image to confirm no text survives below the cut line.

`scripts/redact_receipt.py` runs it on a file for the corpus, and receipt collection runs
`redacted_photo` on each collected image when REDACT_RECEIPTS is on.
"""

from __future__ import annotations

import math
import re
from collections.abc import Callable, Sequence
from io import BytesIO
from itertools import takewhile
from statistics import median
from typing import Any, NamedTuple

from PIL import Image, ImageDraw, ImageOps

from speis.receipts import photo
from speis.receipts.amounts import AMOUNT_ANY, CURR_SYM
from speis.receipts.tables import header_roles

_TOTAL = re.compile(
    r"(?i)(?:s\s*u\s*m\s*m\s*e|endsumme|gesamt\w*|total|zu\s+zahlen)\b",
)
_SUBTOTAL = re.compile(r"(?i)zwischensumme\b")
_AMOUNT = re.compile(r"\d+[.,]\d{2}")
_KEEP_AFTER_TOTAL = re.compile(
    r"(?i)^(?:"
    r"\d+\s+artikel\b"
    r"|(?:geg\.?\s+|bar\b|visa\b|mastercard\b|maestro\b|ec\b|girocard\b|kartenzahlung\b"
    r"|zu\s+bezahlen\b)"
    r")"
)
_LETTER_OR_DIGIT = re.compile(r"[^\W_]")
_SENSITIVE_BOX = re.compile(
    r"(?i)(?:"
    r"\b(?:iban|bic|pan|tse|vu-?nr|terminal|genehmigungs|signatur|serienn?ummer"
    r"|payback|karten-?nr|customer|order\s+id|kunde|bestellnummer)\b"
    r"|\b(?:kunden|mitglieds?|bonus|treue|vorteils)[\s-]?(?:nr|nummer"
    # A card is one alone or with its number, however grouped: "Kundenkarte:", "Kundenkarte 123
    # 456", not "Kundenkartenrabatt -0,20" or "Kundenkarte -0,20".
    r"|(?:karte|konto)n?[\s-]{0,3}(?:nr|nummer)?\W*(?:$|(?:\d[\s/-]?|\d\.(?=\d{3})){4}))"
    r"|(?:\*{4,}|x{4,})\s*\d{3,4}"
    # A card number, whatever the line around it says. A barcode has 14 digits at most.
    r"|(?<!\d)(?:\d{15,19}|\d{4}(?:[ -]\d{4}){3})(?!\d)"
    r")"
)
# A bare identifier such as the number below a `Kundennummer:` label ("4711", "123 456 789",
# "DE-123.456"), or a fragment of one that OCR split ("DE89", "3704", "00").
_ID_ONLY = re.compile(r"(?i)^[\W_]*[a-z]{0,2}[\W_]*(?:\d[\s/.-]?)+[\W_]*$")
# One that mixes letters in, joined to its digits or in an IBAN: "ABC-123456", "GB82 WEST 1234".
# A product does not: "MEHL 1050".
_LETTERED_ID = re.compile(
    r"^[\W_]*(?=(?:\D*\d){4})(?:[A-Z]{1,4}[/.-]?\d[A-Z\d\s/.-]*|[A-Z]{2}\d{2}[A-Z\d\s]+)$"
)
# The start of an IBAN and the bank's letters after it, when OCR split them: "GB82", "WEST".
_IBAN_START = re.compile(r"^[A-Z]{2}\d{2}$")
_BANK_LETTERS = re.compile(r"^[A-Z]{4}$")
# An amount alone, with its tax code if the till prints one: "1,19 € A", "1,19 €A", "1,19 €7".
_AMOUNT_ONLY = re.compile(
    rf"(?i)^\W*(?:{CURR_SYM}\s?)?{AMOUNT_ANY}(?:\s?{CURR_SYM}\d?)?(?:\s*[a-d]|\s+\d)?\W*$"
)
# How many articles a total sums: "Summe (3 Artikel inkl. MwSt.)". No column header counts them.
_ARTICLE_COUNT = re.compile(r"(?i)\b\d+\s*(?:artikel|positionen|posten|stück|stk|items?)\b")
_PAPER_INSET_PX = 4
_NON_PAPER_RUN = 4


class Box(NamedTuple):
    text: str
    corners: list[tuple[float, float]]
    word: photo.Word


class RedactionResult(NamedTuple):
    image: Image.Image
    icc_profile: bytes | None
    cut_y_at_x0: float | None
    slope: float
    blanked_boxes: list[str]
    remaining_below_cut: list[str]
    rotation_ccw: int


def _upright_full_res(content: bytes) -> tuple[Image.Image, bytes | None, list[Box], int]:
    """Load the image at full resolution (EXIF-transposed), run OCR, and return full-resolution
    boxes in upright coordinates along with the CCW rotation applied (0, 90, 180, or 270)."""
    raw = Image.open(BytesIO(content))
    icc_profile = raw.info.get("icc_profile")
    full = ImageOps.exif_transpose(raw).convert("RGB")

    ocr_img = full.copy()
    ocr_img.thumbnail((photo.LONG_EDGE, photo.LONG_EDGE))
    read = photo.ocr(ocr_img)
    rotation = 0
    if photo.sideways(read.boxes):
        ocr_img = ocr_img.rotate(90, expand=True)
        full = full.rotate(90, expand=True)
        rotation = 90
        read = photo.ocr(ocr_img)
    if read.score < photo.SURE:
        turned = ocr_img.rotate(180)
        if (other := photo.ocr(turned)).score > read.score:
            ocr_img = turned
            full = full.rotate(180)
            rotation = (rotation + 180) % 360
            read = other
    read = photo.close_read(ocr_img, read)

    scale_x = full.width / ocr_img.width
    scale_y = full.height / ocr_img.height
    boxes: list[Box] = []
    for text, corners in read.boxes:
        scaled = [(float(x) * scale_x, float(y) * scale_y) for x, y in corners]
        boxes.append(Box(text, scaled, photo.box_word(text, scaled)))
    return full, icc_profile, boxes, rotation


def _row_slope(boxes: list[Box], receipt_width: float, fallback: float) -> float:
    """Slope across a row when its boxes span enough width; otherwise the receipt median slope."""
    if len(boxes) >= 2:
        ordered = sorted(boxes, key=lambda b: b.word.x)
        dx = ordered[-1].word.x - ordered[0].word.x
        if dx >= max(receipt_width * 0.35, 80.0):
            return (ordered[-1].word.y - ordered[0].word.y) / dx
    return fallback


def _find_cut_line(
    boxes: list[Box],
    after_pattern: re.Pattern[str] | None = None,
    cut_fraction: float | None = None,
    image_height: int = 0,
) -> tuple[float | None, float]:
    """Return `(y_at_x0, slope)` for the line below which the receipt interior is blanked.

    Points `(x, y)` below the cut satisfy `y > y_at_x0 + slope * x`.
    """
    if cut_fraction is not None:
        return image_height * cut_fraction, 0.0
    if not boxes:
        return None, 0.0

    by_word = {id(b.word): b for b in boxes}
    rows = photo.lines(b.word for b in boxes)
    row_texts = [photo.text(row) for row in rows]
    wide = [b.word.slope for b in boxes if b.word.width >= 2.5 * b.word.height]
    global_slope = median(wide) if wide else median(b.word.slope for b in boxes)
    xs = [x for b in boxes for x, _ in b.corners]
    receipt_width = max(xs) - min(xs)

    def near(i: int) -> bool:
        gap = median(w.y for w in rows[i + 1]) - median(w.y for w in rows[i])
        return gap <= max(max(w.height for w in rows[i]) * 3.0, 24.0)

    if after_pattern is not None:
        target = next((i for i, line in enumerate(row_texts) if after_pattern.search(line)), None)
        if target is None:
            return None, global_slope
        target_idx = keep_idx = target
    else:
        cut = _total_rows(row_texts, near)
        if cut is None:
            return None, global_slope
        target_idx, keep_idx = cut

    kept_boxes = [by_word[id(w)] for r in rows[target_idx : keep_idx + 1] for w in r]
    last_row_boxes = [by_word[id(w)] for w in rows[keep_idx]]
    slope = _row_slope(last_row_boxes, receipt_width, global_slope)
    row_height = max(b.word.height for b in last_row_boxes)
    pad = max(3.0, row_height * 0.18)
    raw_bottom = max(y - slope * x for b in kept_boxes for x, y in b.corners)
    bottom_at_x0 = raw_bottom + pad
    if keep_idx + 1 < len(rows):
        next_boxes = [by_word[id(w)] for w in rows[keep_idx + 1]]
        next_top_at_x0 = min(y - slope * x for b in next_boxes for x, y in b.corners)
        if next_top_at_x0 > raw_bottom + 2:
            bottom_at_x0 = min(bottom_at_x0, (raw_bottom + next_top_at_x0) / 2)
    return bottom_at_x0, slope


def _rgb(pixels: Any, x: int, y: int) -> tuple[int, int, int]:
    r, g, b = pixels[x, y]
    return int(r), int(g), int(b)


def _luma(rgb: tuple[int, int, int]) -> float:
    return 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]


def _tint_distance(a: tuple[int, int, int], b: tuple[int, int, int]) -> float:
    """Difference in colour tint independent of overall brightness (handles paper in shade)."""
    am = (a[0] + a[1] + a[2]) / 3.0
    bm = (b[0] + b[1] + b[2]) / 3.0
    return math.sqrt(
        ((a[0] - am) - (b[0] - bm)) ** 2
        + ((a[1] - am) - (b[1] - bm)) ** 2
        + ((a[2] - am) - (b[2] - bm)) ** 2
    )


def _region_paper_color(
    image: Image.Image,
    x0: int,
    y0: int,
    x1: int,
    y1: int,
    *,
    percentile: float,
    fallback: tuple[int, int, int],
) -> tuple[int, int, int]:
    """Sample clean paper colour from `[x0..x1, y0..y1]` by per-channel brightness percentile."""
    if x1 <= x0 or y1 <= y0:
        return fallback
    pixels: Any = image.load()
    step_x = max(1, (x1 - x0) // 40)
    step_y = max(1, (y1 - y0) // 30)
    rs, gs, bs = [], [], []
    for y in range(y0, y1 + 1, step_y):
        for x in range(x0, x1 + 1, step_x):
            r, g, b_ch = _rgb(pixels, x, y)
            rs.append(r)
            gs.append(g)
            bs.append(b_ch)
    if not rs:
        return fallback
    rs.sort()
    gs.sort()
    bs.sort()
    idx = min(len(rs) - 1, int(len(rs) * percentile))
    return (rs[idx], gs[idx], bs[idx])


def _sample_paper_color(
    image: Image.Image, boxes: list[Box], cut_y_at_x0: float | None, slope: float
) -> tuple[int, int, int]:
    """Sample clean paper pixels from the lower half of the printed area above the cut line."""
    if not boxes:
        return (245, 245, 245)
    above = [
        b
        for b in boxes
        if cut_y_at_x0 is None or b.word.y <= cut_y_at_x0 + slope * b.word.x + b.word.height
    ] or boxes
    xs = [x for b in above for x, _ in b.corners]
    ys = [y for b in above for _, y in b.corners]
    x0 = max(0, int(min(xs)))
    x1 = min(image.width - 1, int(max(xs)))
    y_min = max(0, int(min(ys)))
    y1 = min(image.height - 1, int(max(ys)))
    y0 = max(y_min, y_min + (y1 - y_min) // 2)
    if y1 <= y0:
        y0 = y_min
    return _region_paper_color(image, x0, y0, x1, y1, percentile=0.80, fallback=(245, 245, 245))


def _is_paper(
    pixel: tuple[int, int, int], paper: tuple[int, int, int], *, min_ratio: float = 0.62
) -> bool:
    """True when `pixel` looks like the receipt paper (including mild shadow), not background
    or a hand."""
    p_luma = _luma(paper)
    luma = _luma(pixel)
    if luma < p_luma * min_ratio or luma > min(255.0, p_luma * 1.25 + 25.0):
        return False
    return _tint_distance(pixel, paper) <= 22.0


def _is_foreground_skin_or_bg(pixel: tuple[int, int, int], paper: tuple[int, int, int]) -> bool:
    """True when a pixel at the edge of the corridor is clearly non-paper (a finger or coloured
    background) rather than paper or dark neutral ink."""
    if _is_paper(pixel, paper, min_ratio=0.45):
        return False
    # Skin or coloured objects have distinct tint from paper; dark grey/black ink has low chroma.
    return _tint_distance(pixel, paper) > 22.0


def _scan_edge(
    pixels: Any,
    width: int,
    y: int,
    seed_left: int,
    seed_right: int,
    max_margin: int,
    paper: tuple[int, int, int],
) -> tuple[int, int] | None:
    """Walk outward from the text span on row `y` while pixels stay paper-like, clamped to
    `max_margin` beyond the text so a pale table cannot pull the paper edge outward."""
    left_limit = max(0, seed_left - max_margin)
    right_limit = min(width - 1, seed_right + max_margin)

    left = max(0, min(width - 1, seed_left))
    miss = 0
    for x in range(left, left_limit - 1, -1):
        if _is_paper(_rgb(pixels, x, y), paper):
            miss = 0
            left = x
        else:
            miss += 1
            if miss >= _NON_PAPER_RUN:
                break

    right = max(0, min(width - 1, seed_right))
    miss = 0
    for x in range(right, right_limit + 1):
        if _is_paper(_rgb(pixels, x, y), paper):
            miss = 0
            right = x
        else:
            miss += 1
            if miss >= _NON_PAPER_RUN:
                break

    if right - left < 20:
        return None
    return left, right


def _fit_edge(points: list[tuple[int, int]]) -> tuple[float, float] | None:
    """Robust line `x = intercept + inv_slope * y` via pairwise median slope (Theil-Sen)."""
    if len(points) < 2:
        return None
    slopes: list[float] = []
    step = max(1, len(points) // 25)
    sample = points[::step]
    for i in range(len(sample)):
        y1, x1 = sample[i]
        for j in range(i + 1, len(sample)):
            y2, x2 = sample[j]
            if abs(y2 - y1) >= 10:
                slopes.append((x2 - x1) / (y2 - y1))
    if not slopes:
        return (float(median(x for _, x in points)), 0.0)
    m = median(slopes)
    b = median(x - m * y for y, x in points)
    return (b, m)


def _paper_polygon_below(
    image: Image.Image,
    boxes: list[Box],
    cut_y_at_x0: float,
    slope: float,
    paper: tuple[int, int, int],
) -> list[tuple[float, float]] | None:
    """Compute a polygon covering only the interior of the receipt paper below the cut line.

    Fits the paper's left and right edges from clean scanlines above the cut line (clamped near
    the text width so a pale background cannot leak outward), then traces downward inside that
    corridor to the bottom of the paper while trimming around any overlapping finger at the
    sides.
    """
    pixels: Any = image.load()
    w, h = image.width, image.height

    above_boxes = [b for b in boxes if b.word.y <= cut_y_at_x0 + slope * b.word.x + b.word.height]
    ref_boxes = above_boxes or boxes
    if not ref_boxes:
        return None

    # Estimate per-row text bounds so a tilted receipt seeds each scanline accurately.
    rows = photo.lines(b.word for b in ref_boxes)
    by_word = {id(b.word): b for b in ref_boxes}
    row_spans: list[tuple[int, int, int]] = []
    for row in rows:
        rboxes = [by_word[id(wr)] for wr in row]
        ry = int(median(b.word.y for b in rboxes))
        rx0 = int(min(x for b in rboxes for x, _ in b.corners))
        rx1 = int(max(x for b in rboxes for x, _ in b.corners))
        if rx1 - rx0 >= 40:
            row_spans.append((ry, rx0, rx1))

    all_x0 = int(min(x for b in ref_boxes for x, _ in b.corners))
    all_x1 = int(max(x for b in ref_boxes for x, _ in b.corners))
    max_margin = max(16, int((all_x1 - all_x0) * 0.22))

    left_pts: list[tuple[int, int]] = []
    right_pts: list[tuple[int, int]] = []
    if row_spans:
        for ry, rx0, rx1 in row_spans:
            if 0 <= ry < h:
                span = _scan_edge(pixels, w, ry, rx0, rx1, max_margin, paper)
                if span is not None:
                    left_pts.append((ry, span[0]))
                    right_pts.append((ry, span[1]))

    left_edge = _fit_edge(left_pts)
    right_edge = _fit_edge(right_pts)
    if left_edge is None or right_edge is None:
        pad = max(10, int((all_x1 - all_x0) * 0.05))
        left_edge = (float(max(0, all_x0 - pad)), -slope)
        right_edge = (float(min(w - 1, all_x1 + pad)), -slope)

    def corridor(y: float) -> tuple[float, float]:
        lx = left_edge[0] + left_edge[1] * y
        rx = right_edge[0] + right_edge[1] * y
        return max(0.0, lx), min(float(w - 1), rx)

    cut_mid_x = (all_x0 + all_x1) / 2
    start_y = max(0, int(cut_y_at_x0 + slope * cut_mid_x))
    if start_y >= h - 1:
        return None

    below_boxes = [b for b in boxes if b.word.y > cut_y_at_x0 + slope * b.word.x]
    max_box_y = max((max(y for _, y in b.corners) for b in below_boxes), default=0.0)

    # Scan every few rows down to the bottom of the image, finding the lowest row where the
    # corridor still sits on receipt paper (or contains OCR boxes).
    below_step = max(2, (h - start_y) // 100)
    sampled_rows: list[tuple[int, float, float, bool]] = []
    for y in range(start_y, h, below_step):
        lx, rx = corridor(float(y))
        if rx - lx < 20:
            break
        # Trim inward from either edge if a finger or coloured background intrudes on the paper.
        inner_l = int(lx) + _PAPER_INSET_PX
        inner_r = int(rx) - _PAPER_INSET_PX
        if inner_r <= inner_l + 8:
            continue
        while inner_l < inner_r and _is_foreground_skin_or_bg(_rgb(pixels, inner_l, y), paper):
            inner_l += 2
        while inner_r > inner_l and _is_foreground_skin_or_bg(_rgb(pixels, inner_r, y), paper):
            inner_r -= 2
        if inner_r - inner_l < 16:
            sampled_rows.append((y, float(inner_l), float(inner_r), False))
            continue
        probe_step = max(1, (inner_r - inner_l) // 24)
        probes = list(range(inner_l, inner_r + 1, probe_step))
        paper_hits = sum(1 for x in probes if _is_paper(_rgb(pixels, x, y), paper, min_ratio=0.45))
        has_paper = paper_hits >= max(2, len(probes) // 5) or y <= max_box_y + 12
        sampled_rows.append((y, float(inner_l), float(inner_r), has_paper))

    # The paper is one piece: it ends at the first few rows in a row without paper, so a pale
    # patch of table further down cannot pull the fill across the background.
    last_paper = -1
    for i, row in enumerate(sampled_rows):
        if row[3]:
            last_paper = i
        elif last_paper >= 0 and i - last_paper >= _NON_PAPER_RUN:
            break
    if last_paper < 0:
        return None

    left_poly: list[tuple[float, float]] = []
    right_poly: list[tuple[float, float]] = []
    for y, row_l, row_r, has_paper in sampled_rows[: last_paper + 1]:
        if not has_paper and row_r - row_l < 16:
            continue
        left_poly.append((row_l, float(y)))
        right_poly.append((row_r, float(y)))

    if len(left_poly) < 2:
        lx0, rx0 = corridor(float(start_y))
        end_y = min(float(h - 1), max(max_box_y + 12, float(start_y + 20)))
        lx1, rx1 = corridor(end_y)
        return [
            (lx0 + _PAPER_INSET_PX, cut_y_at_x0 + slope * (lx0 + _PAPER_INSET_PX)),
            (rx0 - _PAPER_INSET_PX, cut_y_at_x0 + slope * (rx0 - _PAPER_INSET_PX)),
            (rx1 - _PAPER_INSET_PX, end_y),
            (lx1 + _PAPER_INSET_PX, end_y),
        ]

    # Align the top edge of the polygon exactly to the sloped cut line.
    top_l_x = left_poly[0][0]
    top_r_x = right_poly[0][0]
    left_poly[0] = (top_l_x, cut_y_at_x0 + slope * top_l_x)
    right_poly[0] = (top_r_x, cut_y_at_x0 + slope * top_r_x)
    return left_poly + list(reversed(right_poly))


def _local_paper_color(
    image: Image.Image, corners: Sequence[tuple[float, float]], fallback: tuple[int, int, int]
) -> tuple[int, int, int]:
    """Sample clean paper colour right around a box so inline redactions blend smoothly."""
    xs = [x for x, _ in corners]
    ys = [y for _, y in corners]
    pad = 8
    return _region_paper_color(
        image,
        max(0, int(min(xs)) - pad),
        max(0, int(min(ys)) - pad),
        min(image.width - 1, int(max(xs)) + pad),
        min(image.height - 1, int(max(ys)) + pad),
        percentile=0.85,
        fallback=fallback,
    )


def _expand_polygon(
    corners: Sequence[tuple[float, float]], pad: float = 4.0
) -> list[tuple[float, float]]:
    cx = sum(x for x, _ in corners) / len(corners)
    cy = sum(y for _, y in corners) / len(corners)
    out: list[tuple[float, float]] = []
    for x, y in corners:
        dx, dy = x - cx, y - cy
        dist = math.hypot(dx, dy) or 1.0
        out.append((x + dx / dist * pad, y + dy / dist * pad))
    return out


def redact_receipt_bytes(
    content: bytes,
    *,
    after_pattern: str | None = None,
    cut_fraction: float | None = None,
    blank_patterns: Sequence[str] = (),
    blank_boxes: Sequence[tuple[float, float, float, float]] = (),
    skip_below_total: bool = False,
    to_image_bottom: bool = False,
) -> RedactionResult:
    """Redact sensitive data inside the receipt paper area and verify with OCR. With
    `to_image_bottom`, everything below the cut line is blanked across the whole image, since
    on crumpled paper the paper's edge can be found inside the paper and leave print outside."""
    image, icc_profile, boxes, rotation = _upright_full_res(content)
    after_re = re.compile(after_pattern, re.IGNORECASE) if after_pattern else None
    cut_y_at_x0, slope = (
        (None, 0.0)
        if skip_below_total
        else _find_cut_line(boxes, after_re, cut_fraction, image.height)
    )
    paper = _sample_paper_color(image, boxes, cut_y_at_x0, slope)
    draw = ImageDraw.Draw(image)
    blanked_boxes: list[str] = []

    if cut_y_at_x0 is not None:
        polygon = _paper_polygon_below(image, boxes, cut_y_at_x0, slope, paper)
        if polygon is not None:
            draw.polygon(polygon, fill=paper)
        if to_image_bottom:
            w, h = image.width, image.height
            draw.polygon(
                [(0, cut_y_at_x0), (w, cut_y_at_x0 + slope * w), (w, h), (0, h)], fill=paper
            )
        for b in boxes:
            if b.word.y > cut_y_at_x0 + slope * b.word.x:
                draw.polygon(_expand_polygon(b.corners, 6.0), fill=paper)
                blanked_boxes.append(b.text)

    extra_res = [re.compile(p, re.IGNORECASE) for p in blank_patterns]
    # Reading order finds a bare identifier beside its label. A box no line holds is checked
    # alone.
    by_word = {id(b.word): b for b in boxes}
    rows = [[by_word[id(word)] for word in row] for row in photo.lines(b.word for b in boxes)]
    flagged = {
        id(b): sensitive
        for row, flags in zip(rows, _identifiers([[b.text for b in r] for r in rows]), strict=True)
        for b, sensitive in zip(row, flags, strict=True)
    }
    for b in boxes:
        if cut_y_at_x0 is not None and b.word.y > cut_y_at_x0 + slope * b.word.x:
            continue
        sensitive = flagged.get(id(b), bool(_SENSITIVE_BOX.search(b.text)))
        if sensitive or any(r.search(b.text) for r in extra_res):
            fill = _local_paper_color(image, b.corners, paper)
            draw.polygon(_expand_polygon(b.corners, 5.0), fill=fill)
            blanked_boxes.append(b.text)

    for x0, y0, x1, y1 in blank_boxes:
        if max(x0, y0, x1, y1) <= 1.0:
            rect = (x0 * image.width, y0 * image.height, x1 * image.width, y1 * image.height)
        else:
            rect = (x0, y0, x1, y1)
        corners = [(rect[0], rect[1]), (rect[2], rect[1]), (rect[2], rect[3]), (rect[0], rect[3])]
        fill = _local_paper_color(image, corners, paper)
        draw.rectangle(rect, fill=fill)

    # Verify with OCR that no text remains below the cut line.
    remaining_below: list[str] = []
    if cut_y_at_x0 is not None:
        verify_img = image.copy()
        verify_img.thumbnail((photo.LONG_EDGE, photo.LONG_EDGE))
        verify_read = photo.close_read(verify_img, photo.ocr(verify_img))
        sx = image.width / verify_img.width
        sy = image.height / verify_img.height
        for text, corners in verify_read.boxes:
            scaled = [(float(x) * sx, float(y) * sy) for x, y in corners]
            w = photo.box_word(text, scaled)
            if w.y > cut_y_at_x0 + slope * w.x + 2:
                remaining_below.append(text)

    if rotation:
        image = image.rotate(-rotation, expand=True)

    return RedactionResult(
        image=image,
        icc_profile=icc_profile,
        cut_y_at_x0=cut_y_at_x0,
        slope=slope,
        blanked_boxes=blanked_boxes,
        remaining_below_cut=remaining_below,
        rotation_ccw=rotation,
    )


def encoded(result: RedactionResult, *, quality: int = 92) -> bytes:
    """The redacted image as JPEG, without EXIF/GPS and with the ICC colour profile."""
    out = BytesIO()
    if result.icc_profile:
        result.image.save(
            out, "JPEG", quality=quality, subsampling=0, icc_profile=result.icc_profile
        )
    else:
        result.image.save(out, "JPEG", quality=quality, subsampling=0)
    return out.getvalue()


class Redacted(NamedTuple):
    """One image redacted for receipt collection. `cut` says a total line was found and the paper
    below it blanked. `left_below` is text OCR still reads below that cut, which should be none."""

    image: bytes
    cut: bool
    left_below: list[str]


def redacted_photo(content: bytes) -> Redacted:
    """`redact_receipt_bytes` blanking everything below the cut, for a worker process. A box OCR
    still finds there without a letter or digit, such as `_` at the paper's edge, is no text."""
    result = redact_receipt_bytes(content, to_image_bottom=True)
    left = [text for text in result.remaining_below_cut if _LETTER_OR_DIGIT.search(text)]
    return Redacted(encoded(result), result.cut_y_at_x0 is not None, left)


def _heads_table(lines: Sequence[str], i: int) -> bool:
    """A table's column header can name its `Gesamt` column above the rows it heads. A total
    label whose amount OCR put on the next line alone reads like one: "Summe (1 Artikel inkl.
    MwSt.)"."""
    below = next((line.strip() for line in lines[i + 1 :] if line.strip()), "")
    return (
        bool(header_roles(lines[i]))
        and not _ARTICLE_COUNT.search(lines[i])
        and not _AMOUNT_ONLY.match(below)
    )


def _total_rows(
    lines: Sequence[str], near: Callable[[int], bool] = lambda _: True
) -> tuple[int, int] | None:
    """The total and the last row to keep, including a split amount and one safe line."""
    total = next(
        (
            i
            for i, line in enumerate(lines)
            if _TOTAL.search(line) and not _SUBTOTAL.search(line) and not _heads_table(lines, i)
        ),
        None,
    )
    if total is None:
        return None
    end = total + 1
    # OCR can put the total's amount on a later line, after blank ones. A line that holds more
    # than the amount can be a payment: "Debitkarte 4111222233334444 1,19 EUR".
    below = next((j for j in range(end, len(lines)) if lines[j].strip()), None)
    if below is not None and not _AMOUNT.search(lines[total]) and _AMOUNT_ONLY.match(lines[below]):
        end = below + 1
    if end < len(lines):
        after = lines[end].strip()
        if _KEEP_AFTER_TOTAL.match(after) and _is_safe(after) and near(end - 1):
            end += 1
    return total, end - 1


def _is_safe(line: str) -> bool:
    """Whether a line holds no payment number: no long or masked one, and too few digits besides
    its amounts for one OCR split ("Visa 41 11 22")."""
    return (
        not re.search(r"\d{4}|[*•·]{2}|x{4}", line, re.I)
        and len(re.findall(r"\d", re.sub(AMOUNT_ANY, "", line))) < 4
    )


def redacted_text(text: str) -> str | None:
    """OCR's text of a receipt cut the way `redact_receipt_bytes` cuts the image: the lines up to
    the total and the one safe line after it, without the lines that hold personal or payment
    identifiers. None when no line is a total."""
    lines = text.splitlines()
    cut = _total_rows(lines)
    if cut is None:
        return None
    kept = lines[: cut[1] + 1]
    return "\n".join(
        line
        for line, (sensitive,) in zip(kept, _identifiers([[line] for line in kept]), strict=True)
        if not sensitive
    )


def _identifiers(rows: Sequence[Sequence[str]]) -> list[list[bool]]:
    """Which texts of each row hold a personal or payment identifier: one that names it, or the
    bare identifier after it, on its row or the next, in as many fragments as OCR split it into
    ("Kundennummer:", "4711", "0815")."""
    found: list[list[bool]] = []
    after_identifier = False
    for row in rows:
        texts = [text for text in row if text.strip()]
        run = list(takewhile(_is_bare_identifier, texts))
        before = ""
        # A short number that leads a longer row is that row's count, not the end of the
        # identifier above: "2", "Milch", "1,19".
        if len(run) < len(texts) and len(re.findall(r"\d", "".join(run))) < 4:
            after_identifier = after_identifier and not run
        flags: list[bool] = []
        for text in row:
            if not text.strip():
                flags.append(False)
                continue
            bank = _IBAN_START.match(before) and _BANK_LETTERS.match(text.strip())
            after_identifier = bool(_SENSITIVE_BOX.search(text)) or (
                after_identifier and (_is_bare_identifier(text) or bool(bank))
            )
            flags.append(after_identifier)
            before = text.strip()
        found.append(flags)
    return found


def _is_bare_identifier(text: str) -> bool:
    return bool(_ID_ONLY.match(text) or _LETTERED_ID.match(text)) and not _AMOUNT_ONLY.match(text)
