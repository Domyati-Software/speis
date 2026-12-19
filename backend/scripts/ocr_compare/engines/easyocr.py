"""EasyOCR 1.7 on CPU torch: the CRAFT detector and the `latin_g2` recognizer that German and
English share, with EasyOCR's CPU defaults (int8 dynamic quantization, greedy decoding).

Detection scales the long edge to at most 1600 px (`canvas_size`), the limit production gives
RapidOCR. EasyOCR joins neighbouring words of one row into a box itself (`width_ths`), and its
defaults keep receipt columns apart, so boxes come back as line segments like RapidOCR's.
EasyOCR's own confidence is the product of the character probabilities raised to 2/sqrt(n),
so 15 characters each read at 0.96 score 0.73. The pipeline's 0.9 cutoff for reading a photo
upside down is set on RapidOCR's mean character probability, so each box reports that mean
instead, while EasyOCR's contrast retry still compares its own score."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1]))
from protocol import THREADS, limit_threads, serve

limit_threads()

DETECT_EDGE = 1600
# Weights live inside the engine's environment.
MODELS = Path(sys.prefix) / "easyocr-models"


class Score(float):
    """EasyOCR's own confidence, carrying the mean probability of the characters read."""

    mean: float


def scored(probabilities):
    score = Score(probabilities.prod() ** (2.0 / len(probabilities) ** 0.5))
    score.mean = float(probabilities.mean())
    return score


def load():
    import easyocr
    import torch
    from easyocr import recognition

    torch.set_num_threads(THREADS)
    recognition.custom_mean = scored
    return easyocr.Reader(
        ["de", "en"], gpu=False, model_storage_directory=str(MODELS), verbose=False
    )


def boxes(engine, image, det):
    import numpy as np

    rgb = np.asarray(image)
    if not det:
        # No lists of boxes: EasyOCR recognizes the whole crop as one box.
        found = engine.recognize(rgb)
        if not found or not found[0][1]:
            return []
        w, h = image.size
        return [(found[0][1], [[0, 0], [w, 0], [w, h], [0, h]], found[0][2].mean)]
    return [
        (text, [[float(x), float(y)] for x, y in quad], score.mean)
        for quad, text, score in engine.readtext(rgb, canvas_size=DETECT_EDGE)
    ]


serve(load, boxes=boxes)
