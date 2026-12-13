#!/usr/bin/env bash
set -euo pipefail

output="$PWD/frontend/src"
if [[ ${1:-} == --check ]]; then
  output=$(mktemp -d)
  trap 'rm -rf "$output"' EXIT
  mkdir -p "$output"/{api,ui}
fi

(cd backend && uv run --no-sync litestar schema openapi --output "$output/api/openapi.json")
cd frontend
pnpm openapi-typescript "$output/api/openapi.json" -o "$output/api/schema.d.ts" --default-non-nullable false
pnpm food-icons "$output/ui/foodIcons.gen.ts"

if [[ ${1:-} == --check ]]; then
  for file in api/openapi.json api/schema.d.ts ui/foodIcons.gen.ts; do
    cmp "src/$file" "$output/$file" || {
      echo "Run mise run gen-api and commit the regenerated files." >&2
      exit 1
    }
  done
fi
