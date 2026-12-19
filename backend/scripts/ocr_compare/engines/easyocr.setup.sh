#!/usr/bin/env bash
# Recreates the EasyOCR environment from nothing: CPU-only torch, EasyOCR and its CRAFT and
# latin_g2 weights, which land in $VENV/easyocr-models.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
VENV="$HOME/.cache/speis-ocr-compare/easyocr"
rm -rf "$VENV"
uv venv --python 3.12 "$VENV"
uv pip install --python "$VENV/bin/python" --index-url https://download.pytorch.org/whl/cpu \
  torch==2.15.0 torchvision==0.29.2
uv pip install --python "$VENV/bin/python" easyocr==1.7.2
# The engine loads its models and exits when stdin closes, which downloads the weights.
"$VENV/bin/python" -P "$HERE/easyocr.py" < /dev/null
