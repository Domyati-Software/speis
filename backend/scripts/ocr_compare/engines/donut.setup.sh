#!/usr/bin/env bash
# Recreates the Donut (CORD v2) engine environment from nothing: a CPU-only torch, transformers,
# and the naver-clova-ix/donut-base-finetuned-cord-v2 weights in the Hugging Face cache.
set -euo pipefail

VENV="$HOME/.cache/speis-ocr-compare/donut"
PY="$VENV/bin/python"

rm -rf "$VENV"
uv venv --python 3.12 "$VENV"
uv pip install --python "$PY" --index-url https://download.pytorch.org/whl/cpu torch==2.9.1
uv pip install --python "$PY" "transformers==4.57.3" "sentencepiece==0.2.1" "protobuf==6.33.2" \
    "pillow==12.0.0" "huggingface_hub[hf_xet]"
"$PY" -c 'from huggingface_hub import snapshot_download; print(snapshot_download("naver-clova-ix/donut-base-finetuned-cord-v2", revision="8003d433113256b4ce3a0f5bf604b29ff78a7451"))'
