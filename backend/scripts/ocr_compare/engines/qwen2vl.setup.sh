#!/usr/bin/env bash
# Recreates the qwen2vl engine's environment from nothing: Qwen2.5-VL-3B-Instruct through
# Hugging Face transformers on CPU-only PyTorch, and its weights in the Hugging Face cache.
set -euo pipefail
VENV="$HOME/.cache/speis-ocr-compare/qwen2vl"
rm -rf "$VENV"
uv venv --python 3.12 "$VENV"
uv pip install --python "$VENV/bin/python" --index-url https://download.pytorch.org/whl/cpu torch==2.15.0 torchvision==0.29.2
uv pip install --python "$VENV/bin/python" transformers==5.27.1 accelerate==1.16.0 pillow==13.0.0 huggingface_hub==2.7.0
"$VENV/bin/hf" download Qwen/Qwen2.5-VL-3B-Instruct
