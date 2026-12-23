"""Receipt photos and screenshots as text. Runs in a worker process like `pdf.py`, and only the
worker imports the OCR engine: it holds about 500 MB while it reads."""

import ctypes
import os
import re
from collections.abc import Iterable
from heapq import nsmallest
from io import BytesIO
from itertools import pairwise
from math import ceil, floor
from statistics import median
from typing import Any, NamedTuple

import anyio
from msgspec import Struct
from PIL import Image, ImageOps

from speis.receipts.generic import parse_document
from speis.receipts.lines import AmountMissing, NotAReceipt, NotGrocery, cents, named
from speis.receipts.stores import read_receipt

# A 48 MP phone photo is 8000 x 6000. More than that is no photo of a receipt.
MAX_PIXELS = 50_000_000
# The long edge OCR reads. A receipt line of a whole-receipt photo stays about 20 px tall.
LONG_EDGE = 2000
# The long edge that text detection looks at. It needs about 100 MB per megapixel, and a
# 1080 x 2000 screenshot finds the same lines at 1600. At 1280 photos lose lines.
DETECT_EDGE = 1600
# A narrow receipt whose median box is under this height can lose whole rows in detection.
SMALL_PRINT = 32
# Upright, OCR is sure of nearly every box: the median score is 0.98 or more on every sample.
# Upside down it reads junk at 0.79 or less.
SURE = 0.9
# A box this close to where one screenshot meets the next was cut by it.
EDGE = 4
OCR_THREADS = min(4, os.process_cpu_count() or 1)
# OCR holds hundreds of MB (see below), so one image is read at a time, by a photo upload or by
# receipt collection, and the others wait their turn.
OCR_LIMITER = anyio.CapacityLimiter(1)
# glibc keeps memory that OCR freed until the worker exits. Other C libraries have no call for it.
_malloc_trim = getattr(ctypes.CDLL(None), "malloc_trim", None)

_engine: Any = None


class NotAnImage(Exception):
    """Pillow could not read the upload."""


class TooLarge(Exception):
    """The image has more pixels than a phone photo."""


class Photo(Struct, frozen=True):
    content: bytes
    media_type: str
    suffix: str

    @classmethod
    def checked(cls, content: bytes) -> "Photo":
        with opened(content) as image:
            # A JPEG with a second picture, such as a phone's HDR gain map, opens as MPO.
            # To the models and the bucket it is a JPEG.
            fmt = "JPEG" if image.format == "MPO" else image.format or "bin"
            mime = Image.MIME.get(fmt, "application/octet-stream")
            return cls(content, mime, "jpg" if fmt == "JPEG" else fmt.lower())


def for_models(photo: Photo) -> Photo:
    """The photo as the models get it: upright, at most LONG_EDGE on its long side, a JPEG
    without EXIF. A phone sends it so already, and then it goes as it is. A file the phone could
    not shrink, such as a 48 MP original, would cost more image tokens than the text needs and
    can be larger than Anthropic takes (5 MB)."""
    with opened(photo.content) as image:
        if photo.media_type == "image/jpeg" and max(image.size) <= LONG_EDGE:
            return photo
        image.draft("RGB", (LONG_EDGE, LONG_EDGE))
        shrunk = ImageOps.exif_transpose(image).convert("RGB")
    shrunk.thumbnail((LONG_EDGE, LONG_EDGE))
    out = BytesIO()
    shrunk.save(out, "JPEG", quality=90)
    return Photo(out.getvalue(), "image/jpeg", "jpg")


class Word(Struct, frozen=True):
    """A box of text that OCR found: its middle, size, and how far its top edge falls per
    pixel to the right, 0 on a level photo."""

    text: str
    x: float
    y: float
    height: float
    slope: float = 0.0
    width: float = 0.0


class Read(NamedTuple):
    """One OCR pass: each box's text and corners, and the median score of the boxes."""

    boxes: list[tuple[str, Any]]
    score: float


class PhotoLine(NamedTuple):
    text: str
    words: list[Word]


class PhotoRead(Struct, frozen=True):
    """OCR transcript alongside its aligned word boxes for Layer 1 2D column splitting."""

    text: str
    rows: list[list[Word]]


