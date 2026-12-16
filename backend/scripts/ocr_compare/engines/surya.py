"""Surya OCR 0.17.1 with PyTorch on the CPU: its line detector, then its foundation model reading
each detected line.

0.17.1 is the last release that runs in this process. From 0.20 on ("Surya 2"), Surya is a
block-level VLM that only talks to an inference server it spawns (llama.cpp's `llama-server` on
a CPU) and returns layout blocks as HTML, not lines.

Settings:
- Surya's defaults otherwise: float32 on the CPU, recognition batches of 8, detection at 96 DPI
  equivalent and recognition at the image's own resolution.
- `ocr_without_boxes`: the line's box is the detector's polygon either way, so predicting
  character boxes would only cost time.
- No math mode: a receipt has no formulas, and math mode can write numbers as LaTeX.
- No language setting: this Surya recognizes all its languages at once.

On small print, as on a whole-receipt photo, the detector often finds a block of several lines
as one box, and the recognizer then separates the lines with `<br>` or a newline. Surya's
character boxes do not help place them (on CPU every character of a block gets the block's
box), so such a box is cut into that many equal strips, one box per line, so lines never run
together. The strips run the way the page's single-line boxes of 3 characters or more mostly
run: across on an upright page, top to bottom on a sideways one, where they stay tall so the
pipeline's `sideways` check, which counts the same boxes, still turns the photo.
Surya writes bold or italic print as HTML tags. They are removed and entities unescaped. A box's
score is Surya's own line confidence, the mean of its characters' probabilities; the strips of
a block share it. With `det=False` the whole crop is given to the recognizer as one line box,
without detection, and its lines are joined with a space."""

import os
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1]))
from protocol import THREADS, limit_threads, serve

limit_threads()
os.environ.setdefault("TORCH_DEVICE", "cpu")
os.environ.setdefault("DISABLE_TQDM", "true")

TASK = "ocr_without_boxes"
BREAK = re.compile(r"<br\s*/?>|\n")
TAGS = re.compile(r"</?(?:b|i|u|s|em|strong|sup|sub|small|mark|del|math)\b[^>]*>")


def load():
    import torch
    from surya.detection import DetectionPredictor
    from surya.foundation import FoundationPredictor
    from surya.recognition import RecognitionPredictor

    torch.set_num_threads(THREADS)
    return RecognitionPredictor(FoundationPredictor()), DetectionPredictor()


def printed_lines(text):
    """The printed lines of one recognized box, without markup."""
    from html import unescape

    lines = (unescape(TAGS.sub("", part)).strip() for part in BREAK.split(text))
    return [line for line in lines if line]


def tall(corners):
    xs, ys = [x for x, _ in corners], [y for _, y in corners]
    return max(ys) - min(ys) > max(xs) - min(xs)


def strips(corners, n, upright):
    """The box cut into `n` equal strips, each clockwise from its top left like the box: stacked
    top to bottom on an upright page, side by side on a sideways one."""
    top_left, top_right, bottom_right, bottom_left = corners

    def between(a, b, f):
        return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]

    cuts = [i / n for i in range(n + 1)]
    if upright:
        left = [between(top_left, bottom_left, f) for f in cuts]
        right = [between(top_right, bottom_right, f) for f in cuts]
        return [[left[i], right[i], right[i + 1], left[i + 1]] for i in range(n)]
    top = [between(top_left, top_right, f) for f in cuts]
    bottom = [between(bottom_left, bottom_right, f) for f in cuts]
    return [[top[i], top[i + 1], bottom[i + 1], bottom[i]] for i in range(n)]


def clockwise(points):
    """Corners clockwise from the top left, ordered like RapidOCR orders them: the two leftmost
    points are the left edge, each edge top point first."""
    pixels = sorted((float(x), float(y)) for x, y in points)
    (top_left, bottom_left), (top_right, bottom_right) = (
        sorted(pixels[:2], key=lambda p: p[1]),
        sorted(pixels[2:], key=lambda p: p[1]),
    )
    return [list(top_left), list(top_right), list(bottom_right), list(bottom_left)]


def boxes(engine, image, det):
    recognizer, detector = engine
    w, h = image.size
    if det:
        (result,) = recognizer([image], task_names=[TASK], det_predictor=detector, math_mode=False)
    else:
        (result,) = recognizer([image], task_names=[TASK], bboxes=[[[0, 0, w, h]]], math_mode=False)
    if not det:
        texts = [t for line in result.text_lines for t in printed_lines(line.text)]
        if not texts:
            return []
        score = result.text_lines[0].confidence
        return [(" ".join(texts), [[0, 0], [w, 0], [w, h], [0, h]], score)]
    read = [
        (printed_lines(line.text), clockwise(line.polygon), line.confidence)
        for line in result.text_lines
    ]
    single = [tall(corners) for texts, corners, _ in read if len(texts) == 1 and len(texts[0]) >= 3]
    upright = sum(single) * 2 <= len(single)
    found = []
    for texts, corners, score in read:
        if texts:
            pieces = strips(corners, len(texts), upright) if len(texts) > 1 else [corners]
            found.extend((text, piece, score) for text, piece in zip(texts, pieces, strict=True))
    return found


if sys.argv[1:] == ["--download"]:
    load()
else:
    serve(load, boxes=boxes)
