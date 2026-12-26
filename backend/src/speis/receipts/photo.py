"""Receipt photos and screenshots as text. Runs in a worker process like `pdf.py`, and only the
worker imports the OCR engine: it holds about 500 MB while it reads."""

import ctypes
import os
import re
from collections.abc import Callable, Iterable
from heapq import nsmallest
from io import BytesIO
from itertools import pairwise
from math import ceil, floor
from pathlib import Path
from statistics import median
from typing import Any, NamedTuple

import anyio
from msgspec import Struct
from msgspec.structs import replace
from PIL import Image, ImageOps

from speis.receipts.columns import reseated, text
from speis.receipts.generic import parse_document
from speis.receipts.letters import printed, settled
from speis.receipts.lines import AmountMissing, NotAReceipt, NotGrocery, named
from speis.receipts.locate import PhotoBox
from speis.receipts.stores import StoreReceipt, read_receipt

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
# JPEG segments that say how to show the picture: JFIF, the colour profile and Adobe's transform.
_PLAIN_SEGMENTS = {"APP0", "APP2", "APP14"}
OCR_THREADS = min(4, os.process_cpu_count() or 1)
# OCR holds hundreds of MB (see below), so one image is read at a time, by a photo upload or by
# receipt collection, and the others wait their turn.
OCR_LIMITER = anyio.CapacityLimiter(1)
# glibc keeps memory that OCR freed until the worker exits. Other C libraries have no call for it.
_malloc_trim = getattr(ctypes.CDLL(None), "malloc_trim", None)

# PP-OCRv5's recognition model for Latin letters, from RapidOCR's model list, Apache 2.0. It
# knows German letters better than the engine's own model, and others worse.
LATIN_MODEL = Path(__file__).with_name("models") / "latin_PP-OCRv5_rec_mobile.onnx"
_engine: Any = None
_latin: Any = None
_tuned_session_options: Any = None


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
        return Photo(_shrunk_jpeg(image), "image/jpeg", "jpg")


def to_keep(photo: Photo) -> bytes:
    """The photo as a waiting receipt keeps it: a JPEG of at most LONG_EDGE without metadata such
    as the place it was taken. A phone sends it so already, and then it stays as it is."""
    with opened(photo.content) as image:
        segments = {name for name, _ in getattr(image, "applist", [])}
        if image.format == "JPEG" and max(image.size) <= LONG_EDGE and segments <= _PLAIN_SEGMENTS:
            return photo.content
        return _shrunk_jpeg(image)


def _shrunk_jpeg(image: Image.Image) -> bytes:
    image.draft("RGB", (LONG_EDGE, LONG_EDGE))
    shrunk = ImageOps.exif_transpose(image).convert("RGB")
    shrunk.thumbnail((LONG_EDGE, LONG_EDGE))
    # Pillow writes a comment it read back into the JPEG.
    shrunk.info.clear()
    out = BytesIO()
    shrunk.save(out, "JPEG", quality=90)
    return out.getvalue()


class Word(Struct, frozen=True):
    """A box of text that OCR found: its middle, size, and how far its top edge falls per
    pixel to the right, 0 on a level photo. Those and its `corners` are pixels of the image OCR
    read. `boxes` is where the word is on the uploads: twice when two screenshots show its line."""

    text: str
    x: float
    y: float
    height: float
    slope: float = 0.0
    width: float = 0.0
    corners: tuple[tuple[float, float], ...] = ()
    boxes: tuple[PhotoBox, ...] = ()


