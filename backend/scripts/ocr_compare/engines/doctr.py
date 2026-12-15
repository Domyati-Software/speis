"""Mindee's docTR with PyTorch on the CPU: the `fast_base` text detector and the multilingual
PARSeq recognizer that docTR's maintainer publishes on the Hugging Face hub (its vocabulary has
ä ö ü ß € and the rest of Latin-script Europe; docTR's built-in recognizers only know French).

Settings, as RapidOCR runs in production:
- Rotated boxes (`assume_straight_pages=False`), so an angled photo keeps its slope.
- No page or crop orientation classifier: the pipeline turns pages itself, and production
  RapidOCR runs without its classifier too.
- Detection at docTR's own input size (1024 px long edge, aspect ratio kept).

docTR finds words. Its document builder groups them into lines and splits a line where words
are further apart than `paragraph_break` (3.5% of the page width), which gives one box per
printed column, as RapidOCR does. With `det=False` only the recognizer reads the crop.

A word's confidence is its least sure character's probability (docTR's choice for its CRNN
models), not PARSeq's default mean: PARSeq reads upside-down text as fluent junk, and with the
mean an upside-down EDEKA photo scored 0.94, above the 0.9 under which the pipeline turns a page.
With the minimum, upright pages score 0.93 to 1.00 and upside-down ones 0.60 to 0.72. A box's
score is the mean of its words' confidences, weighted by their length."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1]))
from protocol import THREADS, limit_threads, serve

limit_threads()

RECOGNIZER = "Felix92/doctr-torch-parseq-multilingual-v1"
DETECTOR = "fast_base"


def load():
    import torch
    from doctr.models import from_hub, ocr_predictor

    torch.set_num_threads(THREADS)
    return ocr_predictor(
        det_arch=DETECTOR,
        reco_arch=from_hub(RECOGNIZER),
        pretrained=True,
        assume_straight_pages=False,
        disable_page_orientation=True,
        disable_crop_orientation=True,
        confidence_aggregation="min",
    ).eval()


def clockwise(points, width, height):
    """Pixel corners clockwise from the top left, ordered like RapidOCR orders them: the two
    leftmost points are the left edge, each edge top point first."""
    pixels = sorted((x * width, y * height) for x, y in points)
    (top_left, bottom_left), (top_right, bottom_right) = (
        sorted(pixels[:2], key=lambda p: p[1]),
        sorted(pixels[2:], key=lambda p: p[1]),
    )
    return [list(top_left), list(top_right), list(bottom_right), list(bottom_left)]


def boxes(engine, image, det):
    import numpy as np
    import torch

    page = np.asarray(image)
    with torch.inference_mode():
        if not det:
            ((text, score),) = engine.reco_predictor([page])
            if not text:
                return []
            w, h = image.size
            return [(text, [[0, 0], [w, 0], [w, h], [0, h]], score)]
        document = engine([page])
    w, h = image.size
    found = []
    for block in document.pages[0].blocks:
        for line in block.lines:
            words = [word for word in line.words if word.value]
            if not words:
                continue
            characters = sum(len(word.value) for word in words)
            score = sum(word.confidence * len(word.value) for word in words) / characters
            text = " ".join(word.value for word in words)
            found.append((text, clockwise(line.geometry, w, h), score))
    return found


if sys.argv[1:] == ["--download"]:
    load()
else:
    serve(load, boxes=boxes)
