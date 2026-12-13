#!/usr/bin/env bash
set -euo pipefail

# Local runs have a single database. Each concurrent suite migrates and resets its own.
if [[ -z ${CI_TEST_POSTGRES:-} ]]; then
  exec uv run --no-sync pytest "$@"
fi

TEST_DATABASE_URL="$CI_TEST_POSTGRES/speis_test" \
  uv run --no-sync pytest -m 'not ocr' -o cache_dir=.pytest_cache/standard "$@" &
standard=$!
TEST_DATABASE_URL="$CI_TEST_POSTGRES/speis_test_ocr" \
  uv run --no-sync pytest -m ocr -o cache_dir=.pytest_cache/ocr "$@" &
ocr=$!

# Wait for both so a successful suite cannot hide a failure in the other.
status=0
wait "$standard" || status=$?
wait "$ocr" || status=$?
exit "$status"
