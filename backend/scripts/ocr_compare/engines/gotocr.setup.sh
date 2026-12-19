#!/usr/bin/env bash
# Recreates the gotocr engine's environment from nothing: GOT-OCR 2.0 through its Hugging Face
# transformers integration on CPU-only PyTorch, and its weights in the Hugging Face cache.
set -euo pipefail
VENV="$HOME/.cache/speis-ocr-compare/gotocr"
rm -rf "$VENV"
uv venv --python 3.12 "$VENV"
uv pip install --python "$VENV/bin/python" --index-url https://download.pytorch.org/whl/cpu torch==2.15.0 torchvision==0.29.2
uv pip install --python "$VENV/bin/python" transformers==5.27.1 accelerate==1.16.0 pillow==13.0.0 huggingface_hub==2.7.0
"$VENV/bin/hf" download stepfun-ai/GOT-OCR-2.0-hf
