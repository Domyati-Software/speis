#!/usr/bin/env bash
# Recreates the Surya environment from nothing: CPU-only PyTorch, Surya 0.17.1 (the last release
# that reads lines in-process; 0.20+ needs a spawned llama.cpp or vLLM server), and its weights.
set -euo pipefail
VENV="$HOME/.cache/speis-ocr-compare/surya"
rm -rf "$VENV"
uv venv --python 3.12 "$VENV"
PY="$VENV/bin/python"
uv pip install --python "$PY" --index-url https://download.pytorch.org/whl/cpu torch torchvision
# Surya 0.17.1 was built against transformers 4.x and imports requests without declaring it.
uv pip install --python "$PY" "surya-ocr==0.17.1" "transformers>=4.56.1,<5" requests
"$PY" -P "$(dirname "$0")/surya.py" --download