class Frame(Struct, frozen=True):
    """Where an image that OCR reads lies on its upload. `turn` is how many degrees
    counter-clockwise the upload was turned to stand upright. On the turned upload, as fractions
    of its size, the image starts at `left`, `top` and one of its pixels is `dx` by `dy`."""

    page: int
    turn: int
    dx: float
    dy: float
    left: float = 0.0
    top: float = 0.0

    @classmethod
    def whole(cls, image: Image.Image, page: int, turn: int) -> "Frame":
        return cls(page, turn, 1 / image.width, 1 / image.height)

    def box(self, corners: Any) -> PhotoBox:
        """`corners` in pixels of the image, clockwise from the top left of the text."""
        a, b, c, d = (self._on_upload(float(x), float(y)) for x, y in corners)
        return PhotoBox(self.page, (a, b, c, d))

    def _on_upload(self, x: float, y: float) -> tuple[float, float]:
        u, v = self.left + x * self.dx, self.top + y * self.dy
        across, down = {0: (u, v), 90: (1 - v, u), 180: (1 - u, 1 - v), 270: (v, 1 - u)}[self.turn]
        return round(min(max(across, 0.0), 1.0), 4), round(min(max(down, 0.0), 1.0), 4)


class Read(NamedTuple):
    """One OCR pass: each box's text and corners, and the median score of the boxes."""

    boxes: list[tuple[str, Any]]
    score: float


class Upright(NamedTuple):
    """An upload turned `turn` degrees counter-clockwise, and what OCR finds on it."""

    image: Image.Image
    read: Read
    turn: int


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
            words, image, frame = upright(content, i)
            page = page_lines(
                words,
                image.height,
                cut_top=i > 0,
                cut_bottom=i < last,
                image=image if last == 0 else None,
            )
            if last == 0:
                names = item_names(page)
                if names is None:
                    # Not proofread: the boxes of its second detection lie on another image.
                    page = retry_photo(image, words, page, frame)
                else:
                    page = proofread(image, page, names)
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