def photo_read(images: list[bytes]) -> PhotoRead:
    """The receipt's lines and word boxes, from one photo or screenshots scrolled down it in
    order. The engine loads its models once per worker process, and the worker gives back the
    memory OCR freed."""
    pages: list[list[PhotoLine]] = []
    last = len(images) - 1
    try:
        for i, content in enumerate(images):
            words, image = upright(content)
            page = page_lines(
                words,
                image.height,
                cut_top=i > 0,
                cut_bottom=i < last,
                image=image if last == 0 else None,
            )
            if last == 0:
                page = retry_photo(image, words, page)
            pages.append(page)
    finally:
        if _malloc_trim:
            _malloc_trim(0)
    stitched = stitch(pages)
    return PhotoRead("\n".join(line.text for line in stitched), [line.words for line in stitched])


def photo_text(images: list[bytes]) -> str:
    """The receipt's lines as text, from one photo or from screenshots scrolled down it in
    order."""
    return photo_read(images).text


def retry_photo(image: Image.Image, words: list[Word], page: list[PhotoLine]) -> list[PhotoLine]:
    """Read a photo once more if none of the receipt parsers can read it: a small photo
    enlarged, a larger one cut to its text. Detection weighs the whole photo, so the faint
    print of a receipt that fills little of it, beside blank paper or a painted-out footer, can
    go unseen. dm-blurry loses its whole price column so."""
    if not page or _reads([line.text for line in page]):
        return page
    size = (image.width * 3 // 2, image.height * 3 // 2)
    if max(size) <= DETECT_EDGE:
        again = image.resize(size, Image.Resampling.BICUBIC)
    else:
        pad = 3 * median(word.height for word in words)
        again = image.crop(
            (
                max(0, floor(min(word.x - word.width / 2 for word in words) - pad)),
                max(0, floor(min(word.y - word.height / 2 for word in words) - pad)),
                min(image.width, ceil(max(word.x + word.width / 2 for word in words) + pad)),
                min(image.height, ceil(max(word.y + word.height / 2 for word in words) + pad)),
            )
        )
    retried_words = [box_word(text, box) for text, box in ocr(again).boxes]
    retried = page_lines(retried_words, again.height, cut_top=False, cut_bottom=False, image=again)
    return retried if _reads([line.text for line in retried]) else page


def _reads(transcript: list[str]) -> bool:
    """True when OCR text parses as a receipt (including valid non-grocery receipts)."""
    try:
        read_receipt("\n".join(transcript), "photo", proven_only=True)
    except NotGrocery:
        return True
    except NotAReceipt:
        return False
    return True


def upright(content: bytes) -> tuple[list[Word], Image.Image]:
    """What OCR finds on the image turned upright, and the image it read."""
    image, read = upright_image(content)
    return [box_word(text, box) for text, box in read.boxes], image


def opened(content: bytes) -> Image.Image:
    """The image with only its header read, which is quick, so a file that is no image or has
    more pixels than a phone photo is refused without waiting for OCR."""
    try:
        image = Image.open(BytesIO(content))
    except Image.DecompressionBombError as error:
        raise TooLarge from error
    except (OSError, ValueError) as error:
        raise NotAnImage from error
    if image.width * image.height > MAX_PIXELS:
        raise TooLarge
    return image


def upright_image(content: bytes) -> tuple[Image.Image, Read]:
    """The image turned upright, and what OCR finds on it. An upright image is read once, a
    turned one up to three times. OCR's own classifier stays off: it turns a box that it
    doubts upside down, and `0,99€` reads `366'0`."""
    image = opened(content)
    try:
        image.draft("RGB", (LONG_EDGE, LONG_EDGE))
        image = ImageOps.exif_transpose(image).convert("RGB")
    except Image.DecompressionBombError as error:
        raise TooLarge from error
    except (OSError, ValueError) as error:
        raise NotAnImage from error
    image.thumbnail((LONG_EDGE, LONG_EDGE))
    read = ocr(image)
    if sideways(read.boxes):
        # A quarter turn counter-clockwise: a receipt whose top pointed right is upright now,
        # one whose top pointed left is upside down.
        image = image.rotate(90, expand=True)
        read = ocr(image)
    if read.score < SURE:
        turned = image.rotate(180)
        if (other := ocr(turned)).score > read.score:
            image, read = turned, other
    return image, close_read(image, read)


def close_read(image: Image.Image, read: Read) -> Read:
    """Reread small print or merged rows in overlapping bands at a larger scale."""
    if not read.boxes:
        return read
    corners = [(float(x), float(y)) for _, box in read.boxes for x, y in box]
    xs, ys = zip(*corners, strict=True)
    words = [box_word(text, box) for text, box in read.boxes]
    height = median(word.height for word in words)
    # A column of prices or of their tax letters can read as a single vertical run of digits
    # (`2510`) or letters (`AAAA`). Stretch the rows apart without widening the letters.
    stacked = any(
        word.height >= 2 * height
        and word.height > word.width
        and (re.search(r"\d\d", word.text) or _TAX_LETTERS.fullmatch(word.text))
        for word in words
    )
    # Few boxes on a narrow strip: the header is torn or painted off, and so may be rows.
    sparse = len(read.boxes) < 10
    span = max(xs) - min(xs)
    narrow = span <= image.width / 3
    # A short, narrow receipt is enlarged both ways first: even a read that parses can miss
    # whole items where the price column ran together.
    compact = narrow and max(ys) - min(ys) + 2 * height <= DETECT_EDGE / 2
    short: _Sums | None = None
    if compact:
        scale_x, scale_y = 2, 2
    elif stacked:
        try:
            parsed = read_receipt("\n".join(map(text, lines(words))), "photo", proven_only=True)
        except NotGrocery:
            return read
        except NotAReceipt:
            pass
        else:
            if parsed.missing is None:
                return read
        scale_x, scale_y = 1, 2
    elif narrow and (sparse or height < SMALL_PRINT):
        scale_x, scale_y = 2, 2
    elif sparse and span <= image.width / 2:
        scale_x, scale_y = 1, 1
    elif (short := _sums(read)) is not None and short.short:
        # Detection can miss most of a blurry price column without merging any of it into one
        # tall box: the amounts read fall short of the total the receipt printed. It is read
        # again as a merged column is, and only the amounts' distance to that total decides.
        scale_x, scale_y = 1, 2
    else:
        return read
    stretched = Read(
        _bands(image, xs, ys, height, (scale_x, scale_y), compact=compact, sparse=sparse),
        read.score,
    )
    if short is not None:
        closer = read
    else:
        closer = stretched if len(stretched.boxes) > len(read.boxes) else read
        if not stacked or compact:
            return closer
    # Stretched rows of a small, blurry photo can still lose the price column's commas
    # (`3189 A`). Enlarged both ways the amounts read whole. A reread is kept only when its
    # amounts come closer to the total this read printed, so a reread that loses prices,
    # overshoots or misreads the total itself does not win.
    sums = _sums(closer)
    if sums is None and closer is stretched:
        # A reread that finds more boxes but loses every amount is no closer.
        closer, sums = read, _sums(read)
    if sums is None or not sums.short:
        return closer
    total = sums.observed + sums.short
    best, gap = closer, sums.short
    if closer is read and (found := _gap(stretched, total)) is not None and found < gap:
        best, gap = stretched, found
    if not gap:
        return best
    enlarged = Read(
        _bands(image, xs, ys, height, (2, 2), compact=compact, sparse=sparse), read.score
    )
    found = _gap(enlarged, total)
    return enlarged if found is not None and found < gap else best


def _bands(
    image: Image.Image,
    xs: tuple[float, ...],
    ys: tuple[float, ...],
    height: float,
    scale: tuple[int, int],
    *,
    compact: bool,
    sparse: bool,
) -> list[tuple[str, Any]]:
    """The boxes OCR finds on the print enlarged by `scale`, read in overlapping bands that
    fit detection, in the coordinates of `image`."""
    scale_x, scale_y = scale
    # A compact receipt needs a whole line of margin: with half a line, the nahkauf-street photo
    # loses its rows once its header is painted out. Every other reread keeps half a line, as a
    # whole one misreads the small print of BILLA and Rossmann receipts.
    margin = max(1, min(ceil(height if compact else height / 2), 50))
    side_pad = margin if scale_y > 1 else ceil(3 * height)
    left = max(0, floor(min(xs)) - side_pad)
    right = min(image.width, ceil(max(xs)) + side_pad)
    top = max(0, floor(min(ys)) - (ceil(3 * height) if sparse else margin))
    bottom = min(image.height, ceil(max(ys)) + side_pad)
    step = DETECT_EDGE // scale_y - 2 * margin
    boxes = []
    for start in range(top, bottom, step):
        end = min(start + step, bottom)
        band_top = max(top, start - margin)
        band_bottom = min(bottom, end + margin)
        band = image.crop((left, band_top, right, band_bottom))
        if scale_y > 1:
            size = (band.width * scale_x, band.height * scale_y)
            band = band.resize(size, Image.Resampling.BILINEAR)
        close = ocr(band)
        for label, box in close.boxes:
            box = [(float(x) / scale_x + left, float(y) / scale_y + band_top) for x, y in box]
            if start <= box_word(label, box).y < end:
                boxes.append((label, box))
    return boxes


class _Sums(NamedTuple):
    """What the priced lines of a read add up to, and how far its printed total is above it."""

    observed: int
    short: int


def _sums(read: Read) -> _Sums | None:
    """None when no parser reads `read` as groceries, it reads no amount or it misses items."""
    words = [box_word(text, box) for text, box in read.boxes]
    try:
        parsed = read_receipt("\n".join(map(text, lines(words))), "photo", proven_only=True)
    except (NotGrocery, NotAReceipt):
        return None
    priced = [line for line in parsed.lines if line.unit_price_cents is not None]
    if not priced:
        return None
    match parsed.missing:
        case None:
            short = 0
        case AmountMissing(cents=missing):
            short = missing
        case _:
            return None
    return _Sums(sum(line.units * (line.unit_price_cents or 0) for line in priced), short)


def _gap(read: Read, total: int) -> int | None:
    """How many cents the amounts of `read` are off `total`, either way."""
    sums = _sums(read)
    return None if sums is None else abs(total - sums.observed)


def get_engine() -> Any:
    global _engine
    if _engine is None:
        _engine = load_engine()
    return _engine


def ocr(image: Image.Image) -> Read:
    # RapidOCR keeps the previous call's flags on the worker's cached engine.
    result = get_engine()(image, use_det=True, use_cls=False)
    if result.boxes is None:
        return Read([], 0)
    return Read(list(zip(result.txts, result.boxes, strict=True)), median(result.scores))


def load_engine() -> Any:
    from rapidocr import RapidOCR
    from rapidocr.inference_engine.onnxruntime.main import OrtInferSession

    # ONNX keeps a memory plan for each image size it has seen, about 100 MB for each turn
    # of a sideways photo. RapidOCR has no setting for it.
    session_options = OrtInferSession._init_sess_opts

    def without_memory_pattern(cfg: Any) -> Any:
        options = session_options(cfg)
        options.enable_mem_pattern = False
        return options

    OrtInferSession._init_sess_opts = staticmethod(without_memory_pattern)
    # ONNX scales to about 4 threads on a receipt. Left to take every core, its threads
    # contend: on 22 cores a photo read about 20% slower than on 4.
    return RapidOCR(
        params={
            "EngineConfig.onnxruntime.intra_op_num_threads": OCR_THREADS,
            "Det.limit_type": "max",
            "Det.limit_side_len": DETECT_EDGE,
        }
    )


def sideways(boxes: list[tuple[str, Any]]) -> bool:
    """True when most boxes of three characters or more are taller than wide. OCR cuts text
    that runs down the photo into a box per letter or two, so short boxes say nothing."""
    tall = [
        max(y for _, y in box) - min(y for _, y in box)
        > max(x for x, _ in box) - min(x for x, _ in box)
        for text, box in boxes
        if len(text) >= 3
    ]
    return sum(tall) * 2 > len(tall)


def box_word(text: str, box: Any) -> Word:
    """A word from its box's corners, clockwise from the top left. A tilted box is taller than
    its text, so the height is that of its left and right edges."""
    (x0, y0), (x1, y1), (x2, y2), (x3, y3) = box
    return Word(
        text,
        x=float(x0 + x1 + x2 + x3) / 4,
        y=float(y0 + y1 + y2 + y3) / 4,
        height=float(y3 - y0 + y2 - y1) / 2,
        slope=float(y1 - y0) / max(float(x1 - x0), 1),
        width=float(x1 - x0 + x2 - x3) / 2,
    )


def lines(words: Iterable[Word]) -> list[list[Word]]:
    """The words as lines, top to bottom, each left to right. A word's level is where its row
    crosses the middle of the print. On curved paper the slant changes with the row, so wide
    boxes nearby estimate it. Boxes within half the shorter height can share a line."""
    words = list(words)
    if not words:
        return []
    # OCR can merge a vertical column of tax letters (such as `B B B B B`) on a tilted photo
    # into one box rotated ~90 degrees from the receipt's lines (`ggggg`, `88888`). Drop wide
    # boxes whose angle differs by more than 45 degrees from the receipt's median slant.
    wide_slopes = [w.slope for w in words if w.width >= 2 * w.height]
    if len(wide_slopes) >= 3:
        slant = median(wide_slopes)
        words = [
            w
            for w in words
            if w.width < 2 * w.height or abs(w.slope - slant) <= abs(1 + w.slope * slant)
        ]
    slope = median(word.slope for word in words)
    middle = median(word.x for word in words)
    baseline = [word.y - slope * (word.x - middle) for word in words]
    wide = [i for i, word in enumerate(words) if word.width >= 2.5 * word.height]
    levels = baseline
    # Across a crease, the two halves can tilt in opposite directions. Project
    # each half to the same x before comparing row heights across the columns.
    # Require several landscape boxes per side to avoid taking a glyph as a tilt.
    landscape = [w for w in words if w.width >= 1.2 * w.height]
    left = [w.slope for w in landscape if w.x < middle]
    right = [w.slope for w in landscape if w.x >= middle]
    if len(left) >= 3 and len(right) >= 3 and median(left) * median(right) < 0:
        left_slope, right_slope = median(left), median(right)
        levels = [
            w.y - (left_slope if w.x < middle else right_slope) * (w.x - middle) for w in words
        ]
    elif len(wide) >= 5:
        turn = _turn([words[i] for i in wide], middle)
        levels = []
        for word, at in zip(words, baseline, strict=True):
            nearby = nsmallest(5, wide, key=lambda i: abs(baseline[i] - at))
            local = _weighted_median(
                (
                    words[i].slope - turn * (words[i].x - middle),
                    words[i].width / max(abs(baseline[i] - at), word.height, 1.0),
                )
                for i in nearby
            )
            dx = word.x - middle
            levels.append(word.y - local * dx - turn * dx * dx / 2)

    found: list[list[Word]] = []
    first_level = 0.0
    for level, word in sorted(zip(levels, words, strict=True), key=lambda pair: pair[0]):
        first = found[-1][0] if found else None
        if (
            first
            and level - first_level < min(word.height, first.height) / 2
            and not any(_overlaps_x(word, other) for other in found[-1])
        ):
            found[-1].append(word)
        else:
            found.append([word])
            first_level = level
    return [sorted(line, key=lambda word: word.x) for line in found]


def _overlaps_x(a: Word, b: Word) -> bool:
    """True when `a` and `b` share more than half of the narrower box's horizontal span, so one
    sits directly above the other on a separate row rather than beside it on the same line."""
    narrow = min(a.width, b.width)
    if narrow <= 0:
        return False
    overlap = min(a.x + a.width / 2, b.x + b.width / 2) - max(a.x - a.width / 2, b.x - b.width / 2)
    return overlap > narrow / 2


def _turn(words: list[Word], middle: float) -> float:
    """How much the slant grows per pixel to the right, as on a sheet flattened from a
    perspective its corners did not fully capture. A least-squares fit over wide boxes,
    weighted by width, that needs three on each side of the middle and counts only when it cuts
    the spread of their slopes to a third."""
    if sum(w.x < middle for w in words) < 3 or sum(w.x >= middle for w in words) < 3:
        return 0.0
    total = sum(w.width for w in words)
    mean_x = sum(w.width * (w.x - middle) for w in words) / total
    mean_slope = sum(w.width * w.slope for w in words) / total
    spread = sum(w.width * (w.x - middle - mean_x) ** 2 for w in words)
    turn = sum(w.width * (w.x - middle - mean_x) * (w.slope - mean_slope) for w in words) / spread
    left = _deviation([w.slope - turn * (w.x - middle) for w in words])
    return turn if 3 * left <= _deviation([w.slope for w in words]) else 0.0


def _deviation(values: list[float]) -> float:
    """The median distance from the median."""
    center = median(values)
    return median(abs(value - center) for value in values)


def _weighted_median(values: Iterable[tuple[float, float]]) -> float:
    ordered = sorted(values)
    half = sum(weight for _, weight in ordered) / 2
    seen = 0.0
    for value, weight in ordered:
        seen += weight
        if seen >= half:
            return value
    return ordered[-1][0]


_DECIMAL_HEAD = re.compile(r"-?\d+[,.]")
_DECIMAL_TAIL = re.compile(r"\d{2}(?:\s*[A-Z€])?")
_COLUMN_MARKER = re.compile(r"[AB8]{2,5}\*?|EUR")
_TAX_LETTERS = re.compile(r"\*?[A-Z8]{2,}")


def text(line: list[Word]) -> str:
    """Keep box boundaries except where touching boxes form one decimal amount or close name
    boxes belong to the same product column."""
    parts = []
    for i, word in enumerate(line):
        if i and (prev := line[i - 1]).width > 0 and word.width > 0:
            # Project the centers along the upright row. Widths are the x
            # components of the box edges, so compare in the same units.
            slope = (prev.slope + word.slope) / 2
            dx, dy = word.x - prev.x, word.y - prev.y
            advance = (dx + slope * dy) / (1 + slope * slope)
            gap = advance - (prev.width + word.width) / 2
            height = min(prev.height, word.height)
            if abs(dy - slope * dx) <= height / 2:
                if (
                    abs(gap) <= height / 4
                    and _DECIMAL_HEAD.fullmatch(prev.text)
                    and _DECIMAL_TAIL.fullmatch(word.text)
                ):
                    parts[-1] += word.text
                    continue
                if (
                    -height <= gap <= height * 0.5
                    and named(prev.text)
                    and named(word.text)
                    and not _COLUMN_MARKER.fullmatch(prev.text)
                    and not _COLUMN_MARKER.fullmatch(word.text)
                ):
                    parts[-1] += " " + word.text
                    continue
        parts.append(word.text)
    return "  ".join(parts)


_TOTAL_AMOUNT = re.compile(r"(?:EUR\s*|€\s*)?\d+[.,]\d{2}(?:\s*EUR|\s*€)?")
_CURRENCY_TOKENS = {"EUR", "€"}


def _damaged_total(label: list[Word]) -> tuple[str, bool]:
    spelling = "".join(word.text for word in label).casefold()
    damaged = spelling == "sume" or (spelling == "summe" and len(label) > 1)
    return spelling, damaged


def recover_total(image: Image.Image, page: list[PhotoLine]) -> list[PhotoLine]:
    """Rejoin a widely spaced Summe or reread its label if OCR dropped a letter."""
    if not page:
        return page
    top = min(word.y for word in page[0].words)
    bottom = max(word.y for word in page[-1].words)
    candidate: tuple[int, str, str, list[Word], float] | None = None
    for i, entry in reversed(list(enumerate(page))):
        row = entry.words
        if len(row) < 2 or median(word.y for word in row) < top + 0.55 * (bottom - top):
            continue
        amount_start = len(row) - 1
        if row[-1].text in _CURRENCY_TOKENS:
            amount_start -= 1
        if amount_start > 0 and row[amount_start - 1].text in _CURRENCY_TOKENS:
            amount_start -= 1
        amount = text(row[amount_start:])
        if not _TOTAL_AMOUNT.fullmatch(amount):
            continue
        label = row[:amount_start]
        spelling, damaged = _damaged_total(label)
        if not damaged:
            continue
        height = max(word.height for word in label)
        if any(
            right.x - left.x - (right.width + left.width) / 2 > 2 * height
            for left, right in pairwise(label)
        ):
            continue
        candidate = (i, amount, spelling, label, height)
        break
    if candidate is None:
        return page
    transcript = [entry.text for entry in page]
    try:
        if parse_document("\n".join(transcript), proven_only=True).tier == "exact":
            return page
    except NotAReceipt:
        pass
    i, amount, spelling, label, height = candidate
    repaired = f"Summe  {amount}"
    try:
        parse_document(
            "\n".join([*transcript[:i], repaired, *transcript[i + 1 :]]), proven_only=True
        )
    except NotAReceipt:
        return page
    if spelling == "summe" or read_total_label(image, label, height):
        return [*page[:i], PhotoLine(repaired, page[i].words), *page[i + 1 :]]
    return page


def read_total_label(image: Image.Image, label: list[Word], height: float) -> bool:
    """Deskew and compress one left-hand label for recognition without detection."""
    first, last = label[0], label[-1]
    left = first.x - first.width / 2
    width = last.x + last.width / 2 - left
    if width <= 0.75 * height * 4 or first.width <= 0 or height <= 0:
        return False
    padding = 2
    x = left - padding
    slope = (last.y - first.y) / (last.x - first.x) if last.x > first.x else first.slope
    band_height = ceil(height * 1.2)
    y = first.y + slope * (x - first.x) - band_height / 2
    squeeze = 0.72
    crop = image.transform(
        (ceil((width + 2 * padding) * squeeze), band_height),
        Image.Transform.AFFINE,
        (1 / squeeze, 0, x, slope / squeeze, 1, y),
        Image.Resampling.BICUBIC,
    )
    read = get_engine()(crop, use_det=False, use_cls=False)
    return bool(
        read.txts and read.scores[0] >= SURE and "".join(read.txts[0].split()).casefold() == "summe"
    )


def page_lines(
    words: list[Word],
    height: int,
    *,
    cut_top: bool,
    cut_bottom: bool,
    image: Image.Image | None = None,
) -> list[PhotoLine]:
    """A screenshot's lines (with aligned word boxes) without those cut where it meets the
    screenshot before or after."""

    def cut(word: Word) -> bool:
        return (cut_top and word.y - word.height / 2 <= EDGE) or (
            cut_bottom and word.y + word.height / 2 >= height - EDGE
        )

    rows = reseated([line for line in lines(words) if not any(map(cut, line))])
    page = [PhotoLine(text(row), row) for row in rows]
    return recover_total(image, page) if image is not None else page


_AMOUNT_WORD = re.compile(r"-?\d+,\d\d\s*\*?[A-Z]{0,2}")
_COUNT_WORD = re.compile(r"\d{1,2}")
# What else OCR can leave of a price column in boxes of its own: a tax letter, or an amount it
# cut apart (`3,` `49` `B`), or a tax letter with a stray digit before it (`7A`).
_COLUMN_SCRAP = re.compile(r"\d?\*?[AB8]W?|\d+,|,?\d\d")
_COLUMN_AMOUNT = re.compile(r"\d+,\d\d")
_COUNT_LINE = re.compile(r"[xX×]$")  # noqa: RUF001
# `price x count  amount`, with the count glued to the `x` or, when OCR lost the `x`, to the `€`.
_COUNTED = re.compile(
    r"(?P<price>\d+,\d\d)\s*(?:€\s*(?:[xX×]\s*)?|[xX×]\s*)(?P<count>\d+)\s+(?P<amount>\d+,\d\d)\b"  # noqa: RUF001
)


def reseated(rows: list[list[Word]]) -> list[list[Word]]:
    """The rows with the price column put back where a crease lifted it a whole row. A slipped
    block starts at a line of only an amount, or at a named line whose amount belongs to the
    line under it, and ends at the first line whose price column has none: every price column
    of the block, with its counts, goes one line down. Either arithmetic must prove it, a count
    line in the block reading `price x count` and the count times the price only after the
    move, or the paper's geometry: the price column runs as steadily beside the names as above
    and below the block only after the move. Lower blocks go first, so a block above measures
    against rows already put back."""
    split = [_split(row) for row in rows]
    for top in reversed(range(len(split))):
        name, column = split[top]
        if not _has_amount(column):
            continue
        bottom = next((i for i in range(top + 1, len(rows)) if not _has_amount(split[i][1])), None)
        if bottom is None or not all(split[i][0] for i in range(top + 1, bottom + 1)):
            continue
        last, own = split[bottom]
        block = [
            *((split[i][0], split[i - 1][1]) for i in range(top + 1, bottom)),
            # The last line keeps its own count, or a number of its name (`BABYMILCH 2`), but
            # not a scrap of the amount below it.
            (
                last,
                (own if _COUNT_LINE.search(text(last)) or _counts(own) else [])
                + split[bottom - 1][1],
            ),
        ]
        # A named line that loses its amount stays, as a weight line under its item does.
        moved_split = [*split[:top], *([(name, [])] if name else []), *block, *split[bottom + 1 :]]
        moved = [words + amounts for words, amounts in moved_split]
        if any(_adds_up(rows[i]) for i in range(top, bottom + 1)):
            continue
        # A count line may prove a block that starts at a lone amount, but a named line under a
        # lifted block would take its amount from the row above as gladly: geometry alone moves it.
        proven = not name and any(_adds_up(words + amounts) for words, amounts in block)
        steadier = _steady(split, top, bottom, block)
        if proven or (steadier and not _steady(split, top, bottom, split[top:bottom])):
            return reseated(moved)
    return rows


def _split(row: list[Word]) -> tuple[list[Word], list[Word]]:
    """The row's name and its price column: the trailing amounts, counts and their scraps."""
    n = len(row)
    while n and any(
        pattern.fullmatch(row[n - 1].text) for pattern in (_AMOUNT_WORD, _COUNT_WORD, _COLUMN_SCRAP)
    ):
        n -= 1
    return row[:n], row[n:]


def _counts(column: list[Word]) -> bool:
    return all(_COUNT_WORD.fullmatch(word.text) for word in column)


def _has_amount(column: list[Word]) -> bool:
    return _COLUMN_AMOUNT.search(text(column)) is not None


def _offset(name: list[Word], column: list[Word]) -> float | None:
    """How far the row's price column sits below its name on the photo."""
    if not name or not _has_amount(column):
        return None
    return median(word.y for word in column) - median(word.y for word in name)


def _steady(
    split: list[tuple[list[Word], list[Word]]],
    top: int,
    bottom: int,
    block: list[tuple[list[Word], list[Word]]],
) -> bool:
    """Whether the price columns of `block`, standing for the rows from `top` to `bottom`,
    follow their names as steadily as the rows above and below. On curled paper the column
    drifts against the names a little from row to row, but a price a whole row off its name
    breaks the run."""
    above = next((o for i in reversed(range(top)) if (o := _offset(*split[i])) is not None), None)
    below = next(
        (o for i in range(bottom + 1, len(split)) if (o := _offset(*split[i])) is not None), None
    )
    levels = [median(word.y for word in name) for name, _ in split if name]
    if above is None or below is None or len(levels) < 2:
        return False
    pitch = median(b - a for a, b in pairwise(levels))
    offsets = [_offset(*row) for row in block]
    steps = [above, *(o for o in offsets if o is not None), below]
    return (
        pitch > 0
        and any(o is not None for o in offsets)
        and all(abs(b - a) < pitch / 2 for a, b in pairwise(steps))
    )


def _adds_up(row: list[Word]) -> bool:
    """Whether a count line's amount is its count times its price."""
    found = _COUNTED.search(text(row))
    return found is not None and int(found["count"]) * cents(found["price"]) == cents(
        found["amount"]
    )


def stitch(pages: list[list[PhotoLine]]) -> list[PhotoLine]:
    """The pages as one receipt: each page without the lines that the receipt so far ends with.
    Screenshots overlap by a line or so, and the longest overlap wins, so an item bought twice
    keeps its second line when only the first is on both screenshots."""
    receipt: list[PhotoLine] = []
    for page in pages:
        receipt_texts = [line.text for line in receipt]
        page_texts = [line.text for line in page]
        overlap = max(
            n
            for n in range(min(len(receipt_texts), len(page_texts)) + 1)
            if receipt_texts[len(receipt_texts) - n :] == page_texts[:n]
        )
        receipt += page[overlap:]
    return receipt
