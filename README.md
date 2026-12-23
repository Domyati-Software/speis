# Speis

Speis tracks the food in a household's pantry, fridge, and freezer. It is a PWA with a Litestar backend and a React frontend. See [the design](docs/design.md) and [the technical design](docs/technical-design.md).

## Set up

You need [mise](https://mise.jdx.dev) and Docker.

```sh
mise install          # Python, Node, uv, pnpm, lefthook
lefthook install      # git hooks
```

`mise.toml` sets development values for every setting and turns on `DEV_LOGIN`. The login page then shows a **Dev sign-in** form that signs you in as a local user with the name you type, without Google. The app refuses to start with `DEV_LOGIN` when `PUBLIC_URL` is not `localhost`, so production cannot enable it.

To sign in with Google locally, create an OAuth client with the redirect URI `http://localhost:5173/api/auth/google/callback` and put its credentials in a `.env` file in the repository root:

```sh
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
```

To enable PostHog analytics locally, add your public `phc_` project token (and optionally a managed reverse proxy origin) to `.env`; see `.env.example` for all optional variables. Custom `POSTHOG_HOST` proxies default server-side ingestion to `https://eu.i.posthog.com` unless `POSTHOG_SERVER_HOST` is set:

```sh
POSTHOG_API_KEY=phc_...
POSTHOG_HOST=https://eu.i.posthog.com
```

## Run

```sh
mise run dev
```

Open the printed `DEV WEB` URL. The task starts PostgreSQL on port 54329,
runs migrations and starts the API and Vite. It prefers ports 8000 and 5173
and automatically picks free alternatives for concurrent worktrees. Vite
forwards `/api` to the selected backend. Set `DEV_API_PORT` or `DEV_WEB_PORT`
to require a particular port. For Google sign-in, the web port must match
the registered redirect URI.

To test on a phone with a real camera, PWA features and `__Host-` auth cookies,
start the dev servers behind a Cloudflare Quick Tunnel:

```sh
mise run dev:phone
```

Open the printed `PHONE WEB` `https://<slug>.trycloudflare.com` URL on your phone.
Requires `cloudflared` in `PATH`.

### Production database access

`speis-db` stays private (`is_public: false`) on the Coolify Docker network and is
proxied exclusively on the WireGuard tunnel interface (`10.8.0.1:5432`). Connect to
the WireGuard VPN (`vpn.jsorial.com`), then run:

```sh
mise run db:prod
```

Set `PROD_DATABASE_URL` in `.env` (or pass it in the environment) to skip the password prompt.

## Check

```sh
mise run check
```

This runs generated-file comparisons, lint and type checks,
translations, pytest with real OCR, Vitest, the production build and its assertions.
The comparisons leave your working files untouched.

| Command | Use it for |
| --- | --- |
| `mise run check:frontend` | Frontend checks and build without PostgreSQL or Python packages |
| `mise run check:backend` | Backend lint, types and all Python tests |
| `mise run check:generated` | Compare the OpenAPI schema, TypeScript types and food icons |
| `mise run test:focus tests/test_health.py` | Run a Python file or pytest node ID and stop at the first failure |
| `mise run test:related src/add/photo.ts` | Run Vitest tests that import the given frontend source files |
| `mise run test:changed` | Select local pytest and Vitest tests from Git changes |
| `mise run test:changed -- --plan` | Preview the selected commands |
| `mise run test:changed -- --base origin/main` | Include committed branch changes since the merge base |
| `mise run test:testmon` | Run Python coverage selection independently of Git |

### Local test loops

Run `mise run test:changed` from the repository root while editing. It compares
the working tree with `HEAD`, including staged, unstaged and untracked files.
A clean tree or documentation-only edits skip tests. Mixed changes run both
suites concurrently.

- Vitest follows imports from changed TypeScript source and test files.
- Testmon uses Python coverage from this worktree. The first Python run trains
  `backend/.testmondata` on all tests. Later runs may select zero tests if the
  same edits already passed.
- Deleted files, data, configuration, migrations and shared test setup trigger
  the full affected suite. Unknown or shared paths trigger both full suites.
  If Git cannot resolve the comparison, both suites run.

These commands provide local feedback. Dynamic imports and external inputs can
escape dependency tracking. Run `mise run check` before merging. Playwright
runs separately with `mise run e2e`.

For manual selection, `test:focus` takes paths relative to `backend/` and
`test:related` takes paths relative to `frontend/`. Run `mise run db` once before
using `test:focus` for database tests. Pure Python tests can run without Docker.

Worktrees share the Compose PostgreSQL container. Each worktree gets its own
persistent `speis_dev_<worktree>` development database, created automatically by
`mise run migrate` (override `DATABASE_URL` in `.env` if you want a custom one).
Each local pytest session that uses the database and each `mise run e2e`
invocation creates a separate `speis_test_<worktree>_<random id>` database and
drops it on teardown, including after test failures. A forced kill can leave one
behind. Playwright also selects free ports automatically,
starting at 8100 for the API and 5174 for the web server. Set `E2E_API_PORT`
or `E2E_WEB_PORT` to pin either one. A busy pinned port fails immediately.

Custom `TEST_DATABASE_URL` and `E2E_DATABASE_URL` values opt into caller-managed
test databases. Use only disposable databases because pytest resets their contents.
The previous local `speis_test` default is treated as unset.

New tests using the database should request the `settings` fixture directly or
through a client so they start with a clean database.

### Pull requests

The required GitHub Actions job is `check`. A new push cancels older runs of the
same PR. The job compares the merge commit with its first parent and runs the
relevant checks on that merge result. All backend runs include OCR. The selector
in `tools/ci_scope.py` runs everything for shared files, unknown paths or an
unavailable comparison. Update its tests when adding cross-project dependencies.

Every PR with changes beyond documentation also runs the whole Playwright suite
in Chromium: the receipt photo reads in one job and the rest in four shards. A
failure blocks `check`, including when the raw photo passes backend OCR but the
scanner crops out an item. Install the browser once with
`mise run install:chromium`, then run the receipt gallery with
`mise run e2e -- receipt-corpus.spec.ts` or everything with `mise run e2e`.

CI runs `pytest -m ocr` and `pytest -m 'not ocr'` concurrently on the same runner.
The CI-only override in `compose/ci.yaml` puts PostgreSQL data on a 2 GiB
`tmpfs` mount. Local development keeps its persistent Docker volume.
Each process resets its own PostgreSQL database and writes to a separate pytest
cache. Both must pass. Local runs use one pytest process by default.

The workflow relies on `main` requiring an up-to-date PR and a passing `check`.
It skips duplicate push runs after merges. If those protections are disabled,
restore push checks on `main`. The full suite runs daily at 03:17 UTC and can
also be started from the Actions tab with **Run workflow**.

## Review product recognition

Run `mise run learn-products -- --output "$HOME/speis-reports"` to check the bundled
barcodes and public receipt corpus offline. Add `--titles kaufland=/absolute/path/kaufland.json`
to include a store snapshot. The [product review guide](docs/product-review.md)
explains the reports and how to test proposed abbreviations.

## Benchmarks

Run these from the repository root. The household task starts a local API on a
free port, migrates a disposable PostgreSQL database and drops it on exit.
No running dev app is required.

| Command | Workload |
| --- | --- |
| `mise run loadtest:household` | Fixed waves of up to 30 members in one home, including concurrent first inserts, receipts, and reconnecting with 500 offline adds |
| `mise run loadtest:household -- --quick --household-size 4` | One wave per case for a four-person family, without warmups |
| `mise run loadtest:household -- --mixed --household-size 30 -u 30 -r 30 -t 30s` | The four existing Locust personas sharing one household, including PDF and photo receipt uploads |
| `mise run loadtest:client` | Node timings for optimistic updates, JSON encoding, sync, receipt processing, scanner and rendering |
| `mise run loadtest:assets` | Production build sizes before and after gzip |

Use `--household-size` from 1 to 30. Fixed waves use one Locust coordinator
with a signed-in HTTP session per member. The mixed profile uses one Locust
user per member and groups users on each worker. Both validate command
results. The fixed profile also reads stock back to detect lost additions.
See the [performance report](docs/review/07_performance.md) for lock
comparisons, result exports and interpretation.

The original `mise run loadtest` and `mise run loadtest:ui` still target the
running development API on port 8000 and **write to its database**. They keep
one household per user by default and accept `--household-size` after `--`.

## Regenerate the API types

The backend defines the API. After you change a route or a msgspec struct, run:

```sh
mise run gen-api
```

It writes `frontend/src/api/openapi.json` and `frontend/src/api/schema.d.ts`. Commit both. The pre-commit hook runs it for you when you commit a change under `backend/src/`, and CI fails when the committed files are out of date.

## Build the image

```sh
docker build -t speis .
```

During `pnpm build`, TanStack Start prerenders the homepage, Impressum and privacy policy in German and English. English URLs start with `/en`. Start also generates a separate `app.html` shell for client-side routes, a sitemap, `robots.txt` and `version.json`. Workbox then precaches the generated HTML for offline use.

Docker copies only `frontend/dist/client` into the runtime image. Litestar serves these files and the API. Production needs no Node.js or TanStack Start server. For a local preview, run `pnpm build && pnpm preview` in `frontend/`.

Canonical links, social previews and the sitemap default to `https://speis.jsorial.com`. For another deployment, pass `--build-arg SITE_URL=https://your-domain.example` to Docker or set `SITE_URL` when running `pnpm build`. Use the same origin as the runtime `PUBLIC_URL`.

The container runs the migrations on start and serves the app on port 8000. It needs `DATABASE_URL`, `PUBLIC_URL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `COOKIE_SECRET`. Receipts by email also needs `EMAIL_INGEST_SECRET` and `EMAIL_INGEST_MAIL_DOMAIN`, and the mail worker in [`mail/`](mail/README.md). Set the optional `SHORTCUT_ICLOUD_URL` to the iCloud link for **Bon an Speis** to show **Add to Shortcuts** in household settings. The daily reminder needs `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`. To make a pair, run `uv run vapid --gen && uv run vapid --applicationServerKey` in `backend/`: the printed Application Server Key is `VAPID_PUBLIC_KEY`, and `sed '1d;$d' private_key.pem | tr -d '\n'` is `VAPID_PRIVATE_KEY`.

**Receipt collection** is off unless you set all four of `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`. With it on, Speis queues photos and reader results for training under `receipts/<household id>/<capture id>/`. The numbered images keep their format, followed by `record.json` and, when submitted, `review.json`. **Redaction defaults to off**, so the original images can include payment details. Set `REDACT_RECEIPTS=true` to redact before sending to models or storing in R2.

Set `RECEIPT_MODELS` in answer order, for example `haiku,ocr,gemini`. All enabled readers run concurrently and the route waits for them all within a shared 95-second reading budget. OCR always runs and comes last if omitted. Gemini needs `GEMINI_API_KEY` and Haiku needs `ANTHROPIC_API_KEY`. Missing keys skip those models. See [Receipt collection](docs/technical-design.md#receipt-collection) for privacy, timeouts and when a capture is dropped.

Set `IDENTIFY_MODELS` to ask a language model what a receipt line is, for example `gemini,haiku`. It names the food when Speis's own matching is unsure, and writes out the variety of every food. The models are asked in that order, each only for what is still unanswered. They use the same two API keys, and a model without its key is skipped. This does not need the R2 bucket. It is off by default. When it is on, the store and the printed names of the lines go to the model's provider. Speis keeps the answers in the `identified_lines` table for every household, so it asks about a line only until it has an answer. See [What a model says a line is](docs/technical-design.md#what-a-model-says-a-line-is).