def retry_photo(
    image: Image.Image, words: list[Word], page: list[PhotoLine], frame: Frame
) -> list[PhotoLine]:
    """Read a photo again that no receipt parser can read: a small photo enlarged, a larger one
    cut to its text. Detection weighs the whole photo, so the faint print of a receipt that fills
    little of it, beside blank paper or a painted-out footer, can go unseen. dm-blurry loses its
    whole price column so."""
    if not page:
        return page
    size = (image.width * 3 // 2, image.height * 3 // 2)
    if max(size) <= DETECT_EDGE:
        again = image.resize(size, Image.Resampling.BICUBIC)
        frame = Frame.whole(again, frame.page, frame.turn)
    else:
        pad = 3 * median(word.height for word in words)
        left = max(0, floor(min(word.x - word.width / 2 for word in words) - pad))
        top = max(0, floor(min(word.y - word.height / 2 for word in words) - pad))
        right = min(image.width, ceil(max(word.x + word.width / 2 for word in words) + pad))
        bottom = min(image.height, ceil(max(word.y + word.height / 2 for word in words) + pad))
        again = image.crop((left, top, right, bottom))
        frame = replace(frame, left=left * frame.dx, top=top * frame.dy)
    retried_words = [box_word(text, box, frame) for text, box in ocr(again).boxes]
    retried = page_lines(retried_words, again.height, cut_top=False, cut_bottom=False, image=again)
    return page if item_names(retried) is None else retried


def item_names(page: list[PhotoLine]) -> tuple[str, ...] | None:
    """The names of the items a parser finds on the page. A receipt without groceries has none,
    and `None` says that the page reads as no receipt."""
    try:
        receipt = read_receipt("\n".join(line.text for line in page), "photo", proven_only=True)
    except NotGrocery:
        return ()
    except NotAReceipt:
        return None
    return tuple(line.name for line in receipt.lines)


def upright(content: bytes, page: int) -> tuple[list[Word], Image.Image, Frame]:
    """What OCR finds on upload `page` turned upright, the image it read, and where that lies."""
    image, read, turn = upright_image(content)
    frame = Frame.whole(image, page, turn)
    return [box_word(printed(text), box, frame) for text, box in read.boxes], image, frame


def proofread(image: Image.Image, page: list[PhotoLine], names: tuple[str, ...]) -> list[PhotoLine]:
    """`page` after a second look at the `names` of its items, by a model that knows German
    letters, see `settled`. Only a line with a column that ends with one of them is read again,
    such as `PIZZA SALAME HO` with its price to the right, so the line of the store and the total
    stay as they were read, unless a name ends a column of theirs too."""
    if drawn(image):
        return page
    names = tuple(name.upper() for name in names)
    words = [
        word
        for line in page
        if any(column.upper().endswith(names) for column in line.text.split("  "))
        for word in line.words
        if named(word.text)
    ]
    if not words:
        return page
    spelled = {
        word: replace(word, text=settled(word.text, second))
        for word, second in zip(words, second_read(image, words), strict=True)
    }
    rows = [[spelled.get(word, word) for word in line.words] for line in page]
    # A total that `recover_total` repaired has another text than its words.
    return [
        line if row == line.words else PhotoLine(text(row), row)
        for line, row in zip(page, rows, strict=True)
    ]


def drawn(image: Image.Image) -> bool:
    """Whether a computer drew the image, as a screenshot or a page of a PDF: more than half of it
    is exactly one grey. A camera's noise spreads even blank paper over many. Its letters are
    sharp, so a second look at them changes nothing."""
    return max(image.convert("L").histogram()) * 2 > image.width * image.height


def second_read(image: Image.Image, words: list[Word]) -> tuple[str, ...]:
    """What the model for Latin letters reads in the box of each word, nothing where it is unsure:
    the letters of the row below can reach into a box, and their tops look like periods."""
    import numpy
    from rapidocr.utils.process_img import get_rotate_crop_image

    pixels = numpy.asarray(image)[:, :, ::-1]
    crops = [
        get_rotate_crop_image(pixels, numpy.array(word.corners, numpy.float32)) for word in words
    ]
    read = get_latin().recognize_txt(crops)
    return tuple(
        text if score >= SURE else "" for text, score in zip(read.txts, read.scores, strict=True)
    )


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


def upright_image(content: bytes) -> Upright:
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
    turn = 0
    if sideways(read.boxes):
        # A quarter turn counter-clockwise: a receipt whose top pointed right is upright now,
        # one whose top pointed left is upside down.
        image = image.rotate(90, expand=True)
        turn = 90
        read = ocr(image)
    if read.score < SURE:
        turned = image.rotate(180)
        if (other := ocr(turned)).score > read.score:
            image, read, turn = turned, other, turn + 180
    return Upright(image, close_read(image, read), turn)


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
    preserve = None
    if compact:
        scale_x, scale_y = 2, 2
    elif stacked:
        try:
            parsed = read_receipt(
                "\n".join(map(text, reseated(lines(words)))), "photo", proven_only=True
            )
        except NotGrocery:
            return read
        except NotAReceipt:
            pass
        else:
            if parsed.missing is None:
                if (
                    parsed.price_note is None
                    or not parsed.total_cents
                    or not any(line.amount_cents for line in parsed.lines)
                ):
                    return read
                preserve = parsed
        scale_x, scale_y = 1, 2
    elif narrow and (sparse or height < SMALL_PRINT):
        scale_x, scale_y = 2, 2
    elif sparse and span <= image.width / 2:
        scale_x, scale_y = 1, 1
    else:
        return read
    stretched = Read(
        _bands(image, xs, ys, height, (scale_x, scale_y), compact=compact, sparse=sparse),
        read.score,
    )
    first = stretched if len(stretched.boxes) > len(read.boxes) else read
    if not stacked or compact:
        return first
    # Stretched rows of a small, blurry photo can still lose the price column's commas
    # (`3189 A`). Enlarged both ways the amounts read whole. A reread is kept only when its
    # amounts come closer to the total this read printed, so a reread that loses prices,
    # overshoots or misreads the total itself does not win.
    sums = _sums(first)
    if sums is None and first is stretched:
        # A reread that finds more boxes but loses every amount is no closer.
        first, sums = read, _sums(read)
    if sums is None or not sums.short:
        return _keep_rows(read, first, preserve)
    rereads = [lambda: stretched] if first is read else []
    rereads.append(
        lambda: Read(
            _bands(image, xs, ys, height, (2, 2), compact=compact, sparse=sparse), read.score
        )
    )
    best = _closest(sums.observed + sums.short, first, sums.short, rereads)
    return _keep_rows(read, best, preserve)


def _keep_rows(read: Read, best: Read, preserve: StoreReceipt | None) -> Read:
    """Keep the original rows unless the same basket has stronger price evidence.
    A crushed column can corrupt quantities and spellings as well as amounts."""
    if preserve is None or best is read:
        return best
    candidate = _parse_read(best)
    if (
        candidate is None
        or candidate.total_cents != preserve.total_cents
        or candidate.store != preserve.store
        or candidate.missing is not None
        or len(candidate.lines) != len(preserve.lines)
    ):
        return read
    if candidate.price_note is None:
        # Keep the wider crop of an unchanged name for proofreading. A tighter
        # box can cut off the period at the end of an abbreviation.
        names = {line.name for line in candidate.lines}
        original = {s: box for s, box in read.boxes if s.upper() in names}
        for i, (label, box) in enumerate(best.boxes):
            if (old := original.get(label)) is None:
                continue
            first, second = box_word(label, old), box_word(label, box)
            if abs(first.y - second.y) < second.height / 2 and first.width > second.width:
                best.boxes[i] = label, old
        return best

    if all(
        a.units == b.units and re.sub(r"\W", "", a.name) == re.sub(r"\W", "", b.name)
        for a, b in zip(candidate.lines, preserve.lines, strict=True)
    ):
        return best

    # A still-incomplete price column must improve both amounts and quantities
    # to justify changing an existing name or count.
    def evidence(receipt: StoreReceipt) -> tuple[int, int]:
        priced = [row for row in receipt.lines if row.amount_cents is not None]
        return len(priced), sum(row.units > 1 for row in priced)

    prices, counts = evidence(candidate)
    old_prices, old_counts = evidence(preserve)
    return best if prices > old_prices and counts > old_counts else read


def _closest(total: int, first: Read, gap: int, rereads: Iterable[Callable[[], Read]]) -> Read:
    """The read whose amounts come closest to `total`: `first`, `gap` cents off, unless a reread
    comes strictly closer. Each reread runs only while no read so far adds up exactly."""
    best = first
    for reread in rereads:
        if not gap:
            break
        candidate = reread()
        found = _gap(candidate, total)
        if found is not None and found < gap:
            best, gap = candidate, found
    return best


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


def _parse_read(read: Read) -> StoreReceipt | None:
    words = [box_word(text, box) for text, box in read.boxes]
    try:
        return read_receipt("\n".join(map(text, reseated(lines(words)))), "photo", proven_only=True)
    except NotAReceipt:
        return None


def _sums(read: Read) -> _Sums | None:
    parsed = _parse_read(read)
    if parsed is None:
        return None
    priced = [price for line in parsed.lines if (price := line.amount_cents) is not None]
    if not priced:
        return None
    match parsed.missing:
        case None:
            # A balanced read includes deposits and returns absent from the grocery rows.
            if parsed.total_cents is not None and parsed.price_note is None:
                return _Sums(parsed.total_cents, 0)
            observed = sum(priced)
            short = max(0, (parsed.total_cents or 0) - observed)
        case AmountMissing(cents=missing):
            short = missing
            observed = parsed.total_cents - short if parsed.total_cents else sum(priced)
        case _:
            return None
    return _Sums(observed, short)


def _gap(read: Read, total: int) -> int | None:
    """How many cents the amounts of `read` are off `total`, either way."""
    sums = _sums(read)
    return None if sums is None else abs(total - sums.observed)


def get_engine() -> Any:
    global _engine
    if _engine is None:
        _engine = load_engine()
    return _engine


def get_latin() -> Any:
    global _latin
    if _latin is None:
        # The engine tunes ONNX for both, see `load_engine`.
        get_engine()
        from rapidocr import RapidOCR

        _latin = RapidOCR(
            params={
                "EngineConfig.onnxruntime.intra_op_num_threads": OCR_THREADS,
                "Rec.model_path": str(LATIN_MODEL),
            }
        )
    return _latin


def ocr(image: Image.Image) -> Read:
    # RapidOCR keeps the previous call's flags on the worker's cached engine.
    result = get_engine()(image, use_det=True, use_cls=False)
    if result.boxes is None:
        return Read([], 0)
    return Read(list(zip(result.txts, result.boxes, strict=True)), median(result.scores))


def _tune_session_options(ort_session_cls: Any, onnxruntime: Any) -> None:
    global _tuned_session_options
    session_options = ort_session_cls._init_sess_opts
    if session_options is _tuned_session_options:
        return

    def tuned_session_options(cfg: Any) -> Any:
        options = session_options(cfg)
        options.enable_mem_pattern = False
        options.execution_mode = onnxruntime.ExecutionMode.ORT_SEQUENTIAL
        options.inter_op_num_threads = 1
        options.add_session_config_entry("session.intra_op.allow_spinning", "0")
        # Two 1x1 Conv nodes in PP-OCRv6_det_small trigger x86 subnormal assists after GELU.
        options.add_session_config_entry("session.set_denormal_as_zero", "1")
        return options

    _tuned_session_options = tuned_session_options
    ort_session_cls._init_sess_opts = staticmethod(tuned_session_options)


def load_engine() -> Any:
    import onnxruntime
    from rapidocr import RapidOCR
    from rapidocr.inference_engine.onnxruntime.main import OrtInferSession

    # ONNX keeps a memory plan for each image size it has seen, about 100 MB for each turn
    # of a sideways photo. RapidOCR has no setting for it or for the CPU tuning below.
    _tune_session_options(OrtInferSession, onnxruntime)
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


def box_word(text: str, box: Any, frame: Frame | None = None) -> Word:
    """A word from its box's corners, clockwise from the top left. A tilted box is taller than
    its text, so the height is that of its left and right edges. With the `frame` of the image it
    also knows its place on the upload."""
    (x0, y0), (x1, y1), (x2, y2), (x3, y3) = box
    return Word(
        text,
        x=float(x0 + x1 + x2 + x3) / 4,
        y=float(y0 + y1 + y2 + y3) / 4,
        height=float(y3 - y0 + y2 - y1) / 2,
        slope=float(y1 - y0) / max(float(x1 - x0), 1),
        width=float(x1 - x0 + x2 - x3) / 2,
        corners=tuple((float(x), float(y)) for x, y in box),
        boxes=(frame.box(box),) if frame else (),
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


_TAX_LETTERS = re.compile(r"\*?[A-Z8]{2,}")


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


def stitch(pages: list[list[PhotoLine]]) -> list[PhotoLine]:
    """The pages as one receipt: each page without the lines that the receipt so far ends with.
    Screenshots overlap by a line or so, and the longest overlap wins, so an item bought twice
    keeps its second line when only the first is on both screenshots. A line on both has the boxes
    of both."""
    receipt: list[PhotoLine] = []
    for page in pages:
        receipt_texts = [line.text for line in receipt]
        page_texts = [line.text for line in page]
        overlap = max(
            n
            for n in range(min(len(receipt_texts), len(page_texts)) + 1)
            if receipt_texts[len(receipt_texts) - n :] == page_texts[:n]
        )
        start = len(receipt) - overlap
        receipt[start:] = map(_seen_twice, receipt[start:], page)
        receipt += page[overlap:]
    return receipt


def _seen_twice(line: PhotoLine, again: PhotoLine) -> PhotoLine:
    """`line` with the boxes of `again` too. Both read the same, so their words pair up, except
    when OCR split one of them."""
    words = [
        replace(word, boxes=word.boxes + twin.boxes)
        for word, twin in zip(line.words, again.words, strict=False)
    ]
    return PhotoLine(line.text, words + line.words[len(words) :])
