---
name: run-and-test
description: Start Speis locally, reproduce bugs, or verify code changes. Use when choosing or running pytest, Vitest, OCR, Playwright, or CI checks in a Speis worktree.
---

# Run and test Speis

Run `mise` commands from the repository root. On a fresh machine, install mise
and Docker, then run `mise install` for the pinned tools. Tasks install their
own dependencies.

Before you add, change or delete a backend test, read
[write-backend-tests](../write-backend-tests/SKILL.md).

## Iterate

When you know the failing test, run it directly. Otherwise use Git selection.

| Goal | Command |
| --- | --- |
| Preview selection without running tests | `mise run test:changed -- --plan` |
| Test staged, unstaged and untracked edits | `mise run test:changed` |
| Include commits on this branch | `mise run test:changed -- --base origin/main` |
| Run a pytest node | `mise run test:focus tests/test_health.py::test_health_answers_ok` |
| Run real OCR cases | `mise run test:focus -- -m ocr` |
| Run a Vitest file | `mise run test:frontend src/add/photo.test.ts` |
| Follow imports from a frontend source file | `mise run test:related src/add/photo.ts` |

Python paths start inside `backend/` and frontend paths inside `frontend/`.
Run `mise run db` once before focused database tests. Pure Python tests can
run without Docker.

The first Python selection trains Testmon on the full suite in this worktree.
For a quick first iteration, use a focused file or node. A clean checkout,
unchanged Testmon coverage, or no Vitest import match can mean zero tests.
Check the counts and run the relevant file directly when a regression needs
proof. For receipt images, JSON fixtures, configuration or dynamic imports,
verify that the full affected suite ran or run it explicitly.

## Run the application and browser tests

Run `mise run dev` and open the printed `DEV WEB` URL for Dev sign-in.
Vite proxies API requests to the printed `DEV API` URL. The dev task
auto-creates and migrates this worktree's own `speis_dev_<worktree>` database.

For real-device phone testing (camera scanning, PWA, and `__Host-` auth cookies
require HTTPS on non-localhost origins), run:

```sh
mise run dev:phone
```

Open the printed `PHONE WEB` (`https://<slug>.trycloudflare.com`) URL on the
phone. It reserves free local API/web ports, starts a Cloudflare Quick Tunnel
(`cloudflared` must be in `PATH`), and sets `DEV_PUBLIC_URL` and
`SPEIS_TUNNEL_HOST` so `DEV_LOGIN`, `OriginCheck`, Vite `allowedHosts`, and
HMR over port 443 all work automatically. Plain LAN HTTP (`http://<LAN-IP>:5173`)
will fail login and camera access; use `mise run dev:phone` instead.

Run `mise run e2e flow.spec.ts` for one Playwright spec or `mise run e2e` for all.
Both tasks reserve available ports automatically, even across worktrees.
Use the combined tasks so the web server and API agree on the selected ports.
Only pin ports when needed, for example `DEV_WEB_PORT=5173 mise run dev` for
a registered Google redirect URI. If a pinned port is busy, unset the override
and let the task choose. Leave other agents' servers running.

Worktrees share the PostgreSQL container on port 54329. Let pytest and Playwright
allocate and remove their own databases. Leave `TEST_DATABASE_URL` and
`E2E_DATABASE_URL` unset for isolation. Avoid stopping the shared container
or pointing tests at development data.

## Verify the change

Use `mise run check:backend` or `mise run check:frontend` for a full side.
After API changes, run `mise run gen-api` and inspect generated diffs.
Use `mise run check:generated` for a read-only comparison. Run `mise run check`
for all CI checks before merging. Playwright runs separately. Report which
checks ran and identify any skipped coverage or failures.
