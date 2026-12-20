---
name: dependency-updates
description: Review, troubleshoot, or configure Renovate dependency updates across backend (uv), frontend (pnpm), mise, Docker, and GitHub Actions. Use when handling Renovate PRs or updating renovate.json.
---

# Dependency updates with Renovate

[renovate.json](../../renovate.json) manages all dependency ecosystems in Speis:

| Ecosystem | Files | Grouping |
| --- | --- | --- |
| Python (`pep621` / `uv`) | `backend/pyproject.toml`, `backend/uv.lock` | Non-major grouped as `backend dependencies` |
| JavaScript (`npm` / `pnpm`) | `frontend/package.json`, `frontend/pnpm-lock.yaml` | Non-major grouped as `frontend dependencies`; `@tanstack/react-{router,start}` grouped as `tanstack` |
| GitHub Actions | `.github/workflows/*.yml` | SHA-pinned (`helpers:pinGitHubActionDigests`), grouped as `github actions` |
| Tooling & containers | `mise.toml`, `Dockerfile`, `compose.yaml`, `compose/ci.yaml` | Non-major grouped as `tooling and containers` |

Updates run weekly on Monday before 06:00 `Europe/Berlin`, enforce a 3-day
`minimumReleaseAge`, cap open PRs at 5, and run monthly lockfile maintenance.

## Review or fix a Renovate PR

1. **Check version alignment.** If `mise.toml` or `Dockerfile` changes Python,
   Node, `pnpm`, or `uv` versions, keep both files aligned (for example
   `node:26-slim`, `pnpm@12`, `python3.13`).
2. **Check pnpm overrides and peer rules.** Inspect
   `frontend/pnpm-workspace.yaml` when updating `typescript`,
   `openapi-typescript`, `workbox-*`, or `vite-plugin-pwa`; drop overrides that
   are no longer needed instead of accumulating stale pins.
3. **Regenerate derived files if needed.** If a backend or codegen dependency
   changes OpenAPI output or food icons, run `mise run gen-api` and commit the
   updated `frontend/src/api/` or `frontend/src/ui/foodIcons.gen.ts` files.
4. **Verify locally.** Run `mise run check` for full backend, frontend, and
   generated-file checks. Run `mise run e2e -- receipt-corpus.spec.ts` when
   OCR, image, Playwright, or frontend scanner dependencies change.

## Adding a new dependency source

When adding a new manifest, workflow, or container file to the repository:

1. Confirm Renovate's built-in managers detect it or add a `packageRules` entry
   in `renovate.json`.
2. Validate JSON syntax with `python3 -m json.tool renovate.json >/dev/null`.
3. Update `tools/ci_scope.py` and `tools/test_ci_scope.py` if the new path needs
   scoped CI checks.
