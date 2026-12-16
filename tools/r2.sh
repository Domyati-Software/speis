#!/usr/bin/env bash
# The aws CLI against R2 with the learning workflow's own token from .env, which mise loads. The
# server's token reaches only the receipts bucket.
set -euo pipefail

for name in R2_LEARN_ACCESS_KEY_ID R2_LEARN_SECRET_ACCESS_KEY R2_ENDPOINT; do
  [[ -n ${!name:-} ]] || { echo "$name is not set: add it to .env" >&2; exit 1; }
done
AWS_ACCESS_KEY_ID="$R2_LEARN_ACCESS_KEY_ID" AWS_SECRET_ACCESS_KEY="$R2_LEARN_SECRET_ACCESS_KEY" \
  AWS_DEFAULT_REGION=auto exec aws --endpoint-url "$R2_ENDPOINT" "$@"
