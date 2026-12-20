#!/usr/bin/env bash
# Recreates the PaddleOCR environment from nothing: CPU PaddlePaddle, PaddleOCR 3 and the
# PP-OCRv6 medium weights, which land in $VENV/paddlex.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
VENV="$HOME/.cache/speis-ocr-compare/paddleocr"
rm -rf "$VENV"
uv venv --python 3.12 "$VENV"
# PaddlePaddle 3.3.x fails in the oneDNN detector on CPU ("ConvertPirAttribute2RuntimeAttribute
# not support pir::ArrayAttribute<pir::DoubleAttribute>"). 3.2.2 runs it.
uv pip install --python "$VENV/bin/python" paddlepaddle==3.2.2 paddleocr==3.8.0
# The engine loads its models and exits when stdin closes, which downloads the weights.
"$VENV/bin/python" -P "$HERE/paddleocr.py" < /dev/null
