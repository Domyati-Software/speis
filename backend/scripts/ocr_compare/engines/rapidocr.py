"""Production RapidOCR, configured by `speis.receipts.photo.load_engine`. Runs in the backend's
own environment."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1]))
from protocol import limit_threads, serve

limit_threads()


def load():
    from speis.receipts.photo import load_engine

    return load_engine()


def boxes(engine, image, det):
    result = engine(image, use_det=det, use_cls=False)
    if not result.txts:
        return []
    if not det:
        w, h = image.size
        return [(result.txts[0], [[0, 0], [w, 0], [w, h], [0, h]], result.scores[0])]
    return [
        (text, box.tolist(), score)
        for text, box, score in zip(result.txts, result.boxes, result.scores, strict=True)
    ]


serve(load, boxes=boxes)
