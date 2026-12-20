"""PaddleOCR 3 on PaddlePaddle's CPU inference, with the PP-OCRv6 medium models: the library's
default for `lang="de"` and the largest PP-OCRv6 tier. Production runs the small PP-OCRv6 models
on ONNX through RapidOCR, so this measures what the bigger models of the same family buy.

Settings follow `speis.receipts.photo.load_engine`: detection scales the long edge to at most
1600 px, and every classifier is off (document orientation, unwarping, text line orientation),
because the pipeline turns photos itself and unwarping would move the boxes off the image it
was given. Scores are the recognizer's mean character probability, as in RapidOCR."""

import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1]))
from protocol import THREADS, limit_threads, serve

limit_threads()
# Weights live inside the engine's environment, and PaddleX skips its network check of the
# model hosts once they are there.
os.environ.setdefault("PADDLE_PDX_CACHE_HOME", str(Path(sys.prefix) / "paddlex"))
os.environ.setdefault("PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK", "True")

DETECT_EDGE = 1600


def load():
    from paddleocr import PaddleOCR

    return PaddleOCR(
        lang="de",
        ocr_version="PP-OCRv6",
        device="cpu",
        cpu_threads=THREADS,
        use_doc_orientation_classify=False,
        use_doc_unwarping=False,
        use_textline_orientation=False,
        text_det_limit_type="max",
        text_det_limit_side_len=DETECT_EDGE,
    )


def boxes(engine, image, det):
    import numpy as np

    # PaddleX takes arrays as OpenCV reads them: BGR.
    bgr = np.ascontiguousarray(np.asarray(image)[:, :, ::-1])
    if not det:
        # The pipeline's own recognizer, so a crop costs no second copy of the model.
        recognizer = engine.paddlex_pipeline.text_rec_model
        found = next(iter(recognizer.predict(bgr)))
        if not found["rec_text"]:
            return []
        w, h = image.size
        return [(found["rec_text"], [[0, 0], [w, 0], [w, h], [0, h]], found["rec_score"])]
    (found,) = engine.predict(bgr)
    return [
        (text, poly.tolist(), score)
        for text, poly, score in zip(
            found["rec_texts"], found["rec_polys"], found["rec_scores"], strict=True
        )
    ]


serve(load, boxes=boxes)
