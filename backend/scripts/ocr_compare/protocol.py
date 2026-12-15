"""How `run.py` talks to an OCR engine in its own process and virtual environment. Standard
library only, so every engine's environment can import it.

The engine process answers one JSON line per request on stdout:

- `{"op": "boxes", "png": <base64>, "det": true}` gets
  `{"boxes": [[text, 4 x [x, y], score], …]}`, the
  corners clockwise from the top left in the image's pixels. With `"det": false` the image is one
  cropped line, and the answer is at most one box covering it.
- `{"op": "page", "images": [<base64 JPEG>]}` gets `{"text": "…"}`, the lines of one photo or
  screenshot top to bottom, for engines that read a whole page at once. Columns on one printed
  line are joined by two spaces, as `speis.receipts.photo.text` joins boxes.

Anything a library prints goes to stderr, so it cannot break the protocol."""

import base64
import io
import json
import os
import sys
import time
from collections.abc import Callable
from typing import Any

# The production server has 2 vCPUs, and RapidOCR there runs 2 threads (`OCR_THREADS`).
THREADS = 2

type Box = tuple[str, list[list[float]], float]


def limit_threads() -> None:
    """Every engine gets the threads RapidOCR gets in production. Call before importing the
    engine's libraries."""
    for name in (
        "OMP_NUM_THREADS",
        "MKL_NUM_THREADS",
        "OPENBLAS_NUM_THREADS",
        "NUMEXPR_NUM_THREADS",
        "VECLIB_MAXIMUM_THREADS",
    ):
        os.environ[name] = str(THREADS)


def image(data: str) -> Any:
    from PIL import Image

    return Image.open(io.BytesIO(base64.b64decode(data))).convert("RGB")


def serve(
    load: Callable[[], Any],
    boxes: Callable[[Any, Any, bool], list[Box]] | None = None,
    page: Callable[[Any, list[bytes]], str] | None = None,
) -> None:
    """Load the engine once, then answer requests until stdin closes. `boxes(engine, image,
    det)` gets a PIL image, `page(engine, images)` the receipt's original files."""
    out = os.fdopen(os.dup(1), "w", buffering=1)
    os.dup2(2, 1)
    sys.stdout = sys.stderr
    start = time.perf_counter()
    engine = load()
    ops = [op for op, handler in (("boxes", boxes), ("page", page)) if handler]
    ready = {"ready": True, "ops": ops, "load_seconds": time.perf_counter() - start}
    out.write(json.dumps(ready) + "\n")
    for line in sys.stdin:
        request = json.loads(line)
        if request["op"] == "boxes" and boxes:
            found = boxes(engine, image(request["png"]), request.get("det", True))
            answer: dict[str, Any] = {
                "boxes": [
                    [text, [[float(x), float(y)] for x, y in quad], float(score)]
                    for text, quad, score in found
                ]
            }
        elif request["op"] == "page" and page:
            answer = {"text": page(engine, [base64.b64decode(i) for i in request["images"]])}
        else:
            answer = {"error": f"unsupported op {request['op']}"}
        out.write(json.dumps(answer) + "\n")
