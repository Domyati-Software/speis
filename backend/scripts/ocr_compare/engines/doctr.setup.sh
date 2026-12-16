#!/usr/bin/env bash
# Recreates the docTR environment from nothing: CPU-only PyTorch, docTR, and its pretrained weights.
set -euo pipefail
VENV="$HOME/.cache/speis-ocr-compare/doctr"
rm -rf "$VENV"
uv venv --python 3.12 "$VENV"
PY="$VENV/bin/python"
uv pip install --python "$PY" --index-url https://download.pytorch.org/whl/cpu torch torchvision
uv pip install --python "$PY" "python-doctr==1.2.0"
# Download the weights once, so the first measured run does not.
"$PY" -P "$(dirname "$0")/doctr.py" --download
