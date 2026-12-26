# Speis technical design

This document explains how Speis is built. The product behavior lives in [the design draft](design.md). This document does not repeat it.

## Goals that shape the technology

- Adding or using up an item takes less than five seconds, also with a weak signal in the cellar.
- Two phones that change the same stock offline end up with the same stock after they sync.
- One person runs the whole system on one Coolify server and one Postgres database.
- The code assumes several app processes, on one machine or many. Today one container runs one process, but nothing may depend on that. See [Horizontal scaling](#horizontal-scaling).

## Horizontal scaling

Any number of app processes can run at the same time, behind one load balancer, against one Postgres database. Code and designs assume that today, even while production runs one container with one Uvicorn worker. Moving to several processes must be a deploy setting, not a rewrite.

The rules:

- **Postgres holds all shared state.** Sessions, rate limits, throttles ("at most one push in 30 minutes"), claims, and anything another request must see live in a table. A request may land on any process, and the next one on another.
- **Process memory is a cache, never the truth.** A module-level dict or `@cache` is fine when losing it, or every process holding its own copy, only costs a repeated lookup. `foods/catalog.py` (the catalog parsed from `foods.yaml`) and the Open Food Facts cache in `barcodes/off.py` are such caches.
- **Background loops run in every process.** A loop either does work that is harmless when repeated, such as deleting expired rows, or claims each unit of work with a row lock (`select ... for update skip locked`) and marks it done in the same transaction. The daily reminder (`notifications/reminders.py`) is the model: two processes never send the same reminder.
- **Events between processes go through Postgres.** Something one process publishes and another must deliver, such as a live update to a phone connected elsewhere, uses `LISTEN`/`NOTIFY` on one dedicated connection per process, or a table that the other processes read. An in-process broker alone is not enough.
- **No local disk.** Uploads and generated files stay in memory for the request or go into the database. A file written by one process is gone for the next request.
- **Commands are safe to retry.** A phone may send the same command to two processes after a timeout. Commands already carry their `id`, and the server applies each one once.

Where the code does not meet this yet:

- **Migrations run at container start.** The Dockerfile's `CMD` runs `alembic upgrade head` and `litestar speis sync-foods` before the server. Alembic serializes concurrent migration runs with a PostgreSQL transaction advisory lock. The food catalog sync still runs per container. For multiple replicas, run the catalog sync once per deploy or serialize it.
- **Receipt OCR is limited per process.** `OCR_LIMITER` in `receipts/routes.py` allows one photo read per process, at about 500 MB each. N processes on one machine can read N photos at once, so the memory a machine needs grows with the process count. Size processes per machine with that in mind.
- **Open Food Facts sees one cache per process.** Each process keeps its own `_cache`, so N processes behind one outgoing IP can ask Open Food Facts N times for the same barcode. Before Open Food Facts rate limits become a concern, move that cache into a table.

## Repository layout

The repository is a monorepo. One Dockerfile builds both halves into one image.

```
speis/
├── backend/
│   ├── pyproject.toml               # uv, Python 3.13
│   ├── src/speis/
│   │   ├── app.py                   # Litestar app factory, plugins, static files
│   │   ├── config.py                # settings, parsed once from environment variables
│   │   ├── db/                      # SQLAlchemy models, session setup
│   │   ├── auth/                    # Google sign-in, sessions, origin check
│   │   ├── households/              # households, memberships, invites, guards
│   │   ├── foods/                   # catalog, foods.yaml, search, habits
│   │   ├── stock/                   # commands, pure apply logic, stock queries
│   │   ├── barcodes/                # aliases, Open Food Facts client
│   │   ├── receipts/                # REWE, Kaufland and Aldi receipt parsing, photo OCR, receipt aliases
│   │   ├── alexa/                   # phase 2
│   │   ├── push/                    # phase 2
│   │   └── cli.py                   # `litestar speis ...` commands
│   ├── migrations/                  # Alembic
│   └── tests/
├── frontend/
│   ├── package.json                 # pnpm, Vite, React 19, TypeScript
│   └── src/
│       ├── routes/                  # TanStack Router, file-based
│       ├── api/openapi.json         # generated, committed
│       ├── api/schema.d.ts          # generated, committed
│       ├── data/                    # API client, mapping to view models, apply.ts, outbox
│       ├── scanner/                 # camera, barcode detection, and finding and flattening a receipt in a photo
│       ├── i18n/{de,en}.json
│       └── components/
├── shared/stock-cases.json          # test cases that both apply implementations run
├── compose.yaml                     # local Postgres for development
├── mise.toml                        # tool versions and tasks for both languages
├── lefthook.yml                     # git hooks
├── Dockerfile
└── docs/
```

## Working in a two-language monorepo

Each half uses the native tool of its language. uv manages the backend. pnpm manages the frontend. Neither tool knows about the other. Polyglot build systems such as Nx or Bazel cost more setup than two packages need.

[mise](https://mise.jdx.dev) ties the halves together. It does two jobs:

- It pins the tool versions for everybody, including CI: Python, Node, uv, and pnpm. `mise install` sets up a new machine.
- It defines the tasks. Every task you run is in one file, and a task can depend on tasks of the other half.

```toml
# mise.toml (abridged)
[tools]
python = "3.13"
node = "26"
uv = "0.13"
pnpm = "12"
lefthook = "2"

[env]
LITESTAR_APP = "speis.app:create_app"     # the CLI calls the app factory
DATABASE_URL = "postgresql+asyncpg://speis:speis@localhost:54329/speis"
PUBLIC_URL = "http://localhost:5173"
# ... the other settings with development values
_.file = ".env"                           # git-ignored overrides, such as real Google credentials

[tasks.db]
run = "[ -n \"$CI\" ] || docker compose up -d --wait db"   # CI has its own Postgres service

[tasks.migrate]
dir = "backend"
depends = ["db", "install"]
run = "uv run alembic upgrade head && uv run litestar speis sync-foods"

[tasks.dev]
description = "Start the backend and Vite on available local ports"
run = "python tools/ports.py DEV mise run dev:backend ::: dev:frontend"

[tasks."dev:backend"]
dir = "backend"
depends = ["migrate"]
run = 'PUBLIC_URL="http://localhost:${DEV_WEB_PORT:-5173}" uv run litestar run --reload --port "${DEV_API_PORT:-8000}"'

[tasks."dev:frontend"]
dir = "frontend"
depends = ["install"]
run = 'SPEIS_API="http://localhost:${DEV_API_PORT:-8000}" pnpm dev --port "${DEV_WEB_PORT:-5173}" --strictPort'

[tasks.gen-api]
description = "Regenerate the TypeScript API types from the backend"
depends = ["install"]
run = [
  "cd backend && uv run litestar schema openapi --output ../frontend/src/api/openapi.json",
  "cd frontend && pnpm openapi-typescript src/api/openapi.json -o src/api/schema.d.ts --default-non-nullable false",
]

[tasks.lint]
depends = ["install"]
run = [
  "cd backend && uv run ruff check && uv run ruff format --check && uv run pyright",
  "cd frontend && pnpm biome check && pnpm tsc --noEmit && pnpm check-i18n",
]

[tasks.test]
depends = ["db", "install"]
run = ["cd backend && uv run pytest", "cd frontend && pnpm vitest run"]

[tasks.check]
description = "Everything CI runs"
depends = ["gen-api"]
run = ["git diff --exit-code -- frontend/src/api", { task = "lint" }, { task = "test" }]
```

`install` runs `uv sync --locked` and `pnpm install --frozen-lockfile`. `check` regenerates the types before it lints, so `tsc` never reads a half-written `schema.d.ts`. Postgres listens on port 54329 in development, so it does not collide with another local Postgres on 5432. Local test runs create disposable databases in that same container, with a worktree name and unique suffix.

The Vite dev server proxies `/api` to the selected local backend. The launcher reserves available ports for each dev or Playwright run, preferring 8000 and 5173 for development. The browser then sees one origin in development as in production, so cookies and the origin check behave the same.

CI installs mise with `jdx/mise-action` and runs `mise run check` and `mise run build`. It then runs `pnpm check-build` in `frontend/` to verify the generated files.

## Keeping types in sync

The backend is the single source of truth for every type that crosses the API. The msgspec structs in Python define the API. Everything on the TypeScript side is generated from them.

```
msgspec structs (backend/src/speis/**)
      │  litestar schema openapi
      ▼
frontend/src/api/openapi.json       committed
      │  openapi-typescript
      ▼
frontend/src/api/schema.d.ts        committed
      │  imported by openapi-fetch and by app code
      ▼
TypeScript compiler checks every call
```

`mise run gen-api` runs the whole chain. It needs no running server and no database. Litestar builds the schema from the route definitions.

Three checks keep the generated files current:

1. A lefthook pre-commit hook runs `gen-api` when a staged file is under `backend/src/`, and stages the result.
2. CI runs `gen-api` and fails if the generated files differ from the committed files.
3. `tsc --noEmit` then fails on every frontend line that no longer matches the API.

Both generated files are committed. A pull request that changes the API therefore shows the change as a readable diff of `openapi.json`, next to the Python change that caused it.

The frontend never writes an API type by hand. It derives local names from the generated file:

```ts
import type { components } from "./schema";

export type Command = components["schemas"]["Add"] | components["schemas"]["UseUp"]; // ...
export type CommandResult = components["schemas"]["CommandResult"];
```

### What the pipeline carries

A prototype with Litestar 2.25, msgspec 0.23, and openapi-typescript 7.13 confirmed this output:

- A msgspec tagged union becomes a TypeScript union with a literal `type` field, for example `type: "add"`. A `switch (command.type)` is checked for exhaustiveness.
- `Literal[...]` fields become string unions. The error codes in `CommandResult.reason` arrive as `"food_not_found" | "location_not_found" | null`.
- `UUID`, `date`, and `datetime` arrive as `string`, with the format only in a comment.
- A field with a default value arrives as required unless `openapi-typescript` runs with `--default-non-nullable false`. The `gen-api` task sets that flag, so `units` is optional when the frontend sends a command.

`openapi-typescript` 7 builds its output with the TypeScript compiler API. TypeScript 7 is a native compiler without that API, so the frontend stays on TypeScript 6 until `openapi-typescript` supports 7.

### Translations checked by the compiler

Error codes reach the frontend as a string union, so the compiler can check translations too. `i18next` reads its key types from `en.json`. A typed helper translates an error code:

```ts
type ErrorCode = NonNullable<CommandResult["reason"]>;
const errorText = (code: ErrorCode) => t(`errors.${code}`);
```

A new error code in Python without an `errors.<code>` key in `en.json` fails `tsc`. The CI check from [Languages](#languages) then makes sure `de.json` has the same keys.

### What is not shared through the schema

- **Behavior.** The stock `apply` rules exist in Python and in TypeScript. The schema cannot describe behavior, so `shared/stock-cases.json` keeps the two implementations equal. See [The shared test cases](#the-shared-test-cases).
- **Id kinds.** In TypeScript, a household id and a food id are both `string`, so the compiler cannot catch a swapped argument. The backend uses `NewType` for each id kind. On the frontend, the risk is small because most ids flow from one API response into the next request without app code touching them. Branded id types can come later if swapped ids cause a bug.
- **Dates.** `expires_on` stays an ISO date string in the frontend. The UI formats it with `Intl.DateTimeFormat` and does date math with Temporal or `date-fns`. The frontend never converts it to a JavaScript `Date`, which would shift the date across time zones.

## Stack

| Concern | Choice | Reason |
| --- | --- | --- |
| HTTP framework | Litestar | Set by you. |
| Request and response types | msgspec structs | Native to Litestar, fast, and they produce exact OpenAPI schemas, tagged unions included. |
| Database access | SQLAlchemy 2 async with asyncpg, through the Advanced Alchemy plugin | Litestar's supported database path. |
| Migrations | Alembic | Standard with SQLAlchemy. |
| Server | Uvicorn, one worker today | One household server needs no more. The code must still work with many; see [Horizontal scaling](#horizontal-scaling). |
| Frontend | React 19, Vite, TypeScript strict | Set by you. |
| Routing | TanStack Router | Typed route parameters, so `householdId` cannot be missing. |
| Server state | TanStack Query with an IndexedDB persister | The cached stock survives an app restart offline. |
| API client | `openapi-typescript` and `openapi-fetch` | Types come from the backend schema. No hand-written API types. |
| UI components | Tailwind CSS and shadcn/ui | Accessible components that the repo owns as source. |
| Service worker | `vite-plugin-pwa` (Workbox) | Precaches the app shell and writes the manifest. |
| Barcode decoding | `barcode-detector` | Native API on Android, ZXing WebAssembly on iOS. |
| Receipt text | `pypdf` | Pure Python. A REWE eBon and a Kaufland receipt are digital PDFs with a text layer, so they need no OCR. |
| Receipt photos | `rapidocr` with `onnxruntime` | PP-OCRv6 small detection and recognition models, 31 MB, shipped in the wheel. A second recognition model for Latin letters, 8 MB, in the repository, spells the names on a photo and adds 10 to 15 % to its reading time, and up to 45 % where the receipt is long. Reads a raw phone photo of an Aldi receipt without image cleanup in 2 to 3 s on one CPU core, at a peak of about 600 MB. Pulls in OpenCV and NumPy, so the Docker image grew from 559 MB to 1.01 GB. Seven other local engines read receipts worse or cost too much (see Receipt photos). |
| Translations | `react-i18next` | German and English JSON files. |
| Tool versions and tasks | mise | One file pins Python, Node, uv, and pnpm, and defines the tasks for both halves. |
| Git hooks | lefthook | Fast, language-neutral, configured in one YAML file. |
| Python tooling | uv, Ruff, Pyright, pytest | |
| Frontend tooling | pnpm, Biome, Vitest, Playwright | |

## Database schema

Postgres 17 with the `pg_trgm` and `unaccent` extensions. All primary keys are UUIDs. All timestamps are `timestamptz`.

```sql
-- People and households
users (
  id uuid pk,
  google_sub text unique not null,
  email text not null,
  display_name text not null,
  avatar_url text,
  locale text not null check (locale in ('de', 'en')),
  main_household_id uuid not null,
  created_at timestamptz not null,
  onboarded_at timestamptz,             -- null until the welcome steps are done
  digest_times time[] not null default '{08:00}',  -- each household uses its own time zone
  foreign key (id, main_household_id) references memberships (user_id, household_id)
    deferrable initially deferred        -- user and first membership are created in one transaction
)

households (
  id uuid pk,
  name text not null,
  timezone text not null default 'Europe/Berlin',   -- decides what "today" means for expiry
  created_at timestamptz not null,
  trip_pushed_at timestamptz             -- the last shopping trip push, at most one per 30 minutes
)

memberships (
  user_id uuid references users on delete cascade,
  household_id uuid references households on delete cascade,
  role text not null check (role in ('owner', 'member')),
  notify_expiry boolean,                -- null follows the main household
  notify_check boolean not null default true,   -- fridge check reminders for unsure items
  notify_freezer boolean not null default true, -- freezer age reminders
  freezer_after_months smallint not null default 3, -- months frozen before reminding (1..24)
  freezer_every_days smallint not null default 30,  -- days between freezer reminders (1..365)
  notify_trips boolean not null default true,   -- hears when another member goes shopping
  last_digest_slot timestamp,             -- latest scheduled reminder claimed in household time
  unsure_nudged_on date,                -- last fridge check reminder in household time
  frozen_nudged_on date,                -- last reminder of what has been frozen for long
  check_remind_at timestamptz,          -- the fridge check reminder the member asked for, until it is claimed
  joined_at timestamptz not null default now(),
  primary key (user_id, household_id)
)

shopping_trips (
  household_id uuid,
  user_id uuid,
  started_at timestamptz not null,
  ends_at timestamptz not null,          -- two hours after the start or the last extension
  primary key (household_id, user_id),
  foreign key (user_id, household_id) references memberships on delete cascade
)

invites (
  code_hash bytea pk,                    -- sha256 of the normalized code; the code is only in the link
  household_id uuid references households on delete cascade,
  created_by uuid references users on delete cascade,
  created_at timestamptz not null,
  expires_at timestamptz not null        -- the household's midnight after the next day; anyone can join until then
)

sessions (
  token_hash bytea pk,                   -- sha256 of the cookie value
  user_id uuid references users on delete cascade,
  created_at timestamptz not null,
  last_seen_at timestamptz not null,
  expires_at timestamptz not null
)

-- Foods
foods (
  id uuid pk,                            -- built-in foods: uuid5(namespace, key), stable across deploys
  key text unique,                       -- 'milk' for built-in foods, null for custom foods
  household_id uuid references households on delete cascade,   -- null for built-in foods
  name_de text not null,                 -- a custom food stores the typed name in both
  name_en text not null,
  short_de text not null,                -- two-letter tile label, "Mi"
  short_en text not null,
  aliases text[] not null default '{}',
  category text not null,                -- one of the catalog categories
  location_kind text not null,           -- fridge, freezer, pantry, other
  shelf_life_days jsonb not null,        -- {"fridge": 8, "freezer": 90}
  opened_days int,                       -- shelf life once opened, null if opening changes nothing
  date_kind text not null,               -- use_by or best_before, the default for new lots
  off_categories text[] not null default '{}',
  off_name_words text[] not null default '{}',
  variants text[] not null default '{}', -- varieties the catalog suggests, such as the types of flour
  check ((key is null) = (household_id is not null))   -- built-in xor custom
)

food_terms (                             -- every name and alias, for search and Alexa
  food_id uuid references foods on delete cascade,
  household_id uuid,                     -- copied from foods for the index
  term text not null,                    -- lower(unaccent(name or alias))
  primary key (food_id, term)
)
-- index: gin (term gin_trgm_ops)

food_habits (
  household_id uuid references households on delete cascade,
  food_id uuid references foods on delete cascade,
  default_location_id uuid references locations on delete set null,
  recent_shelf_lives jsonb not null default '{}',   -- {location_id: [days, ...]}, last 5 per location
  recent_opened_days jsonb not null default '[]',   -- days from opening to a typed date, last 5
  fixed_shelf_lives jsonb not null default '{}',    -- {location_id: days}, set by the household
  add_count int not null default 0,
  last_added_at timestamptz,
  min_quantity int not null default 1 check (min_quantity >= 0),  -- units always wanted at home (pieces for a food counted by the piece), 0: never listed by itself
  primary key (household_id, food_id)
)

barcode_aliases (
  household_id uuid references households on delete cascade,
  barcode text not null,
  food_id uuid references foods on delete cascade,
  variant text,                          -- the variety the code was last added with
  primary key (household_id, barcode)
)

receipt_aliases (
  household_id uuid references households on delete cascade,
  text text not null,                    -- a receipt line as receipt_text() normalizes it
  food_id uuid references foods on delete cascade,  -- null: the line is not food
  variant text,                          -- the variety the line was last added with
  primary key (household_id, text)
)

identified_lines (                       -- a language model's answer, for every household
  till text not null,                    -- till_of(store), such as 'rewe' for Nahkauf too
  name text not null,                    -- the printed name, normalized for case and spaces
  food_id uuid references foods on delete cascade,  -- a catalog food
  category text,                         -- or a food the catalog lacks: its category
  food_name text,                        -- and name; neither: the catalog does not cover it
  variant text,                          -- what the line says beyond the food, '' for nothing
  model text not null,
  identified_at timestamptz not null default now(),
  primary key (till, name),
  check ((category is null) = (food_name is null) and (food_id is null or category is null))
)

-- Stock
locations (
  id uuid pk,
  household_id uuid references households on delete cascade,
  name text not null,
  kind text not null check (kind in ('fridge', 'freezer', 'pantry', 'other')),
  sort_order int not null
)

lots (
  id uuid pk,
  household_id uuid not null references households on delete cascade,
  food_id uuid not null references foods,
  location_id uuid not null references locations,
  expires_on date,
  variant text,                          -- "Schoko": part of the key, null for none
  units int not null check (units > 0),
  level text not null check (level in ('full', 'half', 'low')),   -- of the opened unit
  date_kind text not null check (date_kind in ('use_by', 'best_before')),
  opened_on date,                        -- one unit is open since this day
  frozen_on date,                        -- in a freezer since this day; null anywhere else
  needs_review boolean not null default false,
  estimated boolean not null default false,   -- the date is a prediction, shown with "~"
  added_by uuid references users,
  added_at timestamptz not null,         -- client clock of the first add
  last_confirmed_at timestamptz not null,   -- the last add or fridge check
  last_confirmed_by uuid references users,
  unique nulls not distinct (household_id, food_id, location_id, expires_on, variant)
)

events (
  id uuid,                               -- the command id, generated on the client
  seq bigint generated always as identity,   -- insertion order, for history and paging
  household_id uuid not null references households on delete cascade,
  user_id uuid references users,
  source text not null check (source in ('app', 'alexa')),
  kind text not null,                    -- the command type
  payload jsonb not null,                -- the command, plus the lots and list entries before it
  occurred_at timestamptz not null,      -- client clock
  recorded_at timestamptz not null default now(),
  food_id uuid references foods,         -- the food the command is about, for item history
  units int not null default 0,          -- units the command acted on; 0 for a clamped no-op
  lot_expires_on date,                   -- the date of the lot it acted on, for statistics
  undone_by uuid,                        -- the undo event, if any
  primary key (household_id, id)         -- ids are the client's, so another household's id is new here
)
-- index: (household_id, seq), (household_id, food_id, seq)

shopping_entries (
  id uuid pk,
  household_id uuid not null references households on delete cascade,
  food_id uuid references foods on delete cascade,
  text text,                             -- free text for things that are not foods
  quantity int not null check (quantity > 0),
  auto boolean not null,                 -- put there because the food fell below its minimum
  added_by uuid references users,
  added_at timestamptz not null,
  checked_at timestamptz,                -- in the basket
  checked_by uuid references users,
  claimed_by uuid references users on delete set null,   -- "I'll get it" during a trip
  check ((food_id is null) <> (text is null)),
  check (claimed_by is null or checked_at is null)
)
-- unique (household_id, food_id) where food_id is not null
-- unique (household_id, lower(text)) where text is not null

recipes (
  id uuid,                               -- generated on the phone, like a command id
  household_id uuid not null references households on delete cascade,
  name text not null,
  servings int not null check (servings > 0),
  steps text not null default '',
  created_at timestamptz not null,
  updated_at timestamptz not null,
  primary key (household_id, id)         -- like events
)

recipe_ingredients (
  household_id uuid,
  recipe_id uuid,                        -- (household_id, recipe_id) references recipes on delete cascade
  position int,                          -- order on the recipe page
  food_id uuid not null references foods on delete cascade,
  amount text not null default '',       -- free text: "500 g", "1 Dose", "4"
  staple boolean not null default false, -- always at home, not counted as missing
  primary key (household_id, recipe_id, position),
  unique (household_id, recipe_id, food_id)
)
```

Two constraints in this schema carry domain rules:

- The composite foreign key on `users` makes it impossible to store a main household that the user is not a member of.
- The unique key on `lots` makes a lot equal to its natural key: one food, in one location, with one expiry date. Two milks with the same date are one lot with `units = 2`. `nulls not distinct` makes "no expiry date" count as one value. This needs Postgres 15 or later.

## Stock changes are commands

Every write to the stock, the shopping list, aliases, custom foods, and minimum quantities goes through one endpoint:

```
POST /api/households/{household_id}/commands
```

The body is a list of at most 500 commands. The phone sends up to 500 pending commands for the same household per request. Each command is a member of a msgspec tagged union with a `type` field, an `id` generated on the phone, and `occurred_at` from the phone's clock with its UTC offset. "Today" for a command is the date part of `occurred_at`, so the phone's local day counts, not the server's.

Lot commands address a lot by its natural key, `LotKey(food_id, location_id, expires_on, variant)`, never by a database id. A phone that adds milk offline does not know the server id of the lot it creates. With the natural key, the next command for that milk still names the right lot.

`variant` is the lot's variety, such as "Schoko" or "405": stripped text with inner whitespace collapsed, at most 40 characters (`VARIANT_LENGTH`), or null. Text that is empty after stripping is null, and varieties compare exactly, without case folding. The type `Variant` carries the length limit, and the structs that read a variety from outside (`LotKey`, `Add`, `SetVariant`, `LinkBarcode`, `LinkReceiptText`) normalize it in `__post_init__` with `normalize_variant()`. The frontend has the same function, `normalizeVariant()`, and its commands send varieties already normalized. A `LotKey` without `variant` reads as null, so events stored before varieties existed still decode.

| `type` | Fields | Effect |
| --- | --- | --- |
| `add` | `food_id`, `location_id`, `expires_on`, `date_kind`, `units = 1`, `estimated = false`, `variant = null`, `pack_size = null` | Adds units, merging into a lot with the same key. Counts toward the add grid, takes the food off the shopping list (see below), and remembers the shelf life unless the date is an estimate. For a food counted by the piece, `units` counts pieces and `pack_size` is the pieces in one pack: the household remembers it, and the shopping list counts `ceil(units / pack_size)` packs. |
| `use_up` | `lot`, `units = 1` | Eaten. Removes at most the units that exist. The opened unit goes first, so the rest is sealed and full. |
| `discard` | `lot`, `units = 1` | Thrown away. Same rules as `use_up`. |
| `gone` | `lot`, `units = 1` | Gone, and nobody said how. Same rules as `use_up`, but it counts neither as eaten nor as thrown away. The phone sends it for a use by lot a week past its date that nobody answered the "What happened?" prompt for, and the fridge check sends it for **Gone**. |
| `set_level` | `lot`, `level` | `full`, `half`, or `low`. A level below full on a sealed lot opens it today. At `low`, the opened unit no longer counts toward the minimum, so the last one puts the food on the shopping list (see below). |
| `open` | `lot`, `opened_expires_on = null` | Marks one unit opened today. If `opened_expires_on` is earlier than the lot's date, that unit splits off into its own lot with the earlier date. The phone computes it as today plus the `opened_days` that `GET /foods` gives for the food (see below). |
| `freeze` | `lot`, `to_location_id`, `expires_on`, `units = null` | Moves units (all by default) to a freezer with a new estimated date and `best_before`. The phone takes the date from the food's `predictions` for that freezer. |
| `move` | `lot`, `to_location_id`, `units = null` | Moves units (all by default). Moving part of a lot moves sealed units. |
| `set_expiry` | `lot`, `expires_on`, `date_kind`, `estimated = false`, `units = null` | Moves the lot to the new key and clears `needs_review`. With `units`, only that many move, sealed units first like `move`, so two jars of one food can carry different dates. A date equal to the lot's own applies to the whole lot, since only the kind or the estimate changes. A typed date for a sealed lot is remembered as this food's shelf life in this place, so the next estimate learns from the correction. |
| `confirm` | `lot` | Still here: sets `last_confirmed_at` and `last_confirmed_by`, for the fridge check. |
| `set_variant` | `lot`, `variant` | Moves the whole lot to the key with the new variety, like `move`, merging into a lot that already has it. The same variety is a no-op with `units: 0`. `open`, `freeze`, `move`, and `set_expiry` keep the lot's variety. |
| `create_food` | `name`, `category`, `location_kind`, `date_kind = best_before` | A custom food. The command id becomes the food id, so the phone can add it right away. |
| `rename_food` | `food_id`, `name` | Renames a custom food of this household, for search too. A built-in food id is `food_not_found`. |
| `set_pack_size` | `food_id`, `pack_size` or null | Counts a custom food of this household by the piece, with `pack_size` pieces in a pack, or by its fill level again with null. Also replaces the pack the household remembers. A built-in food id is `food_not_found`: the catalog's `pack_size` decides for built-in foods. |
| `set_min_quantity` | `food_id`, `min_quantity` (0 or more) | How many units of the food the household always wants at home: pieces for a food counted by the piece, else containers. Below it, the food goes on the shopping list for the packs that make up the difference (see below), and raising it tops the list up at once. A nearly empty opened unit does not count toward it. A food without a habit keeps 1, so it goes on the list when it runs out. 0 keeps it off the list. |
| `check_stock` | `food_id`, `edits`, optional `minimum` and `purchase` | Applies one count across lots, a minimum change and a shopping decision together. See [Stock checks](#stock-checks). |
| `forget_shelf_life` | `food_id`, `location_id` | Forgets the shelf lives learned from typed dates for the food in that place, so its prediction there is the catalog's again, unless a fixed value stays. Forgetting none is a no-op. Undo puts the forgotten values back before any dates typed since, keeping the newest 5. |
| `set_shelf_life` | `food_id`, `location_id`, `days` | Fixes the food's shelf life in that place to `days`, 1 to 3650, over the learned and the built-in estimate; `null` removes it. Typed dates keep being learned meanwhile. Setting the same value again is a no-op. Undo restores the previous fixed value and leaves learned dates alone. |
| `avoid_duplicate` | `food_id`, `variant = null`, `units = 1` | Records a skipped purchase in packs. Credit requires matching stock and is limited to once per food and variety per household day. |
| `shopping_add` | `food_id` or `text`, `quantity = 1` | Adds an entry, or adds to the quantity of the entry that exists and unchecks it. Text entries match without regard to case. |
| `shopping_check` | `food_id` or `text`, `checked = true` | In the basket, or back out. Checking does not add stock, and clears the entry's claim. |
| `shopping_claim` | `food_id` or `text`, `claimed = true` | "I'll get it" during a shopping trip, or with `claimed = false`, letting it go. A claim on a checked entry does nothing, a later claim takes the entry over, and only the claimer lets it go. An entry that is not on the list stays off it. |
| `shopping_set_quantity` | `food_id` or `text`, `quantity` | Sets how many to buy. An entry that is not on the list stays off it. |
| `shopping_remove` | `food_id` or `text` | Removes the entry. |
| `save_recipe` | `recipe_id`, `name`, `servings`, `steps = ""`, `ingredients` (`food_id`, `amount = ""`, `staple = false`) | Creates the recipe or replaces it entirely, ingredients included. The last save wins. A food listed twice is `invalid_entry`. Recipe ids are unique per household, so an id another household uses makes a new recipe here. |
| `delete_recipe` | `recipe_id` | Deletes the recipe. A recipe that is already gone is a no-op. |
| `undo` | `event_id` | Restores the lots, prices, shopping entries and habit fields changed by an eligible event. A stock check has one undo for the entire action. |

`link_barcode` (`barcode`, `food_id`, `variant = null`, `pack_size = null`) is described in [Barcode resolution](#barcode-resolution), and `link_receipt_text` (`text`, `food_id` or null, `variant = null`) in [Receipt import](#receipt-import).

The frontend derives its types from the generated schema, for example `components["schemas"]["Add"]`. The `type` values and the error codes reach TypeScript as string unions.

### How the server applies a command

All commands in one request run in one database transaction, in list order. The server coordinates writes before reading any lots or shopping entries. A request targeting one food, recipe or link takes a shared household row lock and a transaction advisory lock for that resource in that household. Free-text shopping entries share a key. This covers the first insert, when there is no row to lock. Multi-resource requests, undo, food reassignment, custom food deletion and category creation take an exclusive household row lock. Location changes, member removal, role changes and both trip transitions also take that exclusive lock.

The server rejects timestamps without a UTC offset before inserting an event. Each remaining command runs in its own savepoint.

1. Insert the event with `on conflict (household_id, id) do nothing`. If no row was inserted, the household has sent the command before; the same id from another household is a new command. The result is `duplicate`, and nothing else happens.
2. Validate what the command names: a food must be built in or belong to the household, and a location must belong to the household. A failure rolls the savepoint back, so a rejected command leaves no event and a retry is rejected again.
3. Lock every lot the command can touch, `touched_keys(command)`, with `select ... for update`.
4. Call the pure function `apply(lots, command, actor, needs_review) -> Outcome(stock, units)`. It has no database or framework code. `needs_review` is true for an `add` without a date when the household and the catalog predict none either.
5. Write the difference: delete, update, and insert lots. A lot whose `units` reaches zero is deleted.
6. Run the effects:
   - `add` updates `food_habits` and fulfils the shopping list: an entry for the food loses `units` from its quantity and goes away at zero, checked or not.
   - `use_up`, `discard`, `gone`, `set_level`, and `set_min_quantity` top up the shopping list to the food's minimum. `left` is the sum of `units` over the household's lots of the food, less one for each lot whose opened unit is at `low` (`counted_units()` in `stock/shopping.py`): a nearly empty unit does not count. The minimum counts pieces for a food counted by the piece and containers otherwise. A pack is `pack_size` units for a food counted by the piece, else 1. The food is short `ceil(max(0, min_quantity - left) / pack)` packs (`shortfall()` in `stock/shopping.py`). Eggs kept at 10 in packs of 10 go on the list ×1 with 6 left and stay off it with 13. At the default of 1, a food goes on the list only when none is left. When that is more than 0, the food's entry gets that quantity if it asked for less, keeping `auto` and `added_by`; with no entry, a new one gets it with `auto = true`. The quantity of an entry never goes down here, and a checked entry, which is in someone's basket, stays as it is. Kept at 4, cream with 2 left is on the list ×2. At the default of 1, the last milk set to `low` puts milk on the list ×1, and a second, sealed milk keeps it off. Kept at 3, two sealed and one nearly empty ask for 1. Nothing remembers a removed entry: it comes back only with the next `use_up`, `discard`, `gone`, or `set_level` that leaves the food short. The fridge check's **Less** sends `set_level` (or `use_up` for pieces) and **Gone** sends `gone`, so both take this path.
7. Store the command, the previous values of changed lots, prices, links and shopping entries in the event payload. `undo` restores the saved values subject to conflict and trip checks. An undo of an event that was already undone changes nothing. `create_food`, `rename_food`, `set_pack_size`, `delete_food`, `link_barcode`, `link_receipt_text`, `save_recipe`, `delete_recipe`, and `undo` itself cannot be undone (`cannot_undo`). The phone undoes a recipe delete by saving the recipe again. Undo does not lower `add_count`. If a location needed to restore a lot has since been deleted, that undo returns `cannot_undo`.

### Stock checks

Each `check_stock` edit identifies a distinct lot of one food. The counts `eaten`, `discarded`, `gone` and `increase` default to zero. A zero edit confirms a lot. Eaten and discarded counts can be split. An unknown disappearance uses `gone`, including the “ran out” shortcut. An increase corrects the count and preserves the price, purchase history and shopping list. The service validates every edit before writing. A missing lot or an excessive removal rejects the entire check with `stock_changed`.

The optional `minimum` contains `previous` and `quantity`. If the stored minimum differs from `previous`, the server rejects the check with `stock_changed`. Without a purchase decision, removing units or changing the minimum triggers ordinary restocking once all edits are applied.

A `purchase` carries an action, a pack count and an optional variety. The server calculates the shopping change from current rows and the final shortfall. For `buy`, the generic request becomes the larger of the existing quantity plus the requested packs and the shortfall. A specific variety takes the whole request when there is no generic entry. Otherwise it receives the requested packs and the generic entry covers any remaining deficit without decreasing. An explicit purchase reopens its target if checked. Both `skip` and `update` leave the list alone. Only `skip` with matching stock remaining can earn avoided-purchase credit.

The parent command owns the before state and the IDs of its history events. Removals from a merged lot can exceed 999 units. Each outcome is recorded in chunks of at most 999 under the same savepoint. Undoing the parent reverses the history and its impact together. Child events cannot be undone separately.

Before restoring a snapshot, the server checks later active household events for writes to any affected lot, price, shopping key, link or habit field. An event stores the habit fields it changed in one snapshot, `habit`: the minimum, and the learned or fixed shelf lives by location. A later event whose snapshot changed the same key or the same habit field of the same food, in the same place for a shelf life, rejects the whole undo with `stock_changed`, even if the value is equal. Events stored before `habit` keep the minimum in `previous_min_quantity`, which the server still reads. A legacy minimum event lacking a saved value returns `cannot_undo`.

The partial GIN index `ix_events_undo_keys` covers the keys extracted by `speis_undo_keys` from active event snapshots. The household is part of every key. Lot and price changes share a key. An undone writer leaves the index, so the preceding command can be undone in turn. Trip cleanup happens outside the event history. Undo preserves a claim still held on the row and can restore a released claim only during the original shopping trip.

Changing a shopping variant and replacing a product both sum demand, keep a manual request if either entry was manual and preserve a single claimant. Conflicting claimants produce `shopping_conflict`. A variant merge returns mixed checked and open demand to the open list. Product replacement rejects that combination.

### Command results

The response contains one result per command.

```python
class CommandResult(Struct, omit_defaults=True):
	id: UUID
	status: Literal["applied", "duplicate", "rejected"]
	reason: Literal["food_not_found", "location_not_found", "invalid_entry", "event_not_found", "cannot_undo", "stock_changed", "invalid_barcode"] | None
	saving: Saving | None = None
```

A newly credited skipped purchase returns `saving` with `value_cents`, `currency` and `exact`. The phone shows a neutral acknowledgement until that command returns credit. It never needs a monthly ranking to price a skip.

A `rejected` result can mean a conflict or an invalid request such as a shopping entry with both a food and text. The phone drops the rejected command, reports the problem and refreshes the household state. A malformed body such as `units: 0` returns `400` for the whole request.

### Rules that make offline phones converge

Two phones can send commands that were written against an older stock. Individual lot commands follow these rules. Stock checks use the stricter validation above.

- `use_up` and `discard` remove at most the units that exist. Two phones that both use up the last milk end with no milk and two events. The second event records `units: 0`.
- A command for a lot that no longer exists is applied as a no-op and recorded as an event.
- `add`, `move`, `freeze`, `open`, `set_expiry`, and `set_variant` merge into the target lot if one already exists with that key. A merge adds the units and keeps the emptier opened unit, the earlier opening date, the earlier day in the freezer, `use_by` if either lot has it, a typed date over an estimate, the first add, and the latest confirmation.

Two commands for the same lot that each assume the lot is still there, such as a move on one phone and a use-up on the other, can still end differently depending on order. Undo rejects a stale snapshot with `stock_changed` if a later active edit touched the same lot, price, shopping entry or link.

### The shared test cases

The frontend runs the same `apply` logic for optimistic updates, so an add shows on screen before the server answers. Two implementations of one rule set can drift apart. To prevent this, `shared/stock-cases.json` holds a list of cases, and pytest and Vitest both load the file and run every case. A rule change that updates only one implementation fails CI.

The format:

- `lot_defaults` holds a full lot. Each lot in a case lists only the fields that differ, and a runner merges the defaults in.
- Each case has `name`, `stock` (lots), `command` (the wire format of `POST /commands`), `expected` (lots), and `units`, and optionally `actor` (a key of `actors`, default `anna`) and `needs_review` (default false).
- `stock` and `expected` are sets. Compare them without regard to order.
- Dates and times are strings. A lot copies `occurred_at` from the command unchanged, so string comparison works in TypeScript.

## Read API

```
GET  /api/me                                         user, households with role and member count, main household
PUT  /api/me                                         locale, main household, digest_times (one or more "HH:MM" values), onboarded
GET  /api/households/{id}                            household, your role, locations, members
PATCH /api/households/{id}                           rename, owner only
GET  /api/households/{id}/stock                      all lots, shopping entries and running trips, with an ETag
PUT  /api/households/{id}/shopping/trip              start your shopping trip, or extend it to two hours from now
DELETE /api/households/{id}/shopping/trip            end your shopping trip
PATCH /api/households/{id}/membership                your own settings for the household: notify_trips, notify_expiry, notify_check, icon
POST /api/households/{id}/check-reminder             ask for one fridge check reminder: {at} within 7 days, or {next_reminder: true}
DELETE /api/households/{id}/check-reminder           take that reminder back
GET  /api/households/{id}/foods                      categories, foods with habits and predictions, the add grid
GET  /api/households/{id}/foods/search?q=            trigram search over food_terms
GET  /api/households/{id}/barcodes                   all aliases, for the offline cache
GET  /api/households/{id}/barcodes/{code}/resolve    alias, suggestion, or nothing, with the Open Food Facts product as a hint
GET  /api/households/{id}/events?food_id=&before=&limit=   history, newest first, paged by event id
GET  /api/households/{id}/stats                      rescued this week, this and last month's tallies
GET  /api/households/{id}/waste?month=               the waste log for one month, the current one by default
GET  /api/households/{id}/recipes                    all recipes with their ingredients, by name
POST /api/households                                 create a household
POST /api/households/{id}/invites                    owner only, returns the code and the link
GET  /api/invites/{code}                             household name and inviter, before joining
POST /api/invites/{code}/accept
PATCH /api/households/{id}/members/{user_id}         role, owner only
DELETE /api/households/{id}/members/{user_id}        owner only, or the member themselves
POST /api/households/{id}/locations                  add a location: name and kind
PATCH /api/households/{id}/locations/{location_id}   rename a location or change its kind
PUT  /api/households/{id}/locations/order            all location ids in the new order
DELETE /api/households/{id}/locations/{location_id}  only an empty location, never the last one
GET  /api/health
```

`GET /stock` returns `{lots, shopping, trips}`: every lot, every shopping list entry, and the shopping trips whose `ends_at` is in the future as `{user_id, started_at}`. A household has a few hundred lots at most, which is a few tens of kilobytes. The phone always fetches the full list, so the app needs no change tracking. The response carries an `ETag`, and an unchanged stock costs a `304`.

`GET /events` returns each event with its kind, user, times, food, `units`, whether it was undone, and the original command. Item detail asks for one food's history with `food_id`. A page holds `limit` events, 50 by default, and `next_before` is the id to pass as `before` for the next page, or null at the end.

`GET /stats` serves the home and household screens. Weeks start on Monday and months on the first, in the household's time zone:

- `rescued_this_week`: units used up this week from lots whose date was at most three days after the day they were used up, overdue lots included.
- `this_month` and `last_month`: units `eaten` (`use_up`), `frozen` (`freeze`), and `thrown_away` (`discard`).
- `week_streak`: the weeks in the household's streak, and `week_kept`: whether the running week is one of them. A week is active when it holds an event that says something about the food in the kitchen (`KITCHEN_KINDS` in `stock/streak.py`: adding, removing, moving, freezing, opening, dating and confirming; not lists, recipes or names). `week_streak()` walks back from the running week, counts active weeks and stops at two quiet weeks in a row. The running week is never a quiet one, because it can still be kept.

Undone events do not count.

`GET /waste` serves the waste log. `months` holds the tallies of the six months up to the shown one, oldest first, so the screen can compare with the month before and count how many months in a row waste went down. `entries` lists each `discard` of the shown month, newest first, with its event id, food, variety, person, and units. `top` names the three foods thrown away most often in the three months up to the shown one, with a tip: `opened` when at least half of those lots had been opened, otherwise `days`, the typical number of days between buying and throwing away. `gone` never counts as waste, and undone events do not count. The impact report's `top_wasted` adds `early_location_id`: the place most of those lots were kept, when at least half of them were thrown away before their date or had none (`spoiled_early_in` in `stock/routes.py`). The phone offers `set_shelf_life` there with `days - 1`, unless the household fixed the days or the shelf life is that short already (`shorterShelfLife` in `ui/wasteFix.ts`).

`GET /impact` serves the food report. Its `spending` holds one entry for each of the same six months, oldest first, whatever `range` asks for: the month's `cents` and its `categories`, largest first. It sums the `add` events that carry a receipt's `unit_price_cents`, counted in the month they were added on the household's clock, under the category the food has today. The price is per pack, so an add of ten eggs with `pack_size` 10 counts once. An add without a price is left out, since nobody said what it cost, and so is an undone add. `category` is null for a food that was deleted since. It reads `events` only, so it needs no table and no migration.

`rescued_foods` holds the units eaten and frozen close to their date in the chosen `range`, by food and variety, most first. A purchase skipped because the food was at home is worth money but is no rescued food, so it counts in `avoided_items` only. Together they add up to `rescued_items`, which older phones still show. The assistant's `get_impact_report` sends the two apart. A phone can meet a report without the breakdown, from its cache after an update or from the old server while a deploy rolls, and then shows the combined count without a mosaic. The phone draws the mosaic on the report from them: `ui/rescued.ts` turns the report into a `RescuedPeriod` and `ui/mosaic.ts` lays out its tiles, both without any DOM, and `ui/RescuedMosaic.tsx` draws them.

Locations, household names, and members change rarely and need a signal. They use plain REST endpoints and work online only.

## Households

The server creates a user together with a household named after them ("Haushalt von Anna", "Anna's household"), three default locations named in the user's locale (Kühlschrank, Gefrierfach, Vorratskammer, or Fridge, Freezer, Pantry), and an owner membership, in one transaction. Google sign-in and the dev sign-in share this path. The migration that added households gave every existing user a household the same way.

An invite is a code such as `4KQ7-M2XD-9HBF-T3WC`: sixteen Crockford base32 characters, 80 random bits, valid through the next day in the household's timezone, so one to two days. The server sends that last day with the code, so the app names it without working out the household's date itself. That is far past guessing by request, and still short enough to type; codes of eight characters minted before still work until they expire. Anyone signed in who opens it in that time can join, so an owner can post one link in a group chat. The household screen shows it to copy and as a link, `/invite/<code>`. People type codes, so the server ignores case and dashes and reads `O` as `0` and `I` and `L` as `1`. `GET /api/invites/{code}` shows the household name and the inviter before joining. An unknown or expired code answers `404`. Accepting an invite for a household you are already in changes nothing. An invite works only while its maker is an owner of the household, so an owner who is removed, leaves, or is made a member cannot rejoin with a code they kept.

Leaving or removing a member follows three rules:

- An owner can remove anybody. A member can remove only themselves.
- The last owner cannot leave while other members remain (`409`, `last_owner`).
- Voluntarily leaving the only household returns `409 only_household`. If an owner removes someone with no other membership, the server creates a private household for that person in the same transaction. Leaving the main household makes the oldest remaining membership the main household. A household without members is deleted.

An owner hands the household over by making another member an owner (`PATCH .../members/{user_id}` with `role: owner`), and can then step down or leave. The last owner cannot become a member (`409`, `last_owner`).

Every member can manage locations, because where food goes is part of keeping the stock. A location is deleted only when no lot is in it (`409`, `location_not_empty`), and the last location stays (`409`, `last_location`). Habits that pointed at a deleted location fall back to the first location of the food's kind. The location endpoints answer with the whole household, so the phone replaces its copy in one step.

## Authorization

Litestar guards run before every handler:

- `require_session` reads the `__Host-speis_session` cookie, hashes it, and loads the session and user. It runs on every route except `/api/auth/*`, `/api/health`, and `/api/alexa`.
- `require_membership` runs on every route under `/api/households/{household_id}/`. It loads the membership and rejects the request with `404` if there is none. A `404` instead of `403` hides which households exist. The handler receives the `Membership` as a dependency.
- `require_owner` is added to owner-only routes. It answers `403`, because the caller is already a member.

Household writes recheck membership after taking the household lock. This includes stock commands that take a shared lock for a single resource. Owner-only changes recheck the caller’s role as well. If a removal or demotion commits while a write is waiting, the write must still meet the new access rules.

### Cross-site request protection

The session cookie is `HttpOnly`, `Secure`, `SameSite=Lax`, and has the `__Host-` prefix. Every request that changes data must also carry an `Origin` header equal to `PUBLIC_URL`. A small middleware rejects all other requests that change data. `/api/alexa` is exempt because Amazon signs those requests, and so is a route whose `opt` sets `skip_origin_check`: the mail worker's `POST /api/inbound/receipts` carries a secret instead.

## AI assistants (MCP)

`POST /api/mcp` is a stateless JSON-RPC endpoint for Claude, ChatGPT and other assistants. A **connection** is one bearer token of one member. It reaches one or more of that member's households, because many assistants accept a server address only once.

```sql
mcp_tokens (
  id uuid pk,
  created_by uuid not null references users on delete cascade,   -- the member who connected
  household_id uuid,                     -- only for the version before mcp_token_households, see below
  name text not null,
  token_hash bytea unique not null,      -- sha256, the token itself is shown once
  token_prefix text not null,
  created_at timestamptz not null,
  last_used_at timestamptz,
  revoked_at timestamptz,                -- set when the member disconnects everywhere
  unique (id, created_by)
)

mcp_token_households (
  token_id uuid,
  user_id uuid,
  household_id uuid,
  created_at timestamptz not null,
  primary key (token_id, household_id),
  foreign key (token_id, user_id) references mcp_tokens (id, created_by) on delete cascade,
  foreign key (user_id, household_id) references memberships (user_id, household_id) on delete cascade
)
```

The two composite keys mean that a connection can only reach households its own member belongs to. Leaving a household, or being removed from it, deletes that one row, and the other households stay connected.

### Life of a connection

1. **Choosing.** The consent screen `/oauth/authorize` lists the member's households with checkboxes. It preselects the household last open on this device, or the only one, and otherwise none. `POST /api/oauth/authorize` stores the choice in `mcp_oauth_codes.household_ids`. A key made by hand (`POST /api/households/{id}/mcp-tokens`) takes the same `household_ids`.
2. **Issuing.** The token exchange connects the chosen households the member still belongs to, and fails with `invalid_grant` when none is left. Leaving the first chosen household before the exchange cancels the ten-minute code. A household takes at most 20 active connections.
3. **Changing.** `PUT /api/households/{id}/mcp-tokens/{token_id}/households` replaces the selection. Only the member who connected may do this. The assistant keeps its token and needs no new sign-in.
4. **Removing.** `DELETE /api/households/{id}/mcp-tokens/{token_id}` removes this household from the connection, and every member of the household may do it. `DELETE /api/households/{id}/mcp-tokens/{token_id}/households` ends the whole connection, and only the member who connected may do that.
5. **Dead.** A connection with no household left answers `401`. The hourly OAuth cleanup deletes it.

Every one of these steps locks the households first, in id order, and then the code or connection row. Leaving a household takes its locks in the same order.

`GET /api/households/{id}/mcp-tokens` lists every connection that reaches the household. For each one it names only the connected households that the caller is also in, so nobody learns of a member's other households.

### Which household a call is about

`ToolSpec.call()` in `mcp/registry.py` decides this once, before any tool runs, with `resolve_households()`. Tools still receive exactly one household id and never see the others.

The bearer token is checked before that, so access can end in between. `enter_household()` therefore checks the connection and the membership again when the tool starts. For a write it first locks the household and the connection until commit, so a removal comes either before the write, which is then refused, or after it.

Every tool takes an optional `household`: an id, or the exact name when only one connected household has it.

| `household` | One connected | Several connected, tool reads | Several connected, tool writes |
| --- | --- | --- | --- |
| left out | that household | every household, one group each | `household_required`, nothing changes |
| id or unique name | that household | that household | that household |
| matches two households | not possible | `household_ambiguous` | `household_ambiguous` |
| anything else | `household_not_connected` | `household_not_connected` | `household_not_connected` |

Each of these errors lists the connected households. `list_households` returns them with their member count. The server keeps no current household, because a forgotten one would put food into the wrong home. The dispatcher adds `household` and `household_id` to every answer about a household, refusals included. Arguments that do not fit the schema are refused before any household is chosen.

A combined read returns `{"households": [...]}` with one group per household. The groups share 200 rows evenly, at least one each. Every longer list is cut, keeps its full `count`, and is marked with `truncated` and `shown`. The assistant gets the rest by naming the household. `list_events` pages by itself, so its `limit` is lowered to the share and each group has its own `next_before`. Arguments that belong to one household (`before`, and `location_id` in `list_stock`) need `household` as well.

Ids of lots, locations, custom foods, recipes, shopping entries and events are looked up inside the household of the call. An id from another household is not found, even when the same connection reaches both.

### Upgrading

The previous version runs for a moment against the new schema, and it reads and writes only `mcp_tokens.household_id`. The migration therefore keeps that column, copies it into `mcp_token_households`, and adds an insert trigger that does the same for tokens the previous version still issues. The new version fills the column only while a connection reaches a single household. The previous version answers `401` for a connection to several, because it could not tell which one a write is for. A code with `household_ids` null comes from the previous version and means its `household_id`.

## Google sign-in

The backend implements the OpenID Connect authorization code flow with PKCE. It uses `httpx` for the token request and `joserfc` to verify the ID token against Google's published keys.

1. `GET /api/auth/google/start?next=/h/...` creates `state`, `nonce`, and a PKCE verifier. It stores them in a short-lived signed cookie and redirects to Google.
2. `GET /api/auth/google/callback` checks `state`, exchanges the code, and verifies the ID token signature, `iss`, `aud`, `exp`, and `nonce`. It also checks that `email_verified` is true.
3. The backend finds the user by `sub`. If the user is new, it creates the user, a household, the default locations, and an owner membership in one transaction. A new user's locale comes from the browser's `Accept-Language` header, with German as the default.
4. The backend creates a session with a 32-byte random token. The session lasts 180 days and extends on use. The backend redirects to `next`.

The backend checks that `next` is a local path before redirecting to it, and `start` answers `400` otherwise. An absolute URL in `next` would make the app an open redirect.

A callback that fails any check, or that Google sends with an error, redirects to `/login?error=sign_in_failed` and creates no session.

Phase 0 tests this flow in an installed iOS app. If the session cookie lands in Safari instead of the app, the fallback is Google Identity Services. The page then receives the ID token in JavaScript and posts it to `POST /api/auth/google/id-token`. Steps 3 and 4 stay the same.

## Food catalog and search

`backend/src/speis/foods/foods.yaml` lists the built-in foods and their categories. Each category has a name in both languages, a tile colour pair, an icon, and a rough shelf life per location kind with a date kind for custom foods; the list order is the order of the inventory groups. Each food has a key, a name in both languages, aliases (spelling variants and both languages), a category, an icon, a default location kind, shelf lives per location kind, an optional shelf life once opened, a default date kind (`use_by` for fresh meat, fish, and cream, `best_before` otherwise), and Open Food Facts categories. The two-letter tile label defaults to the first two letters of each name, and an entry can override it. The file also lists the starter set for the add grid. A test checks that the file parses, that every food and category has an icon, and that its categories match the `Category` type, which reaches TypeScript as a string union.

Each icon name in `foods.yaml` selects a colour illustration in `frontend/scripts/food-icons/`. Use the [food icon design system](food-icons.md) and `pnpm food-icons:studio` to preview drafts in the app’s tile component. Run `pnpm food-icons` from `frontend/` to regenerate `src/ui/foodIcons.gen.ts`. Generation fails for missing illustrations and `mise run check:generated` detects stale output.

`food_icon()` in `foods/catalog.py` looks up built-in foods by key without a database column. It returns `None` for custom foods and removed entries. The frontend’s `foodIcon()` in `data/map.ts` maps unknown names to `null`, including names from a newer server. `Tile` shows letters in that case.

The command `litestar speis sync-foods` upserts every entry into `foods` and rebuilds the `food_terms` rows for built-in foods. A built-in food's id is `uuid5(SPEIS_NAMESPACE, key)`, so the command gives the same ids on every run. The container runs the command on every start, after the migrations. A food removed from the YAML file stays in the database. Lots and habits can still point at it. The command also moves a household's own foods out of a category that no longer exists, into the one that took its place. The running app repeats this every five minutes, because during a deploy the old container can still save such a food after the new one's sync.

`GET /foods` returns everything the add screen needs offline, in one response:

- `categories`: key, names, tile colours, icon.
- `foods`: every built-in food and the household's custom foods, each with its `icon` (`null` for a custom food), the household's `add_count`, `min_quantity` (1 without a habit), `default_location_id` (the habit, else the first location of the food's kind), and `predictions`, a map from location id to what sets the shelf life there, one layer per source: `fixed`, the days the household set; `learned`, the lower median of its typed dates as `days` with their `count`; and `built_in`, the catalog default. Each is `null` when that source has nothing, and a place where all three are `null` is left out. The server computes the median. The frontend's `resolve` picks the layer that wins, the same rule as the server's, and labels an estimate by that source. With the layers, a fixed value the outbox still holds shows over the learned days, and a forget shows the built-in days, without the server.
- `frequent`: the ids for the add grid, the 24 foods with the highest `add_count`, topped up with the starter set.

Each food also has `variants`, the varieties the catalog suggests. A food in `foods.yaml` may list them, as flour lists its types `405`, `550`, `630`, `1050`, and `Tipo 00`. The catalog also supplies stable values for red grapes, sparkling water, vanilla pudding and other varieties. The client localises the chip caption separately from the value. If only one equivalent spelling is already in use, the chip keeps that spelling. Changing a drawing or receiving an unknown icon leaves the food’s choices intact. The [food icon design system](food-icons.md#variety-modifiers) lists these choices and the rules for printed descriptions. The add sheet's Sorte chips show the varieties the household uses for the food first, from its lots and its barcode links, then these suggestions, each once (`variantChips()` in `add/variants.ts`). A suggestion is never set on its own.

Search normalizes the query with `lower(unaccent(q))`. It matches `food_terms` rows by trigram similarity, by word similarity (so "mil" finds "milch" while the user types), or by prefix, limited to built-in foods and the household's custom foods. It ranks by the best of similarity and word similarity, plus a bonus for a prefix match. Foods the household adds often rank higher on equal score. It returns at most 20 foods in the `GET /foods` shape.

### Expiry prediction

Adding has no date step. The phone puts the predicted date on every add and sends `estimated: true`; the screens show such a date with "~". Only a date someone typed is exact.

`shelf_life_layers(food, habit, location)` gathers the layers, and the pure `resolve(layers) -> Prediction | None` picks one:

1. If `habit.fixed_shelf_lives[location]` is set, take it.
2. Otherwise, if `habit.recent_shelf_lives[location]` has values, take the lower median.
3. Otherwise take `food.shelf_life_days[location.kind]`. A custom food has no shelf lives of its own, so it takes its category's `shelf_life_days[location.kind]` from `foods.yaml`. Category estimates lean short.
4. Otherwise return `None`.

Every `add` with a typed expiry date appends `expires_on - today` to `recent_shelf_lives` and keeps the last five values. A typed `set_expiry` for a sealed lot appends `expires_on - added_on`, with `added_on` the day of the add in the time zone of the correction: a correction is remembered for that food in that place. A negative count teaches nothing. `learned_shelf_life` in `stock/apply.py` holds these rules, and the phone's `learnedShelfLife` mirrors them to say when Speis learned; `shared/stock-cases.json` keeps the two equal. Estimates teach nothing, so they cannot reinforce themselves.

`GET /foods` also returns each category's `shelf_life_days`, `opened_days` and `date_kind`. A custom food created offline estimates from them until the server has seen it.

**Once opened.** `opened_days` in `foods/predict.py` resolves how long a food keeps once opened, and `GET /foods` returns the result as the food's `opened_days`: the lower median of `habit.recent_opened_days`, else `food.opened_days`, else, for a custom food, its category's `opened_days` from `foods.yaml`, else `None`. A catalog food without days does not take its category's, as the catalog leaves them out on purpose for foods like butter. A typed `set_expiry` for a lot with `opened_on` appends `expires_on - opened_on` to `recent_opened_days` and keeps the last five; a negative count teaches nothing (`learned_opened_days` in `stock/apply.py`). Such a date never taught the sealed shelf life. The drift model reads the same resolved value.

## Barcode resolution

`GET /barcodes/{code}/resolve` returns one of three shapes, tagged by `type`:

```python
class Product(Struct):                    # what Open Food Facts calls the package
	name: str | None                      # in the user's language if Open Food Facts has it
	quantity: str | None                  # "200 ml"

class Known(Struct, tag="known"):
	food_id: UUID
	variant: str | None                   # the variety the code or line was linked with

class Suggested(Struct, tag="suggested"):
	food_ids: list[UUID]                  # best match first, at most 3
	product: Product | None               # None for a receipt line

class Unknown(Struct, tag="unknown"):
	product: Product | None               # None when Open Food Facts has nothing
```

1. The backend looks up `barcode_aliases` for the household. A hit returns `Known` at once, without a network call.
2. The backend checks the local `retail_barcodes` table. It asks Open Food Facts when the barcode is missing, or when the local product has no category tags and the name and brand give no match. A recognized non-food product such as Vivess clothing returns `Unknown` with the product details, even if the title mentions a food.
3. For a live lookup it fetches `{OFF_URL}/api/v2/product/{code}?fields=product_name,product_name_de,product_name_en,brands,quantity,categories_tags`. The request has a 3-second timeout and a `User-Agent` of `Speis/<version> (<PUBLIC_URL>)`. The process keeps every answer, a miss included, for ten minutes; a timeout or error is not an answer and is not kept (`CACHE_SECONDS`, at most 10,000 barcodes), so asking again for the same barcode does not reach Open Food Facts, which blocks an IP that asks too often. The backend matches `categories_tags` against `foods.off_categories`. Open Food Facts lists categories from general to specific, so the backend ranks the most specific match first. A food with `off_name_words` matches only when the product name holds one of them, and then ranks first: Open Food Facts files "High Protein Pudding" under `en:puddings` like any pudding, so only the name tells Proteinpudding from Pudding.
4. If no category matches, the backend tries the product name and brand. A match returns `Suggested`. A product without a match returns `Unknown` with the product, so the sheet can still show "Schlagsahne 30 %, 200 ml" while the user picks a food. A timeout, an error, or an unknown product returns `Unknown` without a product.

Run `uv run python scripts/build_retail_brands.py` from `backend` to regenerate `retail_brands.tsv`. The generator combines the bundled barcode snapshot, supermarket labels in `STORE_BRANDS` and classifications in `scripts/store_brands.tsv`. Supplying `--rewe`, or `--titles` with a store's product titles by brand (repeat it for several stores), gives fresh store observations priority for the brands they cover.

For Austria, check [BILLA's own brands](https://www.billa.at/sortiment-und-eigenmarken/eigenmarken) against the product names in its [shop directory](https://shop.billa.at/marken). The catalog uses [BILLA Free](https://shop.billa.at/produkte/billa-free-naturjoghurt-00888223) to keep the English word “free” available in ordinary product names.

| How Speis matches a product | BILLA Austria labels |
| --- | --- |
| Look up the food following the label | BILLA Bio, BILLA Genusswelt, BILLA immer gut, clever, Da komm ich her!, Free, Hofstädter, Ja! Natürlich, Omis Schmankerl von BILLA, BILLA Simply Good, Vegavita, Wunderlinge |
| Suggest eggs | [Tonis Freilandeier](https://shop.billa.at/marken/toni-s-freilandeier) |
| Suggest an energy drink | [Full Speed](https://shop.billa.at/marken/full-speed) |
| Match within the alcohol category | FranzLeopold, Larsini, Wegenstein |
| Skip food suggestions for pet products | [ZooRoyal](https://shop.billa.at/marken/zooroyal) |

To prepare a new barcode import, place the retail listings in `backend/data/german-retail/` and run `uv run --script scripts/build_retail_barcode_index.py` from `backend`. An optional local Parquet path replaces the remote Open Food Facts export. The script writes `retail_barcodes.csv.gz` beside the listings.

The resolve endpoint stores nothing. The product name becomes the scan's variety only when the user adds it (see [Varieties from text](#varieties-from-text)). The alias is created by the `link_barcode` command (`barcode`, `food_id`, `variant`, `pack_size`) after the user confirms. For a food counted by the piece, `pack_size` is the pieces in that package; `Known` and `GET /barcodes` return it, and the phone links the code again when the user changes the pack size in the scan sheet. Linking a barcode that already has an alias replaces it, which is how **Not this?** fixes a wrong alias. A known barcode is added at once with its variety. The phone sends `link_barcode` again when the user adds it with another food or another variety, so the next scan brings the last variety. `link_barcode` cannot be undone; linking again fixes it. Offline, the phone resolves known barcodes from its cached alias list (`GET /barcodes`) and treats every other barcode as `Unknown`.

The backend validates the barcode at the boundary. It must be 8, 12, or 13 digits with a correct GS1 check digit, or an 8-digit UPC-E code whose check digit matches its expanded UPC-A form. Anything else answers `422` with the detail `invalid_barcode` before the backend calls Open Food Facts, and `link_barcode` rejects it with `invalid_barcode`. The backend stores codes as scanned and does not convert UPC-A to EAN-13, so the phone's offline lookup needs no conversion either.

## Receipt import

For an unresolved line with a receipt key, the member can open the food picker and scan
the package barcode. The receipt stays in review while the member confirms the food.
Adding a checked line sends the stock addition with its original receipt key and barcode
and saves any changed household links. Replacing the food discards the pending scan.
An unresolved scan leaves the picker available. This flow never updates the shared
catalog. See [product review](product-review.md) for the separate offline workflow.

`POST /receipts` takes a multipart upload of a receipt PDF, including a BILLA receipt with a text layer. `POST /receipts/photo` takes a photo of a paper Aldi, BILLA or REWE receipt, or the screenshots of a receipt in the EDEKA app, 1 to 8 images in one `file` field in the order the user picked them. Both return one item per food line.

```python
class Receipt(Struct):
	items: list[ReceiptItem]
	missing: ItemsMissing | AmountMissing | None  # what the receipt itself shows was not read
	total_cents: int | None      # the printed amount due
	price_note: UnreadPrices | PriceMismatch | None

class ItemsMissing(Struct, tag="items_missing"):
	count: int                            # Aldi's printed `35 Artikel` less the item lines read

class AmountMissing(Struct, tag="amount_missing"):
	cents: int                            # the shortfall against the sum being checked

class UnreadPrices(Struct, tag="unread_prices"):
	count: int

class PriceMismatch(Struct, tag="price_mismatch"):
	short_cents: int | None = None

class ReceiptItem(Struct):
	text: str | None                      # the alias key: "H-MILCH MINUS L", or "ALDI 665935"; None: never linked
	name: str                             # what the receipt printed: "H-MILCH MINUS L", or "SCHMAND LF 24%"
	units: int                            # 2 for a following "2 Stk x 1,89" line
	line_price_cents: int | None          # printed amount for all units
	unit_price_cents: int | None          # rounded unit price for stock
	match: Known | Suggested | Unknown | NotFood  # barcode resolution's shapes, product always None

class NotFood(Struct, tag="not_food"):
	pass                                  # the household marked this line as not food
```

The phone shows `total_cents` whenever the receipt has a legible, positive amount due within the supported range. `checked()` in `receipts/verify.py` compares signed amounts before duplicate lines merge. Deposits, returns, cancellations, fees and discounts count even when they have no stock row. An intermediate subtotal never counts twice. BILLA checks the subtotal before discounts. EDEKA paper checks the amounts against `SUMME` or, on a `KASSENBON`, against `ZWISCHENSUMME` before the deposit return. On a `KASSENBON`, the amount due must equal the subtotal less deposit returns. This also identifies it when OCR has shifted the price column.

- Fewer items than the printed count give `ItemsMissing`, even when prices are unreadable. When the count is met, a difference in money alone cannot establish that an item is missing.
- Only photos get a price note. Each item line without a readable amount contributes one to `UnreadPrices`. A printed zero is a known amount. When the prices that were read already exceed the total, one of them is wrong and the note is `PriceMismatch` instead. The same note applies on EDEKA paper when an amount stands on no item's line while another price is unread, since OCR may have shifted the whole column. The app shows this quiet note and the total, omits the partial sum and offers the photo. The note alone never asks for confirmation.
- With all prices read and no count, a shortfall normally gives `AmountMissing`. The app subtracts the gap from the printed total to show the amount read. On a photo, if increasing one digit on one line could close the gap without a carry, `PriceMismatch.short_cents` gives the difference. A €4.79 line read as €4.19 leaves €0.60. A genuinely missing €2.00 item can look like a misread digit too. On photos a sum above the total, an impossible gap or a discrepancy with unreliable figures gives a quiet `PriceMismatch`. PDFs, forwarded eBons, shortcuts and model reads keep the exact shortfall check when all prices are present. A missing price or an overage on these channels leaves the other prices available for stock.
- `ReceiptLine.amount_cents` gives the line amount. A saved line carries an explicit `line_price_cents` when the product of units and unit price cannot represent it, including an explicit null when only some repetitions were priced. Older rows still work. Merging adds the exact amounts and moving preserves them before applying quantity edits. `ParsedReceipt.stock_price()` gives stock and spending every price that was read. An unread price costs only its own line. Only a `PriceMismatch` withholds them all, since one is wrong and nobody knows which. The amounts stay visible for review. The rule applies to automatic imports as well as a receipt reopened after waiting, a move or undo.

`text` is the key that `link_receipt_text` stores and the phone sends back. `name` is what the phone shows and what the backend searches foods with. They are the same for REWE and Kaufland. Aldi prints a 6-digit article number before each name, and Aldi Süd printed a 4- or 5-digit one until 2019, so its key is `ALDI <number>`: a letter that OCR misreads in the name never breaks a remembered link. An Aldi Nord receipt from before 2020 prints no number, and its key is the name.

BILLA keeps the printed label in `text` so existing household links still work. For display and search, `name` drops the leading `IC` price flag identified on the receipt as [Immer Clever Preis](https://immercleverpreis.billa.at/). It expands the [REWE brand codes](https://port-international.com/wp-content/uploads/2022/01/PRP_Handbuch_20140723_Englisch_rev.2.pdf#page=8) `CV` to clever and `DKIH` to Da komm ich her! For example, `IC CV EISCAFÉ CAPPUC.` becomes `CLEVER EISCAFÉ CAPPUC.`, matching [Clever Eiscafé Cappuccino](https://shop.billa.at/produkte/clever-eiscafe-cappuccino-00810102).

BILLA sells [Jausensackerl meal deals](https://assets-eu-01.kc-usercontent.com/cc0b17b0-a734-010a-8710-f644b7ee1f24/5fd97f8e-a908-4873-afac-aae27bb9f749/01_04_BILLA_KW10_2GoBons.pdf#page=2). Speis suggests a packed lunch for named editions such as `JAUSENSACKERL XTRA`. The word alone can also mean a paper bag. For `SONNENBW./BEINSCHI`, the filling in [Sonnenblumenweckerl mit Beinschinken](https://fddb.mobi/de/billa_feinkost_sonnenblumenweckerl_mit_beinschinken_1454442.html) distinguishes a filled roll from a plain roll.

The worker runs extraction and store parsing together. The time limit is 10 seconds for a PDF and 90 seconds for local photo OCR. The 10 seconds count from when a worker process begins the job, so a slow process start does not use them up. The 90 seconds include the start. A PDF waits up to 30 seconds (`START_SECONDS` in `receipts/worker.py`) for a free worker slot and then as long for the worker to begin. After that the answer is `503 receipt_reader_unavailable`. In `receipts/stores.py`, `parse_text()` caps extracted text at 256,000 characters and 4,000 lines before calling `parse_receipt()`. It limits the result to 200 distinct search keys. Oversized receipts return `413 receipt_too_large` and unsupported formats return `422 unsupported_receipt`. When collection is enabled, other readers can still answer if local OCR fails.

`parse_receipt()` tries each store's parser in turn and takes the first that finds its store in the text and reads at least one product; a parser raises `NotAReceipt` otherwise. A parser that finds its store but no product passes the text on, so an older layout that the store's rules do not know never gives an empty receipt: the next rules read it, or the phone shows `unsupported_receipt` and the user's correction takes over. `PARSERS` and `PHOTO_PARSERS` map store keys (`rewe`, `kaufland`, `edeka`, `aldi`) to parsers, and `StoreReceipt` is the `ParsedReceipt` with the key of the store that read it, which a waiting receipt keeps. `read_pdf_receipt()` reads a PDF for `POST /receipts` and for receipt mail alike. `match_receipt()` then finds each row's food. Parsers return one line per printed line, and `parse_receipt` then merges lines with the same text into one row with their units summed, in the order they first appear, for every store in one place: Aldi prints a line per item, and Kaufland prints `EHRM.PROTEIN PUDD.` as 1, then 3, then 1 further down, which is one row of 5. A line without a key stays on its own. PDF uploads and forwarded PDFs use `UPLOAD_PARSERS`, and photos use `PHOTO_PARSERS`. Both try store-specific rules before the generic parser. `parse_rewe` in `receipts/rewe.py` reads a REWE eBon. Its items are the lines between the `EUR` header and the total line, `SUMME` and `EUR` followed by the amount. Other stores print the same layout (an EDEKA eBon has an `EUR` header and a `SUMME` line too), so that layout alone claims nothing. A text is a REWE receipt when a line above the header names `REWE` in any case, letter-spaced as `R E W E` at some markets, or when REWE's till printed it. Each market prints its own head (`REWE Markt GmbH`, an owner's `oHG`, `R E W E`), and some print none: only the street, the city and `UID Nr.`. What every eBon prints, whatever the head, is the till's serial number under the total, `Seriennnummer Kasse: REWE:` and hex pairs (sic, three n), on all 26 sample PDFs from ten markets. It names the maker of the till, not the market, so an EDEKA, Kaufland or Wolt receipt, which comes from another till, never prints it, and a near miss such as `Seriennummer Kasse: 00:11` or an EDEKA `Kasse: 1` line does not match `Kasse: REWE:`. Nahkauf's tills are REWE's and print it too, so `PARSERS` tries Nahkauf before REWE. Nahkauf needs its name above the header, as `N A H K A U F` or in any case, or its website `www.nahkauf.de` under the total, which keeps a Nahkauf market with no name in its head from reading as REWE. The corpus cuts each text after the total, so its REWE receipts are read by the name in their head, and unit tests cover the till line on synthetic text. Without the header, the payment, unit counts and tax letters can identify the till layout. A divider or a page footer in between does not end them, and neither does an item called `SUMMER ROLLS`. Each item line ends in an amount and a tax letter, so a divider or a footer is no item. A `2 Stk x 1,89` line sets the units of the item line above it, even with other lines such as a page break or a weight in between, within the 1 to 999 that `add` accepts; a weight line such as `0,512 kg x 3,99 EUR/kg` leaves them at 1. The parser drops deposit and empties lines (`PFAND`, `LEERG`, `LEERGUT`), coupons and discounts, and every line with a negative amount; a `Stk` line under one of them sets nothing. `parse_rewe_photo` reads the text of a photo of a paper REWE receipt with the same loop and its own rules (`_Rules` in `rewe.py`: store, count line, total, item), so the PDF rules stay strict. A line above the header must name `REWE`, or `RENE`, as OCR read it once, and the items end at the first line that starts with the word `SUMME`. OCR puts words of about one height on one line, and on a flattened photo the `EUR` header, which stands between the store's last head line `UID Nr.` and the first item, can join either: `_header_apart()` puts it on a line of its own again, under the `UID Nr.` line or over the item. The paper curls, so OCR reads a price a line or more off its name, or as junk such as `BBBBBB` or `14,`, and a name can lose its price or gain its neighbour's. The first column with at least two letters supplies the name even if the amount is lost. A detached amount fills the earliest gap, even if an intervening item has its own price. A price above the first product indicates that the column starts one row early. Only a complete column is paired. Otherwise each row keeps its own amount. When tax letters collapse into one box, a discrepancy can come from the damaged column. A first column that is only `EUR` is the currency of the total that OCR put on a line of its own, and no item. A count line is any line that starts with a number and `Stk`, such as `2 Stk x2,69`, `2 Stk ×` or `44 Stk X..`, and deposits and empties drop by name. On the sample photo this gives the same 18 rows and units as the eBon PDF of the same shop; OCR spaces one name differently (`W. SUESS SCHOKO` for `W.SUESS SCHOKO`). `parse_kaufland` in `receipts/kaufland.py` reads a Kaufland receipt. Its items are the lines between the `Preis EUR` header and the `Summe` total. Each item line ends in an amount and a tax letter, and a count such as `2 * 7,79` sits on the item line or, under a name too long to share it, on the next line, which carries the amount. A positive PDF amount requires its separate tax letter so that a size at the end of a wrapped name stays in the name. A negative discount such as `K Card XTRA Rabatt` counts toward the total even without one. A photo without the header requires a taxed multiplication and starts at the first priced item or the name above its count. `parse_aldi` in `receipts/aldi.py` reads the text of an Aldi photo. Its items are the lines after the first `ALDI` line, and each item line starts with a 6-digit article number, or a 4- or 5-digit one with a price after the name, as Aldi Süd printed until 2019 (a postal code such as `12345 Musterstadt` in the head has no price). They end at the first `Summe` total, in any case, letter-spaced with any spacing, or at what follows the items when the photo stops above the total: the `K-U-N-D-E-N-B-E-L-E-G` banner (`K-U-N…` or `K--…`, as OCR reads it) and the `Bezahlung` line. Without any of them they run to the end of the text, so only the header is required. The name runs to the first gap between columns. Aldi and HOFER keep the amount on a numbered row or directly below it. A garbled price such as `09A` leaves the item in the review. Numbered deposits count as articles and affect the total. The unnumbered deposit voucher affects only the total. A line whose name OCR lost is still an item, named by its article number, so the row shows up and the user picks the food. A number printed twice is one row with two units. A negative amount cancels the last purchase with the same article number. Under the total Aldi prints the count, `35 Artikel`, and `missing` is `ItemsMissing` with that count less the item lines read, so a line that OCR missed shows up as a notice on the phone. Without a count the signed amounts can still reveal a shortfall. Aldi Nord printed no article number until 2020: `MANDARINEN  1,45  C` with tax letters C and D, a count line such as `12 x  1,09` above its item, and a weighed item as `BANANEN LOSE  C` over `kg  EURO/kg  EURO` and the weight. When no line has a number, `_nord_items()` reads the first column of each line from the first line with a C or D or a count, keyed by name. A count line gives the units of the item under it, or, when OCR garbled the count (`ee x  0,59`), the item's amount over the price of one; a weighed item is 1, the weight lines are no item, and a `MINUS` line takes back the item above it with the same name. A carrier bag stays a row, as on every store's receipt, and matching suggests no food for its non-food name. A photo cut above the `ALDI` header reads in this layout only on signs no other store prints together: at least three priced item lines with tax letter C or D, more than with A or B, which every other store prints, and the weight heading `kg  EURO/kg  EURO` (other stores print a weight on one line, `0,512 kg x 3,99 EUR/kg`), the letter-spaced total, or the banner. `parse_edeka` in `receipts/edeka.py` reads the screenshots of a receipt in the EDEKA app. Its items are the lines after `Einkauf vom …` up to the first `Summe`; the app draws junk under it, such as a repeated item and a translucent bar. Each item line ends in an amount and `€`, and a line without one, such as the store's address, is skipped. A deposit (`Pfand`), a discount (`App Preis / Rabatt`) or empties are no item. EDEKA sells weighed goods as a placeholder such as `FRISCHFLEISCH ERM.`, then takes it back with a negative line of the same name and prints the real item, so a negative line named like an earlier item cancels one unit of it. Screenshot amounts read reliably, so every amount between the header and the total adds up to the printed `Summe`, and `missing` is `AmountMissing` with what the total has over them: on one sample the scroll hid an item whose name no screenshot shows, and the 1,29 € gap is its price. `parse_edeka_print` reads EDEKA's printed receipt, as the text of its eBon PDF or a photo of the paper; the photo route's `parse_edeka_photo` tries the app's rules first. The store's name is no sign (one branch is called "E Center Patschull"), but the receipt counts its lines under the items, `----------Posten: 9`, which no other store does. Its items run between the `EUR` header and that line, with the total under it, `Summe 37,62` in the PDF and `SUMME  €  87,89` on paper. Several of one item print the price of one and the count before the amount, `MBK BROETCHEN 0,55 € x 4  2,20 A`, and the row has that many units. OCR may lose a count or join two counts together. The same photo count check applies across stores. App screenshots keep the whole line as the name. An item line is the name, the amount, which a long name runs into (`BED/PREPAC24,16`), and a tax code such as `B`, `AW` or `*B`, or none. Deposits drop, a negative line cancels the earlier line of the same name as on screenshots, and the signed amounts are checked against `Summe`. An EDEKA PDF can combine several counter purchases under one department, such as `Beleg Wurst/Schinken BED / PREPACK`. Speis suggests fresh meat or deli meat for the two recognized departments. Other departments remain `Unknown`. The household can change the food on each purchase. The row keeps `text` null so Speis never saves or reuses a product link for a department. REWE, Nahkauf and Kaufland check the amounts against the printed sum. K Card discounts can lack a tax letter and `Zwischensumme` can occur between pages. Both PDF and photo parsers skip that subtotal. All parsers share `bought()` in `receipts/lines.py`, which drops deposits (`PFAND`, `PFANDARTIKEL`), empties (`LEERG`, `LEERGUT`), coupons, discounts, and every negative amount. `receipt_text()` strips the text, collapses inner whitespace, upper-cases it, and cuts it to the 80 characters that `link_receipt_text` accepts (`RECEIPT_TEXT_LENGTH`). It is the one alias key: the parser, the route, and `link_receipt_text` all use it.

1. The backend looks up `receipt_aliases` for the household. A hit returns `Known`, or `NotFood` when its `food_id` is null.
2. The backend skips search for recognized non-food items. For other items it uses the brand and printed product name to rank matches. When a brand is recognized but the product is ambiguous, the search excludes built-in foods commonly used as flavours. For example, “Smirnoff Apfel” can match a household drink without suggesting raw apples.
3. It searches `food_terms` once per exact candidate name within the receipt, through the same `search_foods()` as `GET /foods/search`, and returns the best three as `Suggested`. Trigram similarity already matches REWE's spelled-out umlauts: "HAEHNCHENBRUST" finds "Hähnchenbrust". Rewriting AE, OE, and UE to A, O, and U before the search matched the same 12 of the 18 lines on a sample receipt and made "GRUENKOHL" match "Tee", so the backend sends the text as printed.
4. A shortcut line can carry an optional translation. Only an empty catalog search without a category suggestion allows that second attempt. An explicit non-food decision ends matching immediately. The matcher caches every result, including misses, for the current household, store and receipt. The limit of 200 distinct alias keys allows up to 400 distinct candidate searches. A line with no match returns `Unknown`.

### What a model says a line is

With `IDENTIFY_MODELS` set, `match_receipt()` asks a language model about every food line the household has not linked, the first time any household scans it. For a line our matching is unsure of, the model names the food. For every line it writes out the variety, such as "Dunkel kernlos" for `TRAUB.DUN.KERNL.`. `receipts/matching.py` decides what each line is. `receipts/identify.py` holds the prompt, the JSON schema and the parser. `receipts/identifying.py` asks, stores and logs.

A line is sure when the household linked it, a rule names its food or says it is not food, it is a counter row without a key, or the first search hit is the household's own custom food. A bare category, a search hit on a catalog food and a line without a match are unsure. A sure line that is not food, a linked line and a counter row are not asked about. An optional translation counts only where matching uses it, when the printed name finds nothing.

1. One query looks up the lines in `identified_lines`, by till and normalized name. The same name at another store's till can be another product, so it is a separate row. Shops the parser cannot name share the till `other`: a model is not told the shop either, so asking again would not improve the answer.
2. The first model gets all lines without a stored answer in one call. The next model gets what is still unanswered, or everything when the first failed. An unusable answer, such as an unknown food key, counts as unanswered. Names over 200 characters are not asked about.
3. Each model's answers are saved before the next model is asked, and read back at the end. Two uploads that race on a new line can both ask, and both then show the answer saved first, also when one of them got no answer itself. An answer whose food has left the catalog does not count: the line is asked about again and the new answer replaces it.

A sure line keeps our food, and takes the variety only when the model named the same food. For an unsure line, a catalog food becomes `Suggested` with our own hits behind it. A food the catalog lacks becomes `Unknown` with a suggested category and name, or `Suggested` once the catalog has a food of that name. A line the catalog does not cover becomes `Unknown`. A line without an answer keeps our own match. When every model answered but none could place the line, it is not asked about again for a day. After a failure it is asked about the next time the receipt is opened, but a model that failed is left alone for a minute, so an outage does not slow every receipt. Both are remembered in the process only. A variety must be written out, fit 40 characters and add no word that the line does not hint at (`receipts/variety.py`). The catalog's varieties need the same evidence, apart from a few synonyms such as `HALBBITTER` for "Zartbitter": a plain `JOGHURT` is no "Kirsche". A figure such as 1,5 % must be printed, apart from the pack size. For diet, allergies and nutrients the model's wording never counts (`receipts/claims.py`): each such word, such as `Laktosefrei`, `Vegan` or `Ungesalzen`, has to stand on the line itself, whole, or as one of a few till codes such as `LF`. A percentage has to be one of the catalog's varieties of the food, such as `1,5 %` for milk. How fat a milk is counts as such a word too: `H-MILCH 1,5%` is no "Vollmilch". What follows `ohne`, `zero`, `unter` or a percentage on the line is no evidence for anything, and neither is a word such as `HEFEFREI`. The last part of a longer word is not enough for the whole word: `EIFREI SALAT` is no "Eiersalat". Nor does a longer printed word stand for its end: `BUCHWEIZENMEHL` is no "Weizen". A variety also has to keep the words that make a food another one, such as `VEGAN`, `ALTERNATIVE`, `GESCHMACK` or `ART`: `FLEISCHALTERNATIVE` is no "Mit Fleisch". The food's own name may keep them. The food itself is checked too: a line that names a substitute, such as `AUFSCHNITT TYP LYONER` or `NO MILK 3,5%`, rules out every meat, fish and dairy food, whoever suggests it (`foods/substitutes.py`). This is strict on purpose, since every household sees the answer: checks that tried to understand such phrases kept letting wrong ones through. On 72 real answers it keeps 84.7 % of the varieties, where the looser check behind the tables below kept 93.1 %. Otherwise it is dropped and the phone fills in the printed name as before. `Suggested.variant` carries it, empty when the line says no more than the food. A household's link without a variety comes back with an empty one, so the phone does not fill in the printed name: it had filled one in before the member linked the line, and the member left it empty.

Links and rules are checked first on every read, so a later matcher fix wins over a stored answer. A stored food that a rule excludes for the line, such as chicken for a plant-based brand, is ignored in favour of our own match.

Each model gets at most 8 seconds and all asking for one receipt at most 12. An upload also stops asking 98 seconds after it began, since Cloudflare ends a request after 100. The transaction is committed before a model is asked, so the waiting receipt is safe and no lock or connection is held during the call. A receipt from mail or the shortcut is asked about when someone first opens it. A failure is logged by model and exception type. Each receipt logs its counts of lines, sure, remembered, asked and answered, with the models, tokens and seconds, and never a name.

#### Which model

Measured in December 2026 on 27 public receipts (274 lines) that no prompt search saw, with a tenth of the foods hidden so that new foods occur. Every line is asked about, three times per model through the local CLIs. "Varieties kept" is the share of the written varieties of right foods that pass the check.

| Model, effort | Food right (range) | Category right | Varieties kept | Cost per 1,000 receipts |
| --- | --- | --- | --- | --- |
| Gemini Helium, low | 90.9 % (90.5 to 91.6) | 97.1 % | 91 % | $9.39 |
| Claude Sonnet 5.6, medium | 86.0 % (84.7 to 86.9) | 94.4 % | 91 % | about $19.30 |
| Claude Sonnet 5.6, low | 85.4 % (85.0 to 85.8) | 94.0 % | 92 % | about $19.10 |
| Claude Haiku 5.5, medium | 84.7 % (83.9 to 85.8) | 92.7 % | 88 % | $1.45 |

Helium is asked first because it is right most often. Haiku comes second because it is the cheapest and from another provider. Sonnet costs twice as much as Helium and is right less often, and its lead over Haiku is within the range of the repeats.

The costs of Helium and Haiku are what one run of the same receipts used on the real APIs:

| Model | Input tokens per receipt | Output tokens | Median time | Slowest | Food right |
| --- | --- | --- | --- | --- | --- |
| Gemini Helium, low | 5,508 | 150 | 1.9 s | 11.3 s | 90.1 % |
| Claude Haiku 5.5, medium | 8,904 | 1,127 | 3.2 s | 15.3 s | 83.9 % |

An answer slower than the 8-second limit counts as none. Sonnet's cost is an estimate from the counted input tokens and the output tokens its CLI reported. Prices are list prices per million input and output tokens: $1.50 and $7.50 for Helium, $2 and $10 for Sonnet, $0.10 and $0.50 for Haiku. The catalog makes up most of the prompt, so the cost grows with it and hardly depends on the number of lines. All costs are for receipts with at least one line that is not stored yet. A receipt whose lines are all known costs nothing.

A broader check in December 2026 (after the label audit and category consolidation from 40 to 32 categories) compared 16 model and effort configurations (including Gemini 4 Neon, OpenAI GPT-6.3 Astra / GPT-6.2 Sol / GPT-6.1 Terra via the local `codex` CLI, and Claude Fable 5.2 / Opus 5.6) in one run each on 6 longer public receipts (`aldi-sued`, `billa-ybbs`, `dm-ebon`, `edeka-a`, `kaufland-1`, `lidl-app`; 144 lines, 18 new, 20 none):

| Model, effort | Food right | Category right | Varieties kept | Est. cost per 1,000 receipts |
| --- | --- | --- | --- | --- |
| Gemini 4 Neon, medium | 93.1 % | 97.9 % | 95.0 % | about $65.40 |
| Gemini Helium, low | 91.7 % | 97.2 % | 96.0 % | about $16.30 |
| Claude Opus 5.6, medium | 91.7 % | 95.1 % | 93.5 % | about $43.90 |
| Gemini 4 Neon, low | 91.0 % | 97.2 % | 95.4 % | about $38.10 |
| Claude Fable 5.2, medium | 91.0 % | 97.2 % | 95.9 % | about $100.90 |
| GPT-6.3 Astra, medium | 91.0 % | 96.5 % | 94.3 % | about $57.80 |
| GPT-6.3 Astra, low | 91.0 % | 96.5 % | 93.4 % | about $57.70 |
| GPT-6.2 Sol, medium | 90.3 % | 95.8 % | 88.8 % | about $16.10 |
| Claude Sonnet 5.6, low | 90.3 % | 95.8 % | 92.4 % | about $21.80 |
| GPT-6.2 Sol, low | 89.6 % | 94.4 % | 91.2 % | about $14.40 |
| Claude Opus 5.6, low | 89.6 % | 93.8 % | 93.3 % | about $43.70 |
| Claude Fable 5.2, low | 88.2 % | 94.4 % | 94.2 % | about $87.40 |
| Claude Sonnet 5.6, medium | 88.2 % | 95.8 % | 94.3 % | about $23.40 |
| GPT-6.1 Terra, medium | 87.5 % | 95.1 % | 93.5 % | about $7.20 |
| GPT-6.1 Terra, low | 86.8 % | 94.4 % | 94.6 % | about $7.20 |
| Claude Haiku 5.5, medium | 86.1 % | 93.1 % | 86.7 % | about $2.50 |

Neon medium (93.1 %, category 97.9 %) reached the highest food accuracy at four times Helium's cost. Because this is one run over 144 lines (0.7 percentage points per line), gaps of one to two lines are within single-run variance. Gemini Helium low tied Opus medium for second on food (91.7 %), led all models on varieties (96.0 %), and beat Fable medium, Astra and Sol on food at about $16.30 per 1,000 receipts, so it stays the primary model. GPT-6.1 Terra (86.8 to 87.5 % food at about $7.20) sits between Haiku and Sonnet, while Haiku (86.1 % at about $2.50) stays the cheapest fallback. Costs in this table are higher than the 27-receipt API run because these 6 receipts average 24 lines instead of 10 and CLI output token counts include CLI-side reasoning overhead. List prices per million input and output tokens used for the estimates are $3 and $15 for Neon, $8 and $40 for Astra and Fable, $2 and $10 for Sol, $1 and $5 for Terra, and $4 and $20 for Opus (OpenAI models estimated at 2.60 characters per token).

#### Our own matching first

Measured on 391 lines from 38 receipts that the matcher had not learned when they were scanned, on the real APIs, with the smaller catalog of that time and no varieties:

| Matching | Lines right | Receipts without a correction | Cost per 1,000 receipts |
| --- | --- | --- | --- |
| Our own matching | 73.7 % | 17 of 38 | none |
| Helium for the unsure lines | 89.0 % | 22 of 38 | $6.10 |
| Helium for every line | 88.0 % | 23 of 38 | $7.82 |
| Haiku, medium, for the unsure lines | 81.6 % | 19 of 38 | $0.81 |
| Haiku, medium, for every line | 77.5 % | 14 of 38 | $1.04 |

Our own matching was sure of 63 % of the lines and right on 92 % of those. It was right on 42 % of the unsure lines. So a model decides only the unsure ones. Every line is asked about because a clean variety is useful on all of them.

#### The prompt

`scripts/optimize_identify.py` searches for better instructions with DSPy. On the 27 receipts, its best text was right on 91.6 % instead of 90.8 % with Helium and on 85.4 % instead of 84.1 % with Haiku. The repeats of one text differ by 1.8 and 4.4 points, so the first text stayed. Asking for varieties did not change how often the food was right either: 91.0 % with Helium and 84.9 % with Haiku.

The catalog lists usual varieties for some foods, such as `Still, Medium, Sprudel` for water. The prompt asks for exactly that spelling without the brand, but with words that set the product apart. One run on the 71 public lines whose food has usual varieties, before and after that sentence:

| Model | Exactly a usual variety | Food right |
| --- | --- | --- |
| Gemini Helium, low | 26, then 30 | 66, then 67 |
| Claude Haiku 5.5, medium | 22, then 33 | 60, then 60 |

`GEROLST.MEDIUM` became "Medium" instead of "Gerolsteiner Medium", and `REWE Bio Weizenmehl Type 550` became "Bio 550" instead of "550". No line lost a "Bio", "Laktosefrei" or "vegan". A stricter sentence, to answer only the usual variety, reached 40 lines with Helium but turned `LAKFR H-MILCH 1.5%` into "1,5 %".

To compare models again, run this from `backend`, with the receipts to test after `--test` (all local evaluation scripts other than `scripts/gemini_cost.py` use local subscription CLIs rather than API keys):

```sh
uv run python -m scripts.optimize_identify --test dm-ebon lidl-app --save out \
  --bench agy/gemini-helium-low claude/haiku:medium codex/gpt-6.1-terra:low codex/gpt-6.2-sol:medium
```

### Varieties from text

The phone pre-fills a scan's variety with the remembered `variant`, for a receipt line else with the one [a model wrote out](#what-a-model-says-a-line-is), or else with the product's printed description: the Open Food Facts product name for a barcode, and the printed `name` for a receipt line. The resolve endpoint returns the product name without its brand: `without_brand()` in `barcodes/off.py` removes each of Open Food Facts' comma-separated `brands` where it stands as whole words, then a trailing quantity such as "40 g" or "1,5 l". "Fuchs Ras el Hanout 40 g" becomes "Ras el Hanout". A name that is only its brand, such as "Nutella", stays whole, since nothing else would tell it apart. Category matching still reads the full name, so `off_name_words` can name a brand. So a tin of "Mutti Polpa" and one of "TOMATENMARK 3-FACH" stay two rows, not two units of one. `variantFrom()` in `data/apply.ts` collapses the whitespace and cuts a description longer than the 40 characters a variety holds at the last whole word. A receipt line without a key names a category, not a product, and pre-fills nothing. Picking another food for a scan or line starts again from the description, since a variety the user typed belonged to the old food. The description is only a pre-filled value: the user can change or clear it, and adding the line links the code or text with what the user kept.

A catalog food with `needs_variant: true` in `foods.yaml` (spices and tea) is one whose variety tells its lots apart. `sync-foods` copies the flag to `foods.needs_variant`, and `GET /foods` returns it. Every screen names a lot through `useLotName()` in `ui/parts.tsx`, which calls `lotName()` in `ui/model.ts`: "Proteinpudding · Schoko", but "Zimt" for a `needs_variant` food with a variety. `useLotKind()` then gives the food's name, "Gewürze", which the inventory row, the Eat soon card, the unpack row and the receipt row show first on their second line. The `spices` food sits in the `spices` category, after `pantry`. Inventory filters by place and by category in the page's own state, and the category page of **Do I have …?** groups lots by food and variety. `variantMissing()` in `add/unpack.ts` is true for such a food with no variety. The Sorte field in the scan sheet and the receipt form then shows **Sorte fehlt**, and so do the receipt row and the row in "Scanned this unpack". Tapping that row opens the variety sheet instead of the date. Its `set_entry_variant` event sends `set_variant` for the row's lot, which undo takes back with the add, and `link_barcode` with the new variety when the row came from a scan. Shopping, the restock rule and `ShoppingKey` stay per food.

With receipt collection off, the route keeps no file and no text of the receipt, apart from the lines of a waiting receipt and, with `IDENTIFY_MODELS`, the [printed names a model answered](#what-a-model-says-a-line-is). With collection on, it runs configured models on the PDF and stores `receipt.pdf` and `record.json` in R2. The upload is a multipart form with one `file` field; a form without it answers `400`. A body over 2 MB answers `413` before the route reads it, and so does a PDF that a worker reads for longer than `READ_SECONDS`, and a receipt with more than 200 distinct non-null alias keys (`MAX_SEARCH_KEYS`), with `receipt_too_large`; the phone shows them as too large. When no worker process begins the read, the answer is `503` with `receipt_reader_unavailable`, and the phone asks to try again. A file that is not a PDF, or one that `pypdf` fails on in any way, answers `422` with `not_a_pdf`, a PDF without a text layer, such as a scan or a photo saved as PDF, with `scanned_receipt`, and a PDF that no store's parser reads with `unsupported_receipt`. Only the first 10 pages of a PDF are read (`MAX_PAGES`): an eBon has one to three, and Wolt puts its terms of use after the receipt. Wolt prints the receipt in English or German, as the app is set. Its parser reads only an order whose `Venue` (`Geschäft`) starts with `Wolt Market`, so a restaurant's receipt is `unsupported_receipt`, and by email it is dropped. Nahkauf's tills print REWE's eBon under a letter-spaced `N A H K A U F`, so `parse_nahkauf` reads it with REWE's rules and only the store name differs. The add screen, onboarding tour and home page share the store lists in `add/ReceiptStores.tsx`. Each store key names a local SVG under `public/stores/`. The PDF and photo lists name the stores with dedicated parsers in `PARSERS` and `PHOTO_PARSERS` respectively. The app uses those lists in import errors too. Only stores with forwarding guides appear under email. BILLA Austria appears after the German supermarkets and before Wolt Market for photos and PDFs. It uses the [pre-2019 BILLA logo](https://commons.wikimedia.org/wiki/File:Billa-Logo.svg), yellow lettering on a red rectangle, set level, which is calmer than the current yellow wordmark. The alias is created by the `link_receipt_text` command (`text`, `food_id`) when the user adds a line with a food other than the linked one, and by `link_receipt_text` with a null `food_id` when the user marks a line as not food. Like `link_barcode`, it replaces an earlier link and cannot be undone.

### Receipt photos

`photo_text()` in `receipts/photo.py` turns a photo into receipt text, in a worker process like a PDF. Pillow opens the image, and an upload that Pillow cannot open answers `422` with `not_an_image`. An image over 50 megapixels (`MAX_PIXELS`) answers `413` before it is decoded. Pillow applies the EXIF orientation and shrinks the long edge to 2000 px (`LONG_EDGE`). RapidOCR then finds boxes of text, without any cleanup of the image, and with its per-box classifier off: on screenshots it turned two `0,99€` boxes upside down, which then read `366'0`, and an upright image never needs it. A photo can be taken sideways or upside down, and `upright()` finds the upright image without knowing the store. When most boxes of three characters or more are taller than wide (`sideways()`), the text runs down the photo: the image turns a quarter counter-clockwise and OCR reads it again. Short boxes do not count, since OCR cuts text that runs down the photo into a box per letter or two. Upside down, every box reads as junk, and OCR says so: the median recognition score is 0.98 or more on every upright sample and 0.79 or less upside down. Below 0.9 (`SURE`) the image turns half a turn, OCR reads it again, and the read with the higher score wins. An upright photo is read once, a sideways or upside-down one twice, and one whose top pointed left three times. Several images are screenshots scrolled down one receipt, each overlapping the next by about a line. A line cut where one screenshot meets the next reads as junk (`GUTER HAEHN BRUST 1.06€`, a lone `2,99€`), so `page_lines()` drops every line with a box within 4 px (`EDGE`) of such a seam, and the next screenshot shows it whole. The outer edges are kept, so a single photo loses nothing. `stitch()` then joins the screenshots, each without the lines that the receipt so far ends with; the longest exact overlap of whole lines wins, so an item bought twice keeps its second line when only the first is on both screenshots. Three sample EDEKA receipts of 3 to 5 screenshots read every row and unit, at about 1.5 s per screenshot. The engine loads its models once per worker process, and only the worker imports it, so the web process stays small. `rows()` is a pure function that rebuilds the lines from the boxes. Each box carries its middle, its height and the slope of its top edge. A photo taken at an angle tilts every line, so a box's level is its middle less the photo's median slope times its x, and lines go top to bottom by level. A box joins a line when its level is less than half the shorter box's height from the line's first box. On a level photo a price sits 0 to 4 px off its name, and the next line is about 23 px away. On a photo turned 23 degrees, plain heights put the price of one line below the name of the next, and the levels keep them apart. Each line reads left to right with two spaces between boxes, like the columns of a PDF. Five Aldi photos (a level one, one cut off at the banner, a dark one, one taken at a camera angle and one turned 23 degrees) give every article number and unit as printed.

OCR holds about 600 MB, so `OCR_LIMITER`, an `anyio.CapacityLimiter(1)`, lets one photo be read at a time. The route rejects bodies over 16 MB (`MAX_PHOTO_BYTES`) or more than 8 images (`MAX_IMAGES`) with `413 receipt_too_large`. Local OCR gets 90 seconds (`OCR_SECONDS`), including the wait for a worker. A timeout gives the same 413 when collection is off. With collection on, another reader can still answer. On a sample Aldi receipt with 35 lines, OCR read every article number and name in 2.3 to 3.0 s on one CPU core, at a peak RSS of 577 to 592 MB. Turned upside down it took 4.6 s, and with its top to the left 7.0 s, with the same 33 rows. It misread one price (`0,99 A` as `09A`). The route keeps no read. It keeps the photo when an item may be missing or a price needs checking (see [the photo of an incomplete receipt](#the-photo-of-an-incomplete-receipt)), or when [receipt collection](#receipt-collection) is on.

The rapidocr wheel ships its models. The Docker build reads a blank image once after `uv sync`, so any model that a later rapidocr version fetches on first use is fetched at build time and never by the running server.

`printed()` in `receipts/letters.py` puts right what OCR reads on small print and no till prints: `Mü11s.` becomes `Mülls.`, `250m1` becomes `250ml`, and the multiplication sign in `10×200` becomes the letter `x`. It looks at each box of the upright image on its own and costs no second OCR pass. OCR can also drop the spaces around a number, so a `1` between letters counts as an `l` only where a word goes on with one: after a vowel and before a small consonant (`Mü11s.`), after the first `l` of two (`RedBul1Winter`), and in `Bruzz1kracher`. It always stays before a unit, whatever follows (`Milch1l`, `Orangen1kgimNetz`), and in a word that starts with a digit (`2in1Shampoo`). Over the 162,748 names and sizes of the barcode table, no digit is lost, with their spaces or without. One case stays open: a number after a name in `l`, such as `Aptamil1HA`, looks like `RedBul1Winter`. Capitals such as `MÜ11S.` stay too, because a capital `L` has a foot and does not look like a `1`.

Other letters need a second opinion: `Hähn.` reads as `Hahn.` and `SALAME MO` as `SALAME HO`, and both could be printed. So `proofread()` has a second recognition model read the names of a photo once more. It is PaddleOCR's PP-OCRv5 for Latin letters, 8 MB, and it lies in the repository under `receipts/models/`, so neither the build nor the server downloads it. Only a line with a column that ends with a name a parser has taken as an item's is read again, such as `PIZZA SALAME HO` with its price to the right. So the line that names the store, and the total, stay as the first model read them, unless an item's name happens to end a column of theirs too, as `KAUF` would end `NAHKAUF`. Before this limit, the rules below turned a blurred `NAHKAUF` into `NAMKAUF`, and the receipt counted as REWE's. The score limit described below now guards that header too, because the second model reads it with less than 0.9. Several images sent together are not read again. A single image is skipped when `drawn()` finds that more than half of it is exactly one grey. That holds for all our screenshots and pages of a PDF, whose letters are sharp: a second look changed none of them. It does not hold for a photo without large painted or pure white areas: on ours no grey fills a tenth. Noise can bring a screenshot to half or less too. This rule does not skip such an image, so it can be read again.

`settled()` lines the two readings up letter by letter and does not measure the ink. A box that the second model reads with a score below 0.9 (`SURE`) stays as it was: the row below can reach into a box, and the top of a letter there looks like a period. Where the two differ on one of these pairs, it takes the same letter whichever model read it:

- `ä`, `ü` and `Ä` over `a`, `u` and `A`, because small print loses the dots (`Hähn.`, `Mülls.`, `Äpfel`). An `Á` that only one model reads is an `Ä` whose dots ran together.
- `m` over `n` and `M` over `H`, because the last or the inner strokes run together (`Schlemmerf.`, `SALAME MO`).

A rule is there only when a saved photo or a corpus receipt shows it. On those the models never differ in the dots of `ö`, `Ö` or `Ü`, so these are not in the list. The price is a smudge: a speck over `APFEL` can make it `ÄPFEL`.

A `1` or `0` becomes the letter that the second model reads only within a word (`Räucher1.`, `BI0-Kefir`). It stays a digit in a word that starts with one (`2in1`), before another digit, a decimal or a unit (`B12`, `Milch1l`), and as the end of a name after a single letter or `No` (`K1`, `No1`). A longer name that really ends in `1` can get an `l`. Between two digits a comma wins over a period (`3,8%`), and after a word a period wins over a comma (`Ital. Salami`), whichever model read it. A last period after a word counts when only the second model sees it (`BORDEL.`). On the saved photos such a period scored 0.94 or more, and the one false one, from the row below, 0.79.

In December 2026 seven other local engines read the 22 photographed receipts of the corpus (32 images), and none of them replaces RapidOCR. Each ran alone in its own process, pinned to 2 cores with 2 threads like the production server, which has 2 vCPUs and 8 GB of RAM shared with the app. The box engines replaced RapidOCR inside `photo_text()`, and the page engines handed their text straight to the parsers. Each was scored against `expected.json` as `test_corpus.py` scores it. RapidOCR read 22 of 22 receipts exactly, at 2.5 s and 4.6 CPU seconds per image and a peak of 0.5 GB.

| Engine | Exact receipts | Rows matched | Seconds per image | Peak RAM |
| --- | --- | --- | --- | --- |
| RapidOCR, PP-OCRv6 small on ONNX (production) | 22/22 | 100 % | 2.5 | 0.5 GB |
| PaddleOCR 3.8, PP-OCRv6 medium | 11/22 | 89 % | 5.2 | 2.7 GB |
| Surya 0.17.1 | 3/22 | 64 % | 59 | 5.1 GB |
| docTR, fast_base and multilingual PARSeq | 3/22 | 36 % | 4.4 | 1.2 GB |
| EasyOCR 1.7, German and English | 0/22 | 26 % | 9.9 | 2.3 GB |
| GOT-OCR 2.0, 4 receipts | 0/4 | 26 % | 62 | 5.2 GB |
| Donut fine-tuned on CORD v2 | 0/22 | 2 % | 7.8 | 2.5 GB |
| Qwen2.5-VL-3B, 2 receipts | 0/2 | 0 % | 121 | 21.9 GB |

PaddleOCR is the same model family at a larger size. It costs twice the CPU time and 5 times the memory, and gains nothing. Part of its gap comes from the corpus. Some expected names were RapidOCR's own readings, such as `MUL1`, where PaddleOCR reads `MULL`. The rest are its own errors, such as a name read into its price (`BIO APFE1MUS 360G.0180,85`) and names cut short. Surya, GOT-OCR 2.0 and Qwen2.5-VL take one to two minutes per image, and Qwen needs 22 GB in float32. Qwen reads a receipt nearly letter for letter, but it separates columns with one space and the parsers expect two. Donut was fine-tuned on Indonesian receipts and has no field for the store name, so the parsers reject almost every receipt it reads. EasyOCR and docTR cut text that runs down a photo into boxes of one or two letters, which `sideways()` ignores, so neither turns `rewe-sideways` upright. Cloud services (Gemini, Textract, Document AI, Azure Document Intelligence) were not tested, because only engines that run on the server were in question.

Measure an engine before adopting it. `backend/scripts/ocr_compare/` runs one engine against the corpus with one command and records the receipts read, the rows matched, the CPU time and the peak memory. Each engine there has a setup script for its own virtual environment. A new engine needs only an adapter like those, of 60 to 130 lines. Try another engine only when it runs locally, on 2 vCPUs, in well under 2 GB. Otherwise these numbers already answer the question.

**Foto oder Screenshots vom Bon** opens the receipt scanner (`add/ReceiptScanner.tsx`), which pauses the barcode camera and, through the same `useCameraStream()` hook (`add/useCamera.ts`), streams the rear camera at the highest resolution it offers (ideal 3840 x 2160), since a receipt line in a 1280 x 720 frame is a few pixels tall. Up to eight times a second it draws the frame at 360 px on its long edge and hands the pixels to a worker (`add/look.worker.ts`), which runs `findReceipt()`, so the page stays free while it looks: under Chromium's 4x CPU slowdown with a 4K camera, the page is blocked for at most about 35 ms a look instead of 120 ms. The next look starts when the last one has answered, and the outline is eased between looks so it glides. The shutter takes the camera's own photo through `ImageCapture.takePhoto()` where the browser has it (Chrome on Android), which is sharper than the video, or else the video frame, and looks for the receipt again on that still. The check screen shows the still with the four corners to drag, or to move with the arrow keys; corners whose edges cross turn amber and disable **Bon lesen**. Without a receipt found, the corners start 8 % inside the photo's edges, or on the edges of a photo from the gallery, which may be a screenshot. The still is kept at most 3000 px on its long edge. **Bon lesen** reads its pixels and `flatten()` (`scanner/flatten.ts`) draws the quad as a flat sheet: a homography from the output rectangle onto the quad (`scanner/quad.ts`), sampled between the four nearest pixels, at most 2000 px on the long edge, each side as long as the longer of the quad's two opposite edges. The flat receipt goes up as one JPEG, or, should the phone fail to flatten it, the photo on the check screen as it is. **Aus der Galerie** in the scanner opens the picker (`multiple`, no `capture`, which on Android forced the camera). One picked image opens upright on the check screen like a still (`openPhoto()`), and **Anderes Foto** goes back to the camera. Several are screenshots, which need no flattening, and go up in order as they are. The phone draws each image upright at most 2000 px on its long edge and sends it as a JPEG (`add/photo.ts`). A 12 MP photo then uploads as a few hundred KB and carries no location. A file the browser cannot draw goes as it is, and the server names the problem.

`findReceipt()` in `scanner/findReceipt.ts` is a pure function of RGBA pixels, about 13 ms on a laptop for a 360 px frame, with no OpenCV: OpenCV.js would add about 8 MB to the app. It looks at the image as a grid of about 96 cells across the long edge. A pixel is ink when it is at least 24 levels and a fifth darker than the image with dark marks up to about a cell wide closed over (a grey closing), so thin strokes of print count and the dark table along a sheet's bright edge does not. A cell is print when 5 % to 60 % of it is ink, and the receipt's print is the largest patch of print cells a cell apart; fewer than 12 such cells, or 0.4 % of the image, is no receipt. Each cell's colour is the mean of its pixels that are not ink. A stone table's pores and veins and a wooden table's grain are dark marks on light ground too, so they count as print: on a crumpled receipt on pale travertine about one cell of the stone in six, which join the receipt's print into one patch over the whole frame. No rule on the marks themselves tells them from text at this size (ink per cell, how deep the marks are against the roughness of their ground, their density over 3 x 3 or 5 x 5 cells, cells in a line, the size of each stroke: each leaves 137 to 466 of the stone's 667 print cells). What tells them apart is what they lie on. The print cells lie on two grounds when at least 12 of them, or 0.4 % of the image, differ by 40 or more from the colour that half the ink lies on (`byGround()`). One ground is the paper and the other the table, so the rest runs once for each, without the print cells nearer the other ground, starting with the ground that holds most of the ink, and the first that gives a sheet is the receipt. Counting cannot say which is the paper, since a large granite table holds more ink than a small receipt. A flood from the table's marks usually covers the frame and ends at no edge, so it is no sheet. A part of the table that is itself shaped like a sheet with a clear edge and holds most of the ink, such as a marked placemat, would be tried first and taken for the receipt; no test covers that. The paper is found without assuming it is white, since eco paper is grey with a blue cast and can be darker than the table: from the print, it floods to neighbouring cells whose colour differs by less than 18 levels, or by 6 across a cell with a sharp step, and by less than 80 from the paper's median colour, filling holes left by dense print. The flood runs at four strictnesses (0.5 to 1.4 times those steps), because a strict one stops at a soft shadow and a loose one runs into a table of nearly the paper's colour. A flood is a sheet when it covers 4 % to 97 % of the image, fills 86 % of its convex hull, the four-sided outline around the hull (`enclosingQuad()`, which drops the side that adds the least area until four remain) is at most an eighth larger than the hull, and the outline holds 85 % of the print in and about the patch of print. A sheet also ends at an edge: the median colour change across its outline is at least 40. A flood that ran over a pale table changes it by 0 to 18, the receipts in the corpus by 92 to 265, and grey eco paper on a wooden table in the unit tests by 66. Of the sheets, those whose median colour change across their edges is at least 85 % of the clearest win, and of those the smallest, or one at most 30 % larger. A loose flood that ran into the table ends at no edge, and its colour barely changes across it. The outline around a flood holds every cell of it, so a bulge in the edge of crumpled paper or a cell of its shadow turns a whole side outwards. Each side is therefore laid on the paper's edge (`onEdges()`): at 14 points along it, the edge is where the colour changes most, and by at least 40, within 2 cells of the side, and in each half of the side it goes through the place that three quarters of those points have their edge within, so that a torn corner stays inside. A half with fewer than four such points, as along the frame, leaves the side where it is. Moving each side only in parallel onto the strongest colour step, without turning it, does not do this: the outline around a flood often runs at the wrong angle, and on the drawn sheets the largest corner error then stays at 9.7 px. On twelve drawn sheets this takes the mean corner error from 2.1 px to 1.8 px and the largest from 10.7 px to 2.8 px. Without a sheet, the rectangle around the print with a margin is the receipt. On the five corpus photos that are not painted over, at 360 px, the outline is the receipt on all five, and on the same photos with the receipt recoloured to grey eco paper, lighter and darker, on nine of ten; the miss is a receipt that fills the frame, whose right edge cuts its prices, which the check screen fixes. On the crumpled receipt on pale travertine, the outline is the paper, with its corners 2.9, 7.0, 2.7 and 1.2 px from the real ones; the top right corner is torn to a point that the outline cuts. Its flood fills 89 % of its hull, close to the 86 % a sheet needs, because creases and a shaded corner stop it. On the five corpus photos the corners move by at most 6 px against the outline around the flood, and the painted-over one stays the print. Drawn receipts on tables with pores, veins, dense granite speckle, wood grain and terrazzo chips, white and grey eco paper, filling the frame or a tenth of it, are found in 24 of 24 cases, each corner within 3.4 px. Turned grey, so that only brightness tells paper from table, they are found in 18 of 24; the six misses are all grey eco paper. With each of the numbers above (40, 2 cells, three quarters, and the counts and fractions inside `onEdges()`) a fifth larger or smaller, every corpus photo is found the same way, the coloured cases stay at 24 of 24 and the torn receipt stays the paper, but corners move: by up to 6.5 px on the corpus, the torn receipt's worst corner ends up to 8.6 px off, and with an edge of 48 instead of 40 the grey cases fall to 12 of 24. The sharpest step is in the choice between floods: taking those within 81 % of the clearest edge instead of 85 % moves a corner of one corpus photo by 19 px. A corner shaded further from the paper's colour than the flood follows is cut off or sends the receipt back to its print: with the drawn paper's bottom right corner darkened to 60 % of its brightness, 14 of the 24 coloured cases are found. Letting the flood follow every cell nearer the paper's ground than the table's finds 20, but it also lets a loose flood run into a dark table and a strict one cut a corner off a corpus receipt when the numbers above move by 5 to 15 %. A frame where the first ground gives no sheet costs about 4 ms more. A shiny wooden table is dark, light and glaring at once, so the colour in the middle of all that and the paper is the colour of neither, and hiding one number on a crumpled receipt was enough to lose its sheet. When neither ground gives a sheet, the up to three colours that most print cells lie on, each within 40, are tried as grounds (`byCluster()`). Every corpus photo that had a sheet before keeps its outline. A woven tablecloth is marked in almost every cell, so its weave joins the receipt's print and the cloth itself looks like a sheet with clear edges. `sheetOnCloth()` therefore looks inside the outline for a patch of blank cells shaped like a sheet, growing through a marked cell when at least 4 of the 8 around it are blank, as they are around print on paper. The patch with the most print is the receipt when it covers at most 60 % of the outline and more than 60 % of the cells around it are marked. On a restaurant receipt half in shade, 72 % are. Every other corpus photo keeps its outline. The same photo darkened to 60 % of its brightness still gives the cloth, because the weave is then too faint to count as marks. Paper of the table's colour on a table with marks stays open: the two grounds are then one. Flattened from those outlines, the four Aldi photos read every row and unit as before, OCR reads several names better (`MULL` for `MUL1`, `ITAL. SALAMI` for `ITAL, SALAMI`) and takes 0.6 to 1.1 s instead of 0.8 to 1.6 s, and the curled REWE photo reads every row but one, which varies from run to run.

#### The photo of an incomplete receipt

When an item may be missing or a price needs checking, the review offers the photo and marks the lines it located.

On a photo, `stated_count()` accepts a printed count confirmed by the unit price times the count. Otherwise it uses the exact quotient of line amount and unit price within 1–999. If division fails, a printed count in range stays when the unit price times the count differs from the line amount in one digit, or when it divides the amount into whole cents. For a multi-digit count that could be two numbers run together, the inferred and printed unit prices must then agree within one digit. A lost line amount leaves a plausible printed count in place. Without evidence the row defaults to one. On REWE and Nahkauf photos a price on a row of its own goes to the first unpriced product above it. If a priced product stands between them, the price could belong to either, so the prices directly above it, up to the nearest unpriced product, count as unread too. A loose price with no unpriced product above it does the same to the prices directly below it when prices and products do not pair in order. The prices stay when the rows already add up to the total or a multiplication confirms one of them.

OCR can merge the amount column into one tall box. Before comparing enlarged reads, Speis aligns the amounts as it does for the review. On a receipt with only a price note, a second read must preserve the store, total and row count. A balanced reread without a note wins even when it changes the spelling of a name. For a name read identically in both scans, the wider crop allows the proofreader to see a final period. If prices are still unclear, changing letters, digits or quantities requires recovering both more priced rows and more priced rows with several units. Differences in spacing and punctuation alone can pass.

- **Corners.** OCR reads an image that was turned, shrunk, cut or enlarged. A `Frame` in `receipts/photo.py` says where that image lies on its upload, and `box_word()` uses it to give each `Word` its `boxes`: a `PhotoBox` with the page and the word's four corners, as fractions of the upload's width and height as a browser shows it, so after its EXIF orientation. A line on two overlapping screenshots has a box on both. The second model changes only the text of a word, so a respelled name keeps its boxes, and its item, which is parsed from the respelled text, is found there.
- **Matching.** `locate_items()` in `receipts/locate.py` finds the printed rows of each item. It is pure and compares names loosely, since a model that read the same photo writes a name other than OCR did. Items and rows are both in print order, so it takes the pairs that match best in total without crossing. Rows that repeat an item and its count, weight or price lines join it. A word of the row that is not part of the item, such as a shard of a neighbour's price on creased paper, gets no mark.
- **Storage.** `waiting_receipt_photos` holds one row per page: `receipt_id`, `page`, `boxes` (for each line of the receipt, the corners of its words) and `content`. `receipts/waiting_photos.py` owns it. `pages_to_keep()` returns pages only when the receipt has `missing` or `price_note` and at least one line has a box. A PDF, mail or shortcut keeps no review photo. `to_keep()` stores a JPEG of at most 2000 px without metadata: the upload itself when it already is one, else a copy with the EXIF orientation applied. The table is apart from `waiting_receipts`, so the list, the `take_receipt` event and undo never carry an image.
- **Lifetime.** Throwing a receipt away, deleting the household and expiring a waiting receipt after 14 days delete its pages by cascade. A move keeps the waiting receipt id. On add, the transaction locks the receipt and transfers its pages to the household's take event. The database enforces exactly one owner. Detached pages have no `receipt_id`, so no photo lookup can open them. The event stores the receipt data only. Undo can reattach the pages to a successfully restored receipt for 24 hours from the server's add time. The photo cleanup runs independently of mail cleanup, in its own transaction. It runs at startup and wakes at the next photo expiry or in one hour, whichever comes first. A failed photo cleanup retries after one minute, a failed mail cleanup after an hour. The expiry check in undo also applies when cleanup has yet to run.
- **The same receipt again.** The same bytes answer with the saved pages. Another photo of the same content replaces the pages, their boxes and `upload_digest` together, so boxes never lie on a photo they do not belong to. When nothing on that other photo could be located, the saved pages stay and its answer shows no photo. The answer to an upload reads the pages only while the receipt still has the digest of that upload, because another phone may have replaced them in between. Opening a waiting receipt has no such condition. The boxes are not part of `content_digest`.
- **Reading.** `Receipt.photos` lists the page ids, `ReceiptItem.boxes` the marks. `GET /api/households/{id}/receipts/waiting/{receipt_id}/photos/{photo_id}` answers one page as `image/jpeg` with `Cache-Control: private, no-store`, to members only. A page that was replaced or belongs to someone else answers `404`. The app shows the photo from memory right after the scan, and loads the first page of a reopened receipt with the list, which shows it in small. Further pages load when the photo view opens. The query stays out of the saved cache.
- **Added by hand.** An item that the member adds from the photo has `manual`. It goes into the stock like any row, but it has no printed text, so it links nothing, and the review of a captured photo leaves it out. Moving the receipt sends such items after the lines that were read, and `waiting_receipts.lines` keeps them with `manual`. The review sends the original manual rows in order as `opened_by_hand`. The server compares their text, name, units, unit price, manual flag and all saved edits under the row lock. A difference returns `409 receipt_changed`. Installed versions that send names retain the name comparison, and clients omitting the field must still send every saved line. After an undone move the app restores the member's choices only if the saved manual rows still match.

### Receipt corpus

Every real receipt that Speis reads sits in `backend/tests/receipts/corpus/<store>-<name>/`: a PDF's text as `receipt.txt`, or the photo or screenshots as `1.jpg`, `2.jpg` … in upload order, and `expected.json` with the rows (`text`, `name`, `units`) and `missing`. One parametrized test, `tests/test_corpus.py`, reads each one, the text with `parse_receipt(text, PARSERS)` and the images through the photo route (OCR, stitching, `PHOTO_PARSERS`), and asserts the rows and `missing` exactly. A rule changed for one store therefore fails on every receipt it breaks, including the other stores'. The OCR cases carry the `ocr` pytest marker, so `-m ocr` runs them alone and `-m "not ocr"` skips them. CI runs them, about 2 s per image. Two more tests compare receipts of the same shop: the REWE photo gives the rows of its eBon, by name without spaces, since OCR spaces a name its own way, and the EDEKA screenshots give every row of the PDF that has a key, besides the counter goods that the PDF prints by category.

`backend/scripts/add_receipt.py <store>-<name> <file>…` adds a receipt. A PDF becomes `receipt.txt`, its text cut after the first `Summe` line, and the script refuses one without that line or whose rows the cut changes; the PDF itself never goes into the repository. Images are copied in order as they are, so a photo must be cropped or painted over below the items first: the repository is public, and a receipt prints card numbers and a TSE signature under them. The script then writes `expected.json` from what Speis reads today and prints the rows to check against the receipt. With only a name it reads that folder again and rewrites `expected.json`, after a rule changes on purpose, and the diff shows every row that moved. The folder's README says the same for whoever adds the next receipt.

### Receipt collection

Setting all four `R2_*` values enables collection for training across photos (`POST /receipts/photo`), PDF uploads (`POST /receipts`), and emailed PDFs (`POST /inbound/receipts`). With collection off, only local OCR or `pypdf` parsing runs and the existing errors apply, including `422 unsupported_receipt`.

`POST /receipts/photo` checks the image headers once before calling any model. An invalid image returns 422 and an oversized upload returns 413. `Collector.collect()` runs local OCR alongside image preparation and starts all configured models together as soon as the images are ready. `POST /receipts` and `POST /inbound/receipts` validate each PDF with `read_pdf()` first so non-PDFs fail before touching models or R2, then call `Collector.collect_pdf()` with the local `pdf_read()` result. When `REDACT_RECEIPTS` is on, `collect_pdf()` does not send unredacted PDFs to models or store them in R2 and returns only the local parse. Each model gets the prompt and JSON schema in `receipts/model_read.py` (with `IMAGES` for photos and `PDF` for PDFs). The route waits for every reader, then `answer()` selects the first usable result in `RECEIPT_MODELS` order. `Settings.receipt_readers` keeps the first occurrence of each name and appends `ocr` if missing. A model without its API key is skipped with a startup warning. An empty list means local reading alone. The HTTP and Anthropic clients close at app shutdown after the writers stop.

For example, `haiku,ocr,gemini` gives Haiku priority, then OCR, then Gemini. An empty read or one with more than 200 distinct non-null keys (`MAX_SEARCH_KEYS`) cannot answer. If none qualifies, the route returns `422 unreadable_photo`. A separate limit of 200 rows (`MAX_REVIEW_ROWS`) includes unlinked counter rows. A longer answer still goes to the member without a capture ID.

Models use the same Aldi article keys, unlinked EDEKA counter categories and BILLA display names as local parsing. Names are limited to 80 characters and a price outside 1–100,000 cents becomes null before rows merge.

The photo handler starts one 95-second deadline for all reading, including waiting for workers, all redaction pages and retries. This leaves about five seconds for matching and response handling under a 100-second proxy budget. Each model gets at most 80 seconds (`MODEL_SECONDS`) or the remaining time, whichever is shorter. A timeout preserves other readers’ completed results. On the Aldi corpus photo on 2026-12-15, our OCR took 2.9 s, Haiku 7.6 s and Gemini 9.2 s, so the member waited 9.2 s instead of 2.9 s. On the real photos from 2026-12-12, Haiku took 25 to 84 s and Gemini 6 to 37 s, so a crumpled photo can take the full 80 s.

For an eligible capture the collector queues the write and returns at once, so writing to the bucket adds no wait. Each process holds up to 16 captures waiting to be written (`WAITING`) and writes up to 4 at once (`AT_ONCE`). If more arrive, the collector logs a warning and the capture is not kept. `record.json` records `answered_by`: the model ID, `ocr`, or null when the member was asked for a clearer photo. Photos that no reader could read are kept too, since they are the most useful for training.

- `gemini` calls `gemini-4-helium` with thinking level `medium` and media resolution `high`. For a 429 or 5xx response, it waits 10 s and then 30 s before retrying within the model budget.
- `haiku` calls `claude-haiku-5-5` through the `anthropic` SDK. It streams the answer because one crumpled photo took 22,000 output tokens. The SDK retries on its own.

A model that fails, times out or refuses does not stop the capture or the answer. Its entry records the error, and the next reader in the order answers.

Each capture goes to `receipts/<household id>/<capture id>/`. Photo captures store images starting at `1.jpg` in upload order; PDF and email captures store `receipt.pdf` (`application/pdf`) with `images=0`. Before the models read photo uploads, `shrink_in_thread()` gives every image the size the phone would have sent (`for_models()` in `receipts/photo.py`): upright, at most 2000 px on its long edge (`LONG_EDGE`), a JPEG without EXIF. A JPEG the phone already shrank goes as it is. A file the phone could not draw, such as a 48 MP original or a large PNG, would otherwise cost more image tokens than the text needs and can be larger than the 5 MB Anthropic takes. It runs in a thread, two uploads at a time (`SHRINKING`), while our OCR reads the originals, and after any redaction. The bucket keeps the images the models read, so a capture's images are all `1.jpg`, `2.jpg` and so on with `image/jpeg`. Shrinking that fails leaves the models without the photo, as failed redaction does. The writer uploads `record.json` last as the completion marker. Its structure is `Capture`.

```python
class Capture(Struct):
    id: UUID
    received_at: datetime                 # UTC
    household_id: UUID
    images: int
    redacted: bool                        # REDACT_RECEIPTS was on: images and ocr.text end at the total
    answered_by: str | None               # the model ID or "ocr" whose read the member got, null: none
    ocr: OcrRead                          # text, receipt (StoreReceipt or None), error ("unsupported_receipt" or None)
    models: list[ModelRead]               # model ID, seconds, receipt or error, billed: the usage the API reported
    kind: Literal["photo", "pdf", "email"] = "photo"
```

`billed` is Gemini's `usageMetadata` or Claude's `usage` as the API returned it. Cost can therefore be calculated later at any price. `receipts/r2.py` uploads with an S3 `PUT` signed with AWS Signature Version 4, and needs no extra library. Its tests check the signer against the signed examples in the S3 documentation. A capture that the bucket rejects is logged and lost, and the collector goes on with the next one. Captures still waiting when the app stops are lost.

The capture ID is made when the capture is queued, and `POST /receipts/photo`, `POST /receipts`, and `GET /receipts/waiting/{receipt_id}` return it as `capture_id` in the `Receipt`. It is null when collection is off or the capture was not kept. When the member taps **Add** in the review list, the app sends `PUT /api/households/{id}/receipts/captures/{capture_id}/review` with one line for each row. The collector writes it, with the household and the time, as `review.json` next to `record.json`:

```python
class ReviewedLine(Struct):
    text: str | None                      # the alias key, null for a counter category
    name: str                             # as printed
    read_units: int                       # as read from the receipt
    units: int                            # as the member left them
    offered: "known" | "suggested" | "unknown" | "not_food"   # what matching gave
    offered_food_id: UUID | None
    offered_variant: str | None
    outcome: "added" | "unchecked" | "not_food" | "no_food"   # what the member kept
    food_id: UUID | None                  # the food of an added or unchecked line
    food_name: str | None                 # its German name, since a custom food can be deleted later
    variant: str | None
```

A correction is where `outcome` and the food differ from `offered`, or `units` from `read_units`. `reviewedLines()` in `add/receipt.ts` builds the lines from the review state. `toReceipt()` snapshots the API match before catalog lookup, pending links and draft defaults. The snapshot stays on the review row. Only known and suggested offers carry a food ID, and only known links can have an offered variant. Added and unchecked outcomes require a food ID and name. Other outcomes have no food fields or variant. Contradictions return 400. The app sends the review once, without waiting, and drops it if the request fails. Nothing the member sees depends on it. The review records only what the member decided:

- A receipt the member closes without tapping **Add** sends no review.
- Lines the reader missed cannot be added in the review list, so the review does not show them. `record.json` has the models' reads of them.
- A review can arrive before `record.json` because the bucket writer runs in the background. A later write failure or shutdown can leave a review alone. Failed redaction and a full queue yield no ID, so the app sends no review.
- A 422 response carries no capture ID. The collector can still keep an unreadable photo with `answered_by` set to null.
- Only a household member can submit a review. The household in the authenticated route determines the folder, so the same UUID in a different household cannot overwrite this review. A repeat PUT within the same household replaces the previous review. There is no bucket lookup to verify that the capture exists.

With `REDACT_RECEIPTS` off, which is the default, the images are stored as the phone sent them, with the payment section. The last card digits and the TSE signature on it are not secrets: card rules allow those digits on receipts, and the TSE signature belongs to the till, not the shopper. The privacy concern is the receipt itself: tied to a household, it shows what they bought, where and when, which is personal data. When configured, Speis sends the photo to Google or Anthropic, so before turning collection on in production, the privacy policy has to name both and a data processing agreement with each has to be in place.

With `REDACT_RECEIPTS=true`, the collector redacts each photo before any model reads it or the bucket stores it:

- `redact_in_worker()` runs `redacted_photo()` from `receipts/redact.py` on each image in turn, in the OCR worker. This is the code that `scripts/redact_receipt.py` uses for the corpus. It finds the total line, keeps one safe line below it (`Geg. VISA`, `2 Artikel`), and fills everything below that cut with the paper's colour. It also blanks boxes above the cut that look like a customer name, IBAN, card or loyalty number, terminal or TSE field, and strips EXIF and GPS data. The corpus script fills only the paper inside its outline. Collection fills across the whole image down to its bottom edge (`to_image_bottom`). On the crumpled EDEKA photo, the outline came out inside the paper and left the barcode, the cashier line and parts of the TSE block readable, and the OCR check below did not read them.
- Images before the first one with a total are kept with only the boxes blanked. The images after it show only what came after the total, so they are left out.
- When no image has a total, or OCR still reads a box with a letter or digit below the cut, no model reads the photo and it is not kept. The member gets our OCR's read, or `unreadable_photo`. OCR's text is cut the same way by `redacted_text()`, which keeps the lines up to the total and the safe line, without the identifier lines. Both use the same rule for split amounts and the safe following row. Only the image checks physical distance. The stored OCR lines come from parsing the cleaned transcript again. A missing text total prevents storage. If OCR wins and the cleaned parse differs, Speis also skips the capture so a review cannot echo a removed identifier. The member still gets the selected answer.
- Redacting reads each image with OCR twice: once to find the cut and once to check it. That takes about 3 to 4.5 s per photo on a laptop, on the same single OCR worker as our own read of the photo (`OCR_LIMITER`), and the models start only after it. So redaction adds about 3 to 4.5 s to what the member waits. Collection redacts one image at a time (`REDACTING`). If redaction runs out of the shared reading budget, no model receives the photo and no capture is kept.

On the two real photos from 2026-12-12, both were redacted and kept. The cut fell under `Geg. VISA` on the REWE receipt and under `Visa` on the EDEKA receipt. OCR of the stored images reads every product line and the total, and nothing below the cut. Before blank boxes were ignored, the REWE photo was dropped, because the check read a `_` at the edge of the paper as text. A photo without a total that OCR finds goes to no model and is not kept, so with this setting the models rescue and collect fewer of the photos that OCR reads badly. How many fewer has not been measured.

Captures are read back on a developer's machine with a token of their own, `R2_LEARN_ACCESS_KEY_ID` and `R2_LEARN_SECRET_ACCESS_KEY` in `.env`, which reaches the receipts bucket and the training bucket. The server's token reaches only the receipts bucket. One machine works the queue, since only its private `ledger.json` beside the captures knows which capture became which receipt. The scripts stay safe under accidents, crashes, retries, wrong configuration and text that members wrote. They do not defend against the operator deliberately tampering with their own local files, such as a hand-edited ledger, links planted to redirect a path, or files changed while approval runs. `mise run captures:pull` copies new captures from `receipts/` to `$SPEIS_CAPTURES`, by default `~/.local/share/speis/captures`. The capture scripts refuse a captures or extended-set root inside the checkout, roots that overlap, and stage folders that are links elsewhere, and make their folders and files readable only by their user, since captures are personal data and the repository is public. `backend/scripts/triage_captures.py` replays today's parsers and matching on them in a database made for the run, and prints how many findings each kind and store has. With `--details` it writes one line per finding to `triage.tsv` beside the captures, with every control character escaped so a review's text cannot add a line, and `--keys` prints the keys of the captures with findings, which is what the skill acts on. The store is the chain that the receipt's header names (`CHAINS` in `scripts/chains.py`): the lines before the first priced row, with a decimal comma or point, or before a row whose price is on the next line, so a brand among the items names no chain. When OCR lost the header, the store the models named comes next, since they name every store in `STORE_NAMES`, and only then the store today's parser reads, since REWE's parser reads a Penny receipt too. A chain Speis does not read gets a parser (`new_chain`), a store Speis reads only in uploads or mail gets a photo parser (`photo_parser_missing`), and a shop that is no chain improves the generic parser. A chain is reported even when only OCR read the photo, and so is a header naming a store its parser does not read. Matching replays today's row of the same text for each reviewed line and flags a line without one (`unaligned`), and a member's change of units counts against today's read of that row, so a parser fix clears both. A food the catalog lacks counts as matched once today's first suggestion is the row's label in the capture's draft or approved receipt. A capture whose draft passes approval's checks, or whose receipt is approved, is compared with that receipt alone, as the extended tests compare it, and no longer with the model reads or the review. Two captures of one household with byte-identical complete images are one receipt: triage reports the others as `duplicate` of the reviewed one, else the first received, and `forget_capture.py --duplicate-of` compares the images itself before it deletes, once each capture's images match its own in the receipts bucket by count and md5. Captures that only read the same rows, with names that may differ by a misread letter, are `possible_duplicate` and keep their findings about rows, since two purchases of one basket read alike: a person compares the photos, and `triage_captures.py --distinct` records a pair they told apart. A capture nobody reviewed has no word on its foods, so unless it has a finding about its rows each row is `unchecked` with the food matching suggests, until a person compares them with the photo and `--checked` records them in the ledger; a row comes back when its name or suggestion changes. Without a model read, a receipt whose rows add up to less than its own total, where its parser compares them, is a finding about its rows. Images or a review left without `record.json` for a day are `incomplete`, and with `R2_BUCKET` set, captures the bucket no longer has are `expired`, which `--local-only` removes from the machine. Captures never enter the repository, not even redacted: they are other households' purchases. A fix learned from one gets a public regression test as text only, with invented item names and prices. A capture that taught something becomes a draft receipt of the extended test set with `scripts/promote_capture.py`, in `$SPEIS_EVAL/drafts/`. It has the corpus's layout and a `labels.tsv` of its own, it is redacted by `redacted_photo` unless collection redacted it already, and it names no household or capture; the ledger records the sha256 of each page it wrote. Promotion refuses a capture whose images here are not exactly its images in the receipts bucket, by count and md5. After a person checks every row, label and image, `scripts/approve_capture.py` checks the draft with `check_receipt`'s rules (`scripts/extended_receipt.py`): the images `1.jpg` to `N.jpg`, `expected.json` and `labels.tsv` and nothing else, at least one row in the corpus's structure, and one valid catalog label or `none` for each row name. It refuses pages other than those promotion wrote, unless the person names a page they masked. It checks a private copy in `$SPEIS_EVAL/staging/` with `expected.json` and `labels.tsv` encoded again from what it checked and a new `manifest.json` with each file's sha256 and md5, so a failed approval can be corrected and run again. It runs the extended tests on that copy alone, records the manifest's sha256 in the ledger, moves the copy to `$SPEIS_EVAL/approved/` and uploads the files the manifest names to the training bucket `speis-belege-training` (`R2_TRAINING_BUCKET`), from which nothing deletes. It refuses one bucket in both roles, a training bucket that holds `receipts/`, and a prefix that holds anything else, and compares each object's ETag with the manifest's md5. `mise run captures:pull-eval` copies the approved set back to another machine. `SPEIS_EXTENDED_CORPUS` adds its receipts to `test_corpus.py` and `test_receipt_matching.py` under the `extended` marker, each with only its own labels; every folder must pass `check_receipt`, and an empty set stops the run. A label there may name a food the checkout's catalog lacks, which fails only that receipt's matching case, so a run on `main` before the fix that adds it still gives counts. CI never sets it. So the public corpus in the repository holds the maintainers' own receipts, one per distinct failure, redacted by hand, and the private extended set holds every learned capture, unlinked from its household. `scripts/forget_capture.py` deletes a capture from the receipts bucket and the machine once its approved receipt passes `check_receipt` against the training bucket and its manifest, there and here, hashes to the sha256 approval recorded; or once a person gives a reason it is unlearnable, which needs its `record.json` here and also deletes its draft; or once it is a byte-identical duplicate. The first deletion needs the capture in the receipts bucket, so swapped bucket names delete nothing. The ledger marks a capture before deleting it, and a capture missing from the machine counts as deleted only when it is marked and the receipts bucket has nothing under its prefix. The mark goes only once nothing of the capture's receipt but the approved one is left on the machine, and a dry run writes nothing. A lifecycle rule deletes everything under `receipts/` 90 days after upload, so the captures that matter have to be triaged within that window. The training bucket has no expiry rule and must never get one. The **learn-from-captures** skill describes the loop.

### Gemini receipt reading cost

The benchmark uses the same Gemini reader as receipt collection. `receipts/gemini.py` sends receipt images to the Gemini API and returns the same `StoreReceipt` that the parsers return, plus the tokens that Gemini reports in `usageMetadata`. `backend/scripts/gemini_cost.py` sends every photo receipt in the corpus once. For each receipt, it prints the tokens, the cost, the call time, and how many `expected.json` rows Gemini read with the correct units:

```sh
cd backend
GEMINI_API_KEY=... uv run python -m scripts.gemini_cost --input-price 1.50 --output-price 7.50
```

Both `gemini_cost.py` and `cli_receipts.py` accept `--corpus <dir>` and `--only <folder>…`. They send images by default. Choose either `--from-ocr` for local OCR text or `--pdf` for PDFs rebuilt from the selected corpus. Codex CLI does not accept PDFs. To keep each answer, add `--save <dir>`. Prices are in USD per million tokens. The script waits and tries again when it gets a 429 or a 5xx.

A row counts as read when one of Gemini's lines matches it with a `SequenceMatcher` ratio of at least 0.75, without any leading article number. Each Gemini line can match only one row. An exact comparison scored 2 of 68 rows, although the answers were correct. Gemini returns the Aldi article number in the name, and keeps BILLA's `IC` and `CV` markers. The parsers drop these markers or write them out differently. `expected.json` also contains OCR misreadings: Gemini reads `Kl. Sandw.`, and the corpus has `K1. SANDW.`.

Measured on 2026-12-14 with model `gemini-4-hydrogen`, thinking level `low` and media resolution `high` on the free tier. The prices are $1.50 per million input tokens and $7.50 per million output tokens, with thinking billed as output. These prices come from third-party price lists, not from Google.

| Receipt | Images | Input tokens | Output tokens | Thinking tokens | USD | Seconds | Rows read |
| --- | --- | --- | --- | --- | --- | --- | --- |
| other-tegut-eco-1 | 1 | 1576 | 69 | 285 | 0.0050 | 4.2 | 1/1 |
| edeka-paper | 1 | 1576 | 152 | 218 | 0.0051 | 4.0 | 3/3 |
| aldi-dark | 1 | 1628 | 194 | 290 | 0.0061 | 2.6 | 6/6 |
| aldi-angled | 1 | 1585 | 306 | 286 | 0.0068 | 5.4 | 6/6 |
| billa-ybbs | 1 | 1576 | 277 | 438 | 0.0077 | 8.2 | 6/6 |
| edeka-b | 3 | 3756 | 358 | 539 | 0.0124 | 7.6 | 8/8 |
| aldi-cut-at-banner | 1 | 1600 | 1180 | 1063 | 0.0192 | 9.2 | 21/21 |
| aldi-sued | 1 | 1592 | 1582 | 1492 | 0.0254 | 11.1 | 33/33 |
| edeka-c | 5 | 5920 | 1362 | 1607 | 0.0312 | 12.8 | 33/33 |
| edeka-a | 5 | 5920 | 1165 | 1885 | 0.0318 | 12.2 | 37/37 |

Gemini read all 154 rows of these 10 receipts with the correct units. The median receipt costs $0.010, and the mean gives $15 per 1000 receipts. Each image costs about 1,100 input tokens, which is about $0.002. Output and thinking tokens cost most, and they increase with the number of lines. A receipt therefore costs about $0.005 plus $0.0006 for each line. On `aldi-sued`, output and thinking tokens are 90 % of the cost. A call takes 3 to 13 s, compared with 2 to 3 s for OCR. Several calls first failed with a 503.

The free tier allows 5 requests per minute and 20 per day. The daily limit stopped the run before these receipts: `edeka-paper-coupon`, `lidl-app`, `rossmann-paper`, `rewe-sideways`, `rewe-torn-flattened`, `rewe-torn-single-item` and `spar-innsbruck`. Our OCR already reads every receipt in the corpus, and `expected.json` comes from it. The result therefore shows that Gemini matches OCR on receipts that OCR reads. It does not show how Gemini performs on receipts that OCR fails to read. For `edeka-a`, the most expensive receipt, these options were compared with the same model, thinking level `low` and prices. `--from-ocr` sends the text that `photo_text` reads instead of the five screenshots. OCR takes 4.6 s and produces 1665 characters.

| Sent | Input tokens | Image tokens | Output tokens | Thinking tokens | USD | Seconds | Rows read |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Images, resolution `high` | 5920 | 5400 | 1165 | 1885 | 0.0318 | 12.2 | 37/37 |
| Images, resolution `low` | 1840 | 1320 | 1977 | 1866 | 0.0316 | 14.4 | 37/37 |
| OCR text | 1484 | 0 | 1977 | 1442 | 0.0279 | 12.8 | 37/37 |

All three answers contain the same 39 lines with the same prices, but the output tokens were 1165 in one run and 1977 in the others. This variation is about $0.006 per call, which is as large as the savings. Therefore, compare the runs with output tokens kept at 1165. With that value, resolution `low` costs $0.026 (20 % less), and OCR text costs $0.022 (31 % less). OCR text also uses about 440 fewer thinking tokens. With 5 screenshots, resolution `low` saves 4080 image tokens. A photo has about 1100 image tokens at resolution `high`, so a photo saves much less. `gemini-4-hydrogen` returns 400 for thinking level `minimal`, so `low` is the lowest level available. Media resolution `medium` has not been measured.

`backend/scripts/cli_receipts.py` sends the same prompt and JSON schema through the local CLIs. It uses `--cli claude` for Claude Haiku (`claude-haiku-5-5`, default effort) and `--cli codex` for `gpt-6-luna`, the cheapest Codex model, at reasoning effort `low`. The script scores answers in the same way as the Gemini script. Claude runs without tools, settings, MCP servers or skills, and uses a one-line system prompt. The CLI reports the list-price cost, which includes writing the prompt to the 1-hour cache. Codex adds about 13,700 input tokens of agent instructions to every call. The script measures these tokens with an empty prompt and subtracts them. Codex reports only tokens, so no cost is shown for `gpt-6-luna`.

Measured on 2026-12-14 on all 17 photo receipts with images:

| Model | Rows read | Correct units | Median USD | USD per 1000 | Median seconds |
| --- | --- | --- | --- | --- | --- |
| Claude Haiku | 213/213 | 212/213 | 0.0016 | 2.30 | 4.7 |
| `gpt-6-luna` | 208/213 | 203/213 | not priced | not priced | 6.4 |

On the 10 receipts that Gemini also read, Haiku costs $2.43 per 1000 receipts, compared with $15.07 for Gemini. Haiku also reads `rewe-sideways`, `rewe-torn-flattened` and `rewe-torn-single-item` completely. Gemini did not run on these receipts. Haiku makes one error on `billa-ybbs`: it reads `CV Eiscafé Cappuc.` as 1 unit. The receipt has 2, and Gemini reads 2. `gpt-6-luna` makes the same error. It also returns no lines for `other-tegut-eco-1` and gets units wrong on `edeka-c`. On `rewe-sideways`, it reads count lines such as `2 Stk x 2,69` as items, keeps deposit and empties lines that the prompt excludes, and misreads names such as `JOPRO` and `BROTKAESE`.

PDFs are measured with `--pdf` in both scripts. The repository stores only the text of each PDF. The scripts therefore build a PDF from each of the 13 `receipt.txt` files with `text_to_pdf()` in `loadtest/payloads.py`, which the load test also uses. Gemini receives the PDF as `application/pdf` `inlineData`, and Claude receives it as a `document` block. `codex exec` accepts only images, so `gpt-6-luna` is not measured. The page from `text_to_pdf()` was A4 height. Lines below the edge were in the text layer but were not drawn. Gemini read those lines, and Haiku did not: it read 44 of the 60 rows on `kaufland-2`, which has 97 lines. The page now grows with the number of lines. For these measurements the scorer accepted prefix matches for department labels. The model adapter now recognizes EDEKA lines such as `Beleg Wurst/Schinken BED / PREPACK` and drops the suffix like the parser. The shared scorer uses the same similarity threshold for all names.

Measured on 2026-12-14 on all 13 PDF receipts, with the models and settings above:

| Model | Rows read | Correct units | Median USD | USD per 1000 | Max USD | Median seconds |
| --- | --- | --- | --- | --- | --- | --- |
| Gemini 4 Hydrogen | 298/298 | 298/298 | 0.0132 | 16.73 | 0.0388 | 7.1 |
| Claude Haiku | 298/298 | 298/298 | 0.0013 | 1.39 | 0.0035 | 7.4 |

Each page costs Gemini about 1,070 image tokens, and `kaufland-2` costs 1,102. As with photos, output and thinking tokens make up most of the cost. Haiku's cost includes reading the system prompt and schema from the cache, which the photo run wrote. On the first PDF run, the median was $0.0017. Sending only the PDF text, without the page, has not been measured.

The corpus photos are cropped below the items, and OCR reads them correctly. Two photos taken on 2026-12-12 were measured as well. These photos are 1500 x 2000 px and show the whole receipt: the payment data, a hand holding it, and a car park behind it. One is a REWE receipt with 9 products, and the other is an EDEKA receipt with 40 products. The photos contain card and TSE data, so they are not in the repository. Their expected rows were transcribed from the photos. The amounts add up to the printed totals of 40,27 € and 153,85 €, and the EDEKA units add up to its `Posten: 56`. Run them with `--corpus <dir>`, which both scripts accept. The directory holds one folder for each receipt, with `1.jpg` and `expected.json`, as in the corpus.

Each receipt was sent in four ways:

- the photo as it is
- the photo cut off below the total, which removes the payment data
- our OCR's text of the photo (`--from-ocr`)
- the photo after the app's own crop

For the app's crop, `findReceipt()` and `flatten()` ran unchanged in Node. They use the sizes in `add/scan.ts`: the receipt is found at 360 px and flattened from the still at up to 2000 px, and the result is saved as JPEG quality 0.9. The app found the EDEKA receipt correctly. On the REWE receipt, it put the two bottom corners on the hand and the sky, too high on the receipt. The flattened image squeezes the lower half, so names do not line up with their prices. In the app, the user can move the corners on the check screen. This test sent the photo without that correction.

Results on 2026-12-14. Each cell gives the rows read and the correct units, then the cost in USD and the seconds:

| Reader | Sent | REWE (9 rows) | EDEKA (40 rows) |
| --- | --- | --- | --- |
| Our OCR | photo | 6 read, 3 units correct, 1.6 s | `unsupported_receipt`, 2.1 s |
| Our OCR | app crop | 6 read, 4 units correct, 0.8 s | `unsupported_receipt`, 1.8 s |
| Gemini 4 Hydrogen | photo | 9, 9, 0.0136, 6.8 | 40, 39, 0.0223, 11.9 |
| Gemini 4 Hydrogen | cut below total | 9, 9, 0.0125, 5.8 | 40, 40, 0.0245, 9.8 |
| Gemini 4 Hydrogen | OCR text | 6, 3, 0.0121, 8.8 | 40, 39, 0.0274, 11.6 |
| Gemini 4 Hydrogen | app crop | 9, 9, 0.0123, 25.5 | 40, 39, 0.0281, 37.3 |
| Claude Haiku | photo | 9, 6, 0.0059, 35.3 | 40, 40, 0.0060, 32.8 |
| Claude Haiku | cut below total | 9, 6, 0.0058, 40.1 | 40, 40, 0.0061, 35.3 |
| Claude Haiku | OCR text | 6, 3, 0.0030, 19.6 | 38, 37, 0.0032, 17.9 |
| Claude Haiku | app crop | 9, 7, 0.0037, 25.2 | 40, 31, 0.0119, 84.4 |

What these runs show:

- **The payment data costs nothing extra.** Gemini counts about 1,060 to 1,100 tokens for any photo, whatever it shows, and the answer lists only the products. Cutting off the payment data, or cropping as the app does, changes the cost by less than identical calls vary.
- **A full photo costs more than a corpus photo.** Gemini costs $0.012 to $0.028 for these photos, and its corpus median is $0.010. Haiku costs $0.004 to $0.012, compared with a corpus median of $0.0016, and takes 25 to 84 s. Almost all of the difference is output and thinking tokens. Haiku wrote about 10,000 output tokens for each full photo, and 22,000 for the app crop of the EDEKA receipt.
- **Gemini makes one error.** A thumb covers the `H` of the second `Herz.Mascarpone`. Gemini returns that line as `erz.Mascarpone`, so the row has 1 unit instead of 2. The photo cut below the total, which keeps the thumb, was read correctly once.
- **Haiku gets units wrong.** On the REWE receipt, it gives the `2 Stk x` count of a deposit line to the product above it. On the app crop of the EDEKA receipt, it moves nine `x 2` and `x 3` counts to the line next to them.
- **OCR text does not help.** The models cannot recover lines that OCR did not read, so they are no better than our OCR on the REWE receipt. For Gemini, OCR text costs no less than the photo.
- **Gemini's response time varies.** With token counts unchanged, Gemini took 25 to 37 s for the app crops, compared with 6 to 12 s for the photos. The first EDEKA request exceeded the client's 60 s timeout. The script now prints the error type, because a timeout printed as an empty message.

These photos affect the fallback design:

- **The fallback condition must detect a bad read.** On the REWE photo, our OCR got 6 of the 9 rows wrong or missed them, and added junk rows such as `D 0. 25 EURO`. Because nothing reports `missing`, a fallback that runs only on `missing` would never call Gemini. A check that the amounts add up to the printed total would detect it.
- **The EDEKA photo fails in the parser, not in OCR.** OCR reads the text cleanly. Because the receipt is tilted, the `EUR` header is on the same line as the first item, and `parse_edeka_print` needs the header on its own line.

#### Redacting the payment data

Collection stores each photo with everything below the total: the card block, the TSE block, the barcode, the cashier and, on REWE, the bonus balance. Two ways to black this out were measured on 2026-12-15 on the two real photos.

**Gemini finds the regions.** A separate Gemini 4 Hydrogen call (thinking low) got the photo and was asked for boxes around the card payment block, the TSE block and loyalty data. The boxes were in `box_2d` form, `[ymin, xmin, ymax, xmax]` scaled to 0 to 1000.

**Our OCR finds the total.** OCR already finds every line and where it is. Everything below the bottom edge of the line that starts with `SUMME`, `zu zahlen` or `Gesamtbetrag` is blacked out, along the tilt of that line and across the whole width of the image.

| Way | Cost per 1000 photos | Time | Result |
| --- | --- | --- | --- |
| Gemini boxes, high resolution | $5.50 to $5.80 | 3 s | 1 of 2 card boxes and 2 of 2 TSE boxes on the right lines |
| Gemini boxes, low resolution | $4.40 to $7.50 | 4.5 to 6 s | REWE: no card box. EDEKA: a card box over 2 letters of `SUMME` |
| Our OCR, below the total | $0 | about 6 ms after OCR | everything below the total black on both photos, every product line kept |

The Gemini boxes, blacked out at high resolution:

- **REWE:** the card box covers the `SUMME` line instead of the `Geg. VISA` line below it. The TSE box covers most of the TSE block, but the date, till and operator lines under it stay readable. A third box covers the bonus advert and the bonus balance.
- **EDEKA:** the card box covers `Posten`, `SUMME` and the last two product lines (`G&G Zwiebeln`, `Rek.Kaminbriketts`), which loses training data. The VAT table, the barcode and its number, and the line naming the cashier and till stay readable. The TSE box covers most of the TSE block.

Gemini roughly finds the TSE block but puts the card box on the total. An upright box on a tilted receipt also catches the lines next to it. Our OCR needs no call, and its cut follows the tilt.

A redacted photo costs as much to read as the original. Gemini read each photo three times as it was sent and three times redacted:

| Sent | Per 1000 receipts | Rows by name | Units right |
| --- | --- | --- | --- |
| Photo | $20.80 to $21.10 | 49/49 | 48/49 |
| Redacted by our OCR | $18.30 to $20.00 | 49/49 | 47/49 |

The difference in cost is within the run-to-run noise: EDEKA's output varied by about 470 tokens between identical calls. The missing REWE unit comes from three `FUZE TEA` lines half covered by a thumb. Gemini sometimes reads them as `E TEA`, `ZE TEA` and `UZE TEA`, which then do not merge into one row. The same photo saved again without redaction did this in 2 of 3 runs, so redaction does not cause it.

This measurement used a black fill from a test script. Collection now uses `receipts/redact.py`, the code behind `scripts/redact_receipt.py`, behind `REDACT_RECEIPTS` (see [Receipt collection](#receipt-collection)). A photo without a total is dropped there. The stored image keeps the orientation the phone showed. It has been checked on the two real photos and on drawn receipts in the tests, not yet over the corpus.

#### Prompt and output-format optimization (DSPy)

`backend/scripts/optimize_prompt.py` runs offline DSPy instruction and structure optimization (`GEPA` and zero-demo `MIPROv2`) against a store-stratified train/validation split of the photo corpus, with `dspy` isolated in the optional `dspy` dependency group so neither the server image nor default CI installs it. It can drive the local `claude` and `agy` CLIs (`claude/<model>`, `agy/<model>`) as well as standard DSPy API model IDs.

Measured on 2026-12-18:

- **Plain instruction tuning is saturated on the public corpus.** Over the 29 public photo receipts (21 train, 8 validation) with `claude/haiku` and `agy/gemini-4-neon-medium` reflection, the existing `PROMPT` in `receipts/model_read.py` scored `100%` on every training minibatch and `0.9918` (`88/90` rows, `88/90` units, `4` extra EDEKA counter-category lines) on validation. With zero training errors, GEPA kept `PROMPT` unchanged.
- **`dspy.Flex` with an output-token penalty found a smaller wire format.** Adding the 3 approved private extended photos (32 total: 22 train, 10 validation) and a `10%` output-token penalty (`--flex --token-weight 0.1 --target-output-tokens 600`) led GEPA to replace JSON output with plain pipe-delimited lines (`<is_receipt>|<store>`, then `<name>|<units>|<unit_price_cents>`) parsed in Python with `rsplit("|", 2)` and a JSON fallback. On the 10 held-out validation receipts via `claude/haiku`, this kept `95/95` rows and `95/95` units while cutting output tokens by `40.4%` (`14,558` to `8,674`).

A direct A/B benchmark then tested the old verbose JSON schema against both the plain pipe format and a compact JSON schema (`{"r": bool, "s": enum(STORES), "l": list[str]}`) on the real Gemini and Anthropic APIs over the same 10 held-out validation photos (95 expected rows, `high` media resolution on Gemini, `0` parse errors in every run):

| Model and thinking | Format | Rows / units | Input tok | Out + think tok | Total time | Billed out delta | Est. cost delta |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| `gemini-4-helium` (`medium`) | Old JSON schema | 95/95, 95/95 | 26,238 | 3,538 + 12,623 | 60.7 s | — | — |
| `gemini-4-helium` (`medium`) | Compact JSON schema | 95/95, 95/95 | 25,728 | 2,131 + 5,893 | 40.4 s | -50.3% | -38.5% |
| `gemini-4-helium` (`medium`) | Plain compact pipe | 95/95, 95/95 | 23,648 | 1,736 + 5,415 | 37.3 s | -55.8% | -44.5% |
| `gemini-4-helium` (`low`) | Old JSON schema | 95/95, 95/95 | 26,238 | 4,480 + 5,039 | 44.8 s | -41.1% vs. `medium` JSON | -31.0% vs. `medium` JSON |
| `gemini-4-helium` (`low`) | Plain compact pipe | 95/95, 95/95 | 23,648 | 1,734 + 4,627 | 32.9 s | -60.6% vs. `medium` JSON | -48.2% vs. `medium` JSON |
| `gemini-4-hydrogen` (`low`) | Old JSON schema | 95/95, 95/95 | 26,238 | 4,806 + 5,277 | 45.0 s | — | — |
| `gemini-4-hydrogen` (`low`) | Plain compact pipe | 95/95, 95/95 | 23,648 | 1,736 + 1,260 | 25.0 s | -70.3% | -49.6% ($11.50 to $5.79 / 1k) |
| `claude-haiku-5-5` | Old JSON schema | 95/95, 95/95 | 57,187 | 10,329 | 57.3 s | — | — |
| `claude-haiku-5-5` | Compact JSON schema | 95/95, 95/95 | 56,457 | 7,303 | 36.9 s | -29.3% | -14.6% |
| `claude-haiku-5-5` | Plain compact pipe | 95/95, 95/95 | 53,757 | 7,884 | 36.1 s | -23.7% | -14.4% |

Cost deltas for `gemini-4-helium` and `claude-haiku-5-5` use a 1:5 input:output price ratio; `gemini-4-hydrogen` uses the `$1.50 / $7.50` per million token prices above.

What these runs show:

- **The gain comes from removing repeated per-line JSON keys.** Replacing `{"name", "units", "unit_price_cents"}` objects with `"<name>|<units>|<unit_price_cents>"` strings inside a compact JSON schema (`{"r": bool, "s": enum(STORES), "l": list[str]}`) keeps native constrained decoding while cutting Gemini billed output by `50.3%` and Haiku output tokens by `29.3%` (lower than plain text on Haiku).
- **Long receipts gain the most.** On `gemini-4-helium` (`medium`), `edeka-a` (37 rows) fell from `17.9 s` (`5,417` out+think tokens) to `8.3 s` (`2,232`), and `edeka-c` (33 rows) from `18.4 s` (`6,145`) to `9.5 s` (`2,676`). On `claude-haiku-5-5`, `edeka-a` fell from `14.7 s` to `7.7 s` and `edeka-c` from `13.2 s` to `8.1 s`.
- **Production uses Compact JSON schema with constrained decoding.** `receipts/model_read.py`, `receipts/gemini.py`, `receipts/haiku.py` and `scripts/cli_receipts.py` enforce `SCHEMA` (`r`, `s`, `l`) natively and convert back to `Answer` / `StoreReceipt` in `parse_answer()`, with no runtime DSPy dependency.

#### Gemini 3.5 Flash-Lite and 3.8 Flash

Measured on 2026-12-21 with the production compact JSON schema (`high` media resolution, `scripts/gemini_cost.py`). Prices are `$0.30 / $2.50` per million input/output tokens for `gemini-3.5-flash-lite` and `$0.75 / $3.75` for `gemini-3.8-flash` (promotional rate through 2026-12-31; `$1.50 / $7.50` standard). Thinking tokens bill as output.

Over all 32 photo receipts in the public corpus (`282` expected rows):

| Model and thinking | Receipts | Rows read | Right units | Median USD | USD per 1000 | Max USD | Median seconds |
| --- | ---: | --- | --- | ---: | ---: | ---: | ---: |
| `gemini-3.5-flash-lite` (`medium`) | 32 | 282/282 | 274/282 | 0.00191 | 2.66 | 0.00938 | 2.4 |

On the same 17-receipt subset that `claude-haiku-5-5` ran on above, `gemini-3.5-flash-lite` (`medium`) costs `$0.00219` median and `$3.29` per 1000 receipts, compared with Haiku's `$0.0016` median and `$2.30` per 1000 (before Haiku's ~14.6% compact-JSON saving). Flash-Lite is roughly twice as fast (`2.4 s` vs. `4.7 s` median) and reads 100% of rows by name, but costs slightly more per receipt than Haiku 5.5 and makes more unit-count mistakes (`274/282` vs. Haiku's `212/213`).

The 8 unit mismatches came from 4 receipts (`billa-ybbs`, `dm-blurry`, `edeka-a`, `rewe-sideways`). Re-running those 4 receipts with `gemini-3.5-flash-lite` (`high`) and `gemini-3.8-flash` (`medium`):

| Receipt (rows) | `3.5-flash-lite` (`medium`) | `3.5-flash-lite` (`high`) | `3.8-flash` (`medium`) |
| --- | --- | --- | --- |
| `billa-ybbs` (6) | 6/6, 4 units, $0.00066, 3.2 s | 6/6, 5 units, $0.00244, 3.9 s | 6/6, 6 units, $0.00337, 8.7 s |
| `dm-blurry` (3) | 3/3, 1 unit, $0.00378, 4.8 s | 3/3, 3 units, $0.00530, 5.7 s | 3/3, 3 units, $0.01247, 16.9 s |
| `edeka-a` (37) | 37/37, 36 units, $0.00938, 6.3 s | 37/37, 36 units, $0.01270, 8.6 s | 37/37, 37 units, $0.01970, 22.5 s |
| `rewe-sideways` (18) | 18/18, 15 units, $0.00541, 4.7 s | 15/18, 11 units, $0.01432, 11.3 s | 18/18, 18 units, $0.00639, 9.5 s |
| **Total (64)** | **64/64 rows, 56/64 units** | **61/64 rows, 55/64 units** | **64/64 rows, 64/64 units** |

What these runs show:

- **Higher thinking hurts Flash-Lite on rotated receipts.** `gemini-3.5-flash-lite` (`high`) fixed `dm-blurry` (`3/3`) and improved `billa-ybbs` (`5/6`), but spent `5,282` thinking tokens on `rewe-sideways` and regressed to `15/18` rows and `11/18` units at 2.6× the cost.
- **`gemini-3.8-flash` (`medium`) clears all 4 hard receipts cleanly (`64/64` rows, `64/64` units)**, including `billa-ybbs`, at roughly 4× the latency (`8.7` to `22.5 s`) and 4–8× the cost of Flash-Lite (`$0.75/$3.75` promo; double at `$1.50/$7.50` standard).
- **Tiered fallback is viable:** running `gemini-3.5-flash-lite` (`medium`) first (`2.4 s`, `$2.66/1k`, 28/32 receipts exact) and escalating to `gemini-3.8-flash` only when line totals disagree with the printed receipt total combines Flash-Lite's speed and cost with 3.8 Flash's unit accuracy.

### Review list

The phone shows the answer as a review list, kept in its own reducer in `add/receipt.ts`, apart from the unpack reducer. Each line is one row, and its state is a union, so a checked row always has a food:

```ts
type ReceiptRow = {
  text: string | null;             // the alias key, null for a row that is never linked
  name: string;                    // what the receipt printed, shown on the row
  units: number;                   // a food line's draft has the same units
  line:
    | { kind: "food"; draft: Draft; checked: boolean; suggested: boolean }
    | { kind: "needs_food" }
    | { kind: "not_food" };
};

type ReceiptReview = {
  rows: ReceiptRow[];
  linked: ReadonlyMap<string, { foodId: FoodId | null; variant: string | null }>;  // what the server remembers per text; null food: not food
  incomplete: Incomplete | null;   // shown above the rows, null when nothing is missing
};

type Incomplete = {
  missing: Missing;
  totalCents: number | null;       // the printed total
  photos: ReceiptPhotos | null;    // null when no line has a place on the photo
};
```

`Known` and `Suggested` become a checked `food` row with a draft built by `draftFor()` and the receipt's units, `Unknown` a `needs_food` row, and `NotFood` a `not_food` row. Picking a food, marking a line as not food, and **This is food** change every row with the same text. Picking a food for a `needs_food` row makes it a checked `food` row, and **This is food** makes a `not_food` row a `needs_food` row. A `needs_food` row whose search finds nothing opens New product, which sends its `create_food` at once and picks the new food for the text; **Back** sends nothing. **Add** turns every checked row into an `add` command, through the same `commit()` the unpack reducer uses, and sends one `link_receipt_text` for each text whose final choice differs from its entry in `linked`. The final choice is the food and variety of a checked row or not food; an unchecked suggestion is no choice and links nothing. Each add carries the row's estimate unless someone set a real date in its form. The new adds go into the unpack session as one step, so "Scanned this unpack", the counter, and undo work as they do for scans. The unpack reducer keeps no receipt state. The phone maps the answer with the foods it has when the answer arrives and waits for the catalog if it has none yet. The phone sends the outbox before the upload, so the server reads the receipt with every link made so far; a `link_receipt_text` that is still in the outbox after that, because its send failed, overrides the server's match. **Kassenbon einlesen** and **Foto vom Bon** are disabled while an upload runs. The upload needs the network; offline, the add screen shows a message and keeps its state.

## Frontend

### Routes

```
/login
/invite/$code                    preview a household, sign in if needed, and join
/h/$householdId/                 use soon list, Cook tonight card, gear to the household
/h/$householdId/inventory        stock by place; its search field opens Do I have; ?place=<id> opens it on one place
/h/$householdId/inventory/have?q=          Do I have: answer, recent questions, kinds of food
/h/$householdId/inventory/have/$category   every lot of one kind, soonest first
/h/$householdId/recipes          recipes that use what expires soon, then all recipes
/h/$householdId/recipe/new       write a recipe
/h/$householdId/recipe/$recipeId         ingredients matched against the stock, cook sheet
/h/$householdId/recipe/$recipeId/edit    edit or delete a recipe
/h/$householdId/add              camera and food grid
/h/$householdId/food/$foodId     lots of one food, history
/h/$householdId/shopping         shopping list
/h/$householdId/settings         household: members and invites, places, your households, reminder times, leave
/h/$householdId/waste            waste log: this or last month, what gets thrown away most
/h/$householdId/check            fridge check; ?unsure=true only unsure lots, ?scope=all the whole fridge, ?location=<id> one place
/welcome?step=                   first sign-in: household, Home Screen, reminder times
/settings                        language, main household, sign out
/                                redirects to the last household used on this device, or the main household
```

`/` and every household route send someone whose `onboarded` is false to `/welcome`. Step 1 sets it through `PUT /api/me`. The device steps are remembered in `localStorage` (`speis.welcomed`); only an iPhone that has not seen them is sent back to them, because Safari and the Home Screen app do not share storage.

Chrome fires `beforeinstallprompt` once per page load, often before any screen mounts, so `main.tsx` starts listening before the first render (`pwa/install.ts`). The listener calls `preventDefault` and keeps the event until someone taps **Install**; `prompt()` works once, so the event is dropped afterwards, and `appinstalled` marks the app installed. The manifest lives in `pwa/manifest.ts` and has what Chrome needs to offer an install: `id`, `start_url`, `display: standalone`, and 192 and 512 pixel icons, one of them maskable.

### Offline

- The service worker precaches the built app shell. It does not cache API responses.
- A new version takes over as soon as it is installed and reloads the page once (`pwa/update.ts`), so a deploy shows after one refresh. The installed app also looks for one when it comes back after 10 minutes or more.
- The device keeps the server's answers in IndexedDB, one record per query and account (`speis.answer.<userId>.<query key>`, `savedAnswers.ts`). While the app runs, a record changes only when a request for it completes or a change to it is confirmed, and only by what the server said. A successful read replaces it. A 401, 403 or 404 to a query removes it. A profile removes every household it does not list. A tab that heard nothing writes nothing, so it cannot undo what another tab heard. Apart from that, records go only at a launch, when they are too old or an earlier version saved a copy beside them, and at a sign-out, all described below. State the server confirms in the answer to a write goes through `receive()`, or `receiveProfile()` for a profile. The screen changes first, and the record follows in one transaction. An optimistic change goes through `setQueryData()` and is not saved. Queued stock changes live in the outbox and show offline from there. Every successful query and every write that goes through `receive()` or `receiveProfile()` starts the week again (`speis.answered.<userId>`), also when the answer itself is not saved. A saved answer and its time share one transaction. When an account loads after more than a week without an answer, its records go. The device's clock decides only this age, never which answer is newer. Versions before this one kept one text per account (`speis.cache.<userId>`). The first launch takes it over. The next point says what happens when one appears later. When a connection returns, the queries on screen refresh whose last request failed without a refusal and that already show data. Invite, address and forwarding queries stay in memory. Logout clears the session across tabs, and a launch with a connection removes the records of every account that is not signed in. A cold start offline renders the last known stock, foods, and aliases.
- A text of an earlier version beside the records comes from a page of it that stayed open through the update, or from a rollback. Nothing on the device tells the two apart. Every device updates, so an update must not cost the household. The next launch deletes the text, and a household goes only when the text has a profile that does not list it. A text without a profile, which is what a page saves once its profile request has failed, takes nothing away. A text the app cannot read leaves no saved answers. A household joined since that page last asked is hidden until the next connection.
- Known limit: a launch without a connection can show the old list of a household that the person was removed from. Only that person sees it, on that device, as it was saved before the removal. One launch with a connection ends it. There are two ways into it:
  - A page of the version before that stays open through this update, and perhaps through later ones. Such a page did not reload, because it had opened before a service worker controlled it (a first visit or a forced reload), or was still starting when the update arrived. It goes on saving the text until it closes or reloads. The household shows if that page heard of the removal and then closed before saving it, saved again without a profile, or had its text replaced by another such page. Once every open page uses the new format, an older tab that saves an unrelated answer cannot bring the household back.
  - A rollback and the return. The household shows if the earlier version heard of the removal and then an older tab of it saved last, its requests failed, or it closed before saving what it heard.
- A change to the shape of a saved answer raises `VERSION` in `savedAnswers.ts`, unless every screen can read the old shape. Without that, a screen can crash on an old record before it asks the server, and a reload does not help.
- Whoever deploys again after rolling back past this change raises `VERSION` in `savedAnswers.ts`. The app then ignores everything saved before, and every device needs one launch with a connection. The old records are not erased at once: one goes when a new answer replaces it or the profile no longer lists its household, and all go at a sign-out. A page of the version before that is still open keeps saving a text the app cannot read, and each such text clears the new records again.
- The outbox is a list of commands in IndexedDB per account (`speis.outbox.<userId>`). The server compares the client’s `X-Speis-User` header with the authenticated user to prevent changes from being misattributed. A user action appends its command to the outbox and starts a flush. The cache keeps the server's `/stock` untouched. The screens show the server stock with every outbox command applied on top by `optimistic.ts`, which runs `apply.ts` and the server's shopping effects: an add takes the food off the list, and a food below its minimum goes on it for the difference (`countedUnits()` and `shortfall()` in `optimistic.ts`, the same rule as the server's; `shared/stock-cases.json` holds the cases both run).
- A flush sends batches to `/commands` in order for each household. Different households can flush concurrently. Each tab retries uncommitted changes in order against the latest IndexedDB record. A sender claims queued commands in a transaction before sending. A cancellation removes an unclaimed command in the same store. An active delivery requires a server undo. Web Locks serialize delivery per account and household and are released when the page closes. Without Web Locks a tab can reclaim abandoned work after 30 seconds. A flush runs after each action, on the `online` event, when the app becomes visible, and every 30 seconds while commands or storage failures remain. iOS has no Background Sync API, so the app cannot flush while closed.
- When the session expires, the queue waits for its owner to sign in again. A failed storage write shows a warning to keep the tab open. Legacy commands without an account ID remain in the old storage key and never replay automatically.
- After a batch, the app fetches `/stock` and, in one step, stores it and removes the batch from the outbox. The optimistic state therefore never shows a command twice or not at all. When the batch renamed a food, changed its pack size or its minimum, or created one, the app fetches `/foods` in the same step, so the food page never shows the old value in between. A `/stock` refetch waits for any running flush for that household. If a write starts during the read, the client discards the stale result and reads again after the write.
- When the server took a batch but the `/stock` fetch after it fails, for example because the connection dropped in between, the batch stays in the outbox marked `sent`. It keeps showing and is not sent again, and undo treats it as a command the server has. The next `/stock` fetch that succeeds, from the next flush or any refetch, removes it in the same step.
- Network errors and 5xx, 401, 403, 408 or 429 responses retain the batch. A 404 triggers an account check. An offline launch and all household queues share an outstanding identity request. Losing membership clears the affected household’s queue and queries. A malformed batch is split so a single invalid command can be isolated. A command the server refuses that way is dropped, and the person reads that it could not be saved.
- Undo removes a command that has never been sent. For an in-flight or acknowledged command, the phone queues `undo`. Its in-memory snapshot contains the rows that changed, as they stood immediately before that command, including earlier changes in the same batch. It also records the previous minimum for a stock check or a minimum change. A stock check always occupies one outbox entry and one undo. The server response replaces this projection on conflict.
- The tab bar shows a small marker while the outbox has commands, for example "2 Änderungen warten".
- Barcode aliases are cached, and pending `link_barcode` commands count, so a known package resolves offline. An unknown code offline shows the search.

A command id is generated once, when the user acts. A retry sends the same id, and the server answers `duplicate`. This permits retry after a crash once the edit has reached storage. A failed storage write leaves work in memory, so the tab must stay open until recovery.

Notification switches update one confirmed field at a time. A device records its push enrollment in `speis.pushDevice.v1` as one owner and endpoint pair. Missing, malformed and unowned legacy values require a fresh opt-in.

### Signing out

`useSignOut` first waits for the changes on their way (`saving`, at most 10 seconds), then asks about stock commands that are still unconfirmed, and then lets the server end the session (`ending`, at most 10 seconds). It knows of three kinds of change.

| Kind | On its way when it begins | Starts while `saving` | Starts while `ending` | After it has stopped |
| --- | --- | --- | --- | --- |
| Behind a toast (`Change`) | The toast ends, the change is sent, and signing out waits for it. Unless it is saved, the person stays signed in and reads which change it is and how it stands. | The same | Not sent and taken back: “Nicht gespeichert … Das Abmelden lief schon.” | Sent once its toast ends. One still on its way keeps its line in the message until it has ended. |
| `useServerChange` (settings and other changes without undo) | The same, without a toast | The same | The same. A form keeps what was typed. | Sent at once. One still on its way keeps its line. |
| Stock command (outbox) | Sent, and signing out waits. If the server refuses it, the person stays signed in and reads why. If it is still unconfirmed when the wait is over, the question asks. | The same | Not taken, so it is not on the screen: “Nicht gespeichert: Joghurt gegessen. Das Abmelden lief schon.” Those from before are still sent, in their order. | Nothing is discarded, and all of them are sent, in their order. |

- The question says what signing out does to stock commands: this device discards what the server has not received by then, and what has arrived stays saved. The phone cannot know which is which, because an answer can be lost. So nothing is discarded before the server has ended the session. Then `close` deletes this account's whole outbox on this device.
- If the answer to the sign-out is lost, nothing is discarded either. If the session turns out to be over, that is an expiry, and the queue waits for its owner to sign in again. A 401 during `ending` is not one: the answer to the sign-out decides (`sync.leaving()`).
- Every stock command enters through `sync.enqueue()` or `sync.undo()`, so only `sync` decides whether it is taken. While `ending`, a toast does not run its undo at all, because an undo can be a new command or a request as well (`toasts.undo()`), and `sync.undo()` turns down one that a page asks for. The person reads that it was not undone, and that the change stays if the server has it. A refusal reaches the toast and the sign-out through `sync.onResult()`, whether the server answered with a rejected result, refused the request, or the phone did not take the command.
- Known limit: another tab does not know that this one is signing out until it has. It goes on taking and sending commands. What it has not sent by then is discarded with the rest, which is why the question speaks of this device. A tab also sends only the commands it knows of. Those of a tab that was closed go out from the next page that loads, so they can arrive after later ones of a tab that stayed open.
- Changes that use none of the three paths answer on their own page, and signing out does not wait for them: the switch for adding eBons by themselves, undoing or hiding an imported eBon, saving a corrected eBon, deleting a food, invitations, the consent page of an assistant, and signing this phone up for notifications on Home and in the first visit. A new order of the places has no toast with undo, but signing out waits for it as for one. The app also reports two things by itself, and nobody hears of a failure: the reviewed lines of a receipt photo, for training, and that a booked check was opened.

### Recipes

Recipes travel through the outbox like stock commands. The cache keeps the server's `/recipes`, and `toRecipes` applies the pending `save_recipe` and `delete_recipe` commands on top, so a recipe written offline shows at once. The query refetches after each batch and on every mount.

`recipes/model.ts` matches recipes against the optimistic stock and builds the cook commands; none of this runs on the server. Cooking sends ordinary commands in one batch: `use_up` for Used up, `set_level` one step down for Some left, and for leftovers a `create_food` (when the household has no custom leftovers food with the recipe's name yet) and an `add` with `use_by`. The toast's undo sends `undo` for each of them except `create_food`, newest first.

`have/answer.ts` answers Do I have from the optimistic stock: no lot is No, a latest `last_confirmed_at` older than 21 days is Probably, anything else is Yes. The search ranks a food with exactly the typed name first, then foods in stock. The last three foods asked about live in `localStorage` per household.

### Scanner

The add screen calls `getUserMedia` with `facingMode: "environment"` when it opens and stops the stream when it closes. A `requestAnimationFrame` loop passes video frames to `BarcodeDetector.detect()` with the formats `ean_13`, `ean_8`, `upc_a`, and `upc_e`. The same code must be read in two frames in a row before the app accepts it. One frame can produce a wrong read. After a read, the phone vibrates where the browser supports it, and the scanner pauses until the confirmation closes.

### Languages

The language comes from `User.locale` after sign-in, and from `navigator.language` before sign-in. All strings live in `de.json` and `en.json`. A CI check fails if a key exists in one file but not in the other. The backend sends error codes such as `food_not_found`, and the frontend translates them. Food names come from the API with both languages, and the frontend picks one.

## Next features

How the features in [the design's Next features](design.md#next-features) are built.

### Receipts by email

Mail reaches the server through Cloudflare Email Routing on `EMAIL_INGEST_MAIL_DOMAIN`, a subdomain of a zone that Cloudflare already serves. A catch-all rule sends every address to an Email Worker of about twenty lines in `mail/worker.js`. The catch-all covers the whole zone, so the worker rejects mail for any other domain (those addresses keep bouncing) and mail over 5 MB, and posts the raw message to `POST /api/inbound/receipts` with `Authorization: Bearer <EMAIL_INGEST_SECRET>`, the recipient in `X-Speis-To`, and the envelope sender in `X-Speis-From`. The worker parses nothing; the backend does.

- `households` gains `receipt_address: str | None`, unique: `bon-` and 12 Crockford base32 characters (60 bits), made on first view of the Household screen. `POST .../receipt-address` replaces it.
- The inbound route compares the secret in constant time and answers `401` otherwise. An unknown address answers `204` and stores nothing, so the route does not tell which addresses exist.
- Only a member's mail gets in. Email Routing checks SPF, DKIM, and DMARC, rejects mail that fails the sender's DMARC policy, and prepends its results as the first `Authentication-Results` field, with the authserv-id `mx.cloudflare.net`. The route reads only that first field, since later ones came with the mail. It accepts the header `From` with `dmarc=pass`, or with `dkim=pass` and `header.d` equal to its domain, and the envelope sender with `spf=pass`. When one of those addresses, compared in lower case, is a member's `users.email`, the mail counts; otherwise it answers `204` and stores nothing, like an unknown address. A store therefore cannot send to the address, and a member forwards the eBon from the address they sign in with.
- An automatic forward keeps the store's header `From` and rewrites the envelope sender: Gmail makes it `anna+caf_=…@gmail.com`, and Microsoft's Sender Rewriting Scheme (Outlook.com, Hotmail, Microsoft 365) `anna+SRS=…@outlook.com`. With `spf=pass`, the route reads such an envelope as `anna@…`, since the service sends it only for that mailbox.
- Gmail and Yahoo mail the receipt address a link to confirm before they forward to it. A mail whose `From` Cloudflare vouches for, from `forwarding-noreply@google.com`, or from `yahoo-inc.com` or `no-reply@yahoo.com`, that names a member's address, becomes a row of `forwarding_confirmations`: `service`, `destination`, `requester`, `link` (the confirm link), `code` (Gmail's code from the subject), and `received_at`, one per member's address. The Household screen shows it with **Confirm in Gmail** and **Done**. Speis never opens the link itself, so only a member agrees to the forward. `GET /api/households/{id}/forwarding-confirmations` lists them and `DELETE .../{id}` removes one; the hourly loop deletes them after 14 days like waiting receipts. The Yahoo sender and link shape are a guess until a real mail confirms them. Address rotation and loss of the last matching authorization remove pending confirmations. Only requests for the current destination are visible.
- It parses the mail with `email.message_from_bytes(raw, policy=email.policy.default)`, takes at most three attachments that are `application/pdf` or end in `.pdf`, and reads them with `UPLOAD_PARSERS` (including unknown stores as `other`) — or concurrently through `Collector.collect_pdf(..., kind="email")` under one shared deadline when receipt collection is on. After parsing, the server locks the household and checks that the sender and receipt address are still authorized. If either changed, the message produces no waiting receipts. A PDF that fails validation or yields no receipt is dropped. A mail with no readable receipt stores nothing.
- The worker receives a uniform `204` response. The exception is a member's PDF that no worker process could begin to read: the route stores nothing from that mail and answers `503 receipt_reader_unavailable`. The mail worker then throws, and Cloudflare answers the sending server with a [temporary error, so that server can retry](https://developers.cloudflare.com/email-routing/email-workers/runtime-api/). The application logs a summary, safe rejection reasons and item counts. Sender addresses, envelope senders and authentication headers stay out of logs.
- Each receipt becomes a row of `waiting_receipts`: `id`, `household_id`, `store` (the key of the parser or model that read it, or `other`), `lines` (the `ReceiptLine`s as JSON, including prices), `missing` (the item or amount gap), `price_note` (an optional issue with prices), `total_cents` (the total it prints; null when none was read, and for a receipt that was already waiting when the column was added), `capture_id` (when collection kept `receipt.pdf` in R2), `upload_digest` and `content_digest` (nullable, see below), and `received_at`. The mail itself is never kept. The photo of a receipt that was read incompletely waits in `waiting_receipt_photos` (see [the photo of an incomplete receipt](#the-photo-of-an-incomplete-receipt)).
- Matching happens when someone opens it, not when it arrives, so links made in between count. Both use `match_receipt(db, household_id, parsed) -> Receipt`.
- `GET /api/households/{id}/receipts/waiting` lists `{id, store, received_at, lines: int}`. `GET .../receipts/waiting/{receipt_id}` answers a `Receipt` like `POST /receipts`. `DELETE .../receipts/waiting/{receipt_id}` throws it away.
- `POST /receipts?save=true` and `POST /receipts/photo?save=true` save a receipt with at least one line as a waiting receipt in the same request that reads it and answer it with `waiting_id`, so it survives a client that is gone before the answer. Without `save`, as older clients call them, nothing is saved. `keep_waiting()` in `receipts/waiting.py` takes the household's `waiting-receipts` advisory lock and returns the waiting receipt already there when `upload_digest` (SHA-256 of the uploaded bytes) matches, at any age, or `content_digest` (SHA-256 of store, lines, missing and any price note) matches one received within the last hour and the two have no different `total_cents`, so a retried upload or the same receipt twice makes one row. A waiting receipt without a total takes the total of the repeat. A retried upload whose digest is still waiting answers without reading again. Mail and the shortcut use the same function, and push only for a receipt that is new, so a delivery retried or a PDF attached twice announces nothing twice. The hidden `POST .../receipts/waiting` and `POST .../receipts/waiting/photo` stay for cached clients that still park a receipt.
- **Add** on a waiting receipt sends `take_receipt` `{id, receipt_id}` first in the batch, and every other command from that review names it in `receipt`. `take_receipt` deletes the row and is rejected `receipt_gone` when it is already gone. A command that names a take is applied only when that take was applied, checked against `events` like `after_undo`, so a retry is a duplicate, a second tab or member that took the receipt later gets every command rejected, and an offline add after someone threw the receipt away adds nothing. The take and its commands may arrive in separate batches. A take is undoable: its event keeps the row as it was, and undo puts it back with the same id, so **Undo** on the added toast returns the receipt to the list. The client keeps the take on each session entry, so a line edited or re-added after the add still names it.
- The logger `speis.receipts.waiting` writes one line per step, `Waiting receipt <step>`, with `waiting_receipt` (`saved`, `repeated`, `opened`, `added`, `thrown_away`, `gone`), `household_id`, `receipt_id`, and for saves `via` (`pdf`, `photo`, `mail`, `shortcut`, `park`) and `lines`. It never logs items, prices or the store.
- An hourly loop that starts with the app deletes waiting receipts older than 14 days. It needs no scheduled task, and each worker running it is harmless.
- Speis never answers a mail, so a forged sender cannot use it to send mail to someone else.

### iPhone shortcut (Apple Intelligence)

A member’s iPhone shortcut posts structured receipt JSON to `POST /api/inbound/{secret}/receipt`.

- **Personal token.** `GET /api/households/{id}/receipt-shortcut` returns `{url, icloud_url}`. The first request locks the caller’s membership and sets the nullable, unique `memberships.shortcut_token` to `sh-` plus 26 random Crockford base32 characters (130 bits). `POST` to the same route replaces only that member’s token. Removing the membership revokes it. The optional `SHORTCUT_ICLOUD_URL` supplies the installation link. Email forwarding uses a separate household address. Its `/receipt-address` route returns `404` when mail is disabled.
- **Authorization and limits.** The token authenticates the request without cookies or an Origin check. Malformed and unknown tokens return an empty `404` before the body is read. The body limit is 64 KiB. After parsing, the handler locks the household and checks the token again under a membership lock. A rotation or removal during parsing returns an empty `404`. The household lock serializes the count and insertion. At 30 receipts from any source still waiting from the last 24 hours, the shortcut returns `429`.
- **Localized responses.** Valid secrets receive JSON responses localized from `Accept-Language` (German when the primary tag starts with `de`, otherwise English): `201` with `{id, store, lines, message}`, `413` (`receipt_too_large`), `422` (`unreadable_receipt`), and `429` (`daily_limit_reached`). The `message` field lets the shortcut display a confirmation or error notification without extra logic.
- **Pure parsing.** `parse_shortcut_receipt()` in `receipts/shortcut.py` unwraps RTF (`text/rtf` from Apple Shortcuts' **Use Model** file output) and optional Markdown code fences, accepts both the readable dictionary format (`is_receipt`, `store`, `lines`, optional `total`) and the compact model format, normalizes store aliases, skips negative prices, keeps zero prices as unpriced items, filters deposits and empties via `bought()`, and delegates store-specific key and name rules to `model_read.answered_receipt()`. An optional `english` (or `search_name` / `translation`) field is stored on `ReceiptLine.search_name` as a catalog-matching fallback while keeping the original printed text as the display name and alias key. When `total` is provided and every line has a valid price, a positive shortfall becomes `AmountMissing`.
- **Storage and push.** Accepted receipts are inserted into `waiting_receipts` and push household members via `ReceiptArrived` in a `BackgroundTask` after the database transaction commits.

### Freezer age

- `lots` has `frozen_on: date | None`. It is not part of `LotKey`.
- `add` into a freezer sets it to today. `freeze` and `move` into a freezer set it to today, and between two freezers they keep it. `move` out of a freezer clears it. `set_expiry`, `set_variant` and `open` keep it. A merge keeps the earlier one.
- `apply` does not know the places. Its caller passes `into_freezer` (`intoFreezer` on the phone): the place an `add`, `move` or `freeze` puts food in is a freezer. The server reads the place's kind. The phone reads the household's places from its cache, and until it has them it leaves the day to the server.
- These rules are cases in `shared/stock-cases.json`, whose `freezers` lists the freezers, so `apply.py` and `apply.ts` change together.
- The migration sets `frozen_on` to the local day of `added_at` for lots that are already in a freezer.
- An undo restores the lot as its event stored it. An event from before this column has no day, so the lot comes back without one and shows its date alone.
- The reminder names food that has been frozen for over `freezer_after_months * 30` days (`FrozenLong` in `notifications/digest.py`, default 3 months). It has its own switch (`memberships.notify_freezer`, default true) and repeat cadence (`memberships.freezer_every_days`, 1..365, default 30, tracked via `memberships.frozen_nudged_on`). It waits for a scheduled slot with nothing expiring, leaves a 7-day buffer after a fridge check, and never fires within two days of a check anyone did. It names the longest frozen food, counts each food once, and links to `…/inventory?place=<the freezer of that food>`.
- `shelfOrder` in `ui/model.ts` sorts a shelf whose lots are all in a freezer by the oldest `frozen_on`, lots without a day last, and every other shelf by name.

### Shopping trips

How [the design's Shopping trips](design.md#shopping-trips) are built. The routes live in `stock/trips.py`.

- `PUT /api/households/{id}/shopping/trip` locks the household row, then upserts the caller's `shopping_trips` row with `ends_at` two hours from now. A row whose trip still runs keeps its `started_at`; an expired row starts again. `DELETE` removes the row and clears `claimed_by` on the caller's claims, which are all on unchecked entries. Both answer `204` and need the network; the phone shows the button as offline instead of queueing them. The phone sends `DELETE` on **Fertig** and on **Done unpacking** while the caller has a trip. Expired rows stay until that member's next trip and cost nothing, since every read filters on `ends_at`.
- Leaving a household deletes the member's trip through the foreign key to `memberships`.
- A trip that starts while no trip of the household runs opens a round. It clears every claim left from the last round, and when `trip_pushed_at` is null or 30 minutes old it sets `trip_pushed_at` and pushes every other member with `notify_trips`. The push uses `push_to_users` and `message_push` with `TripStarted(shopper)`, `tag` `trip:{household_id}`, and the URL `/h/{household_id}/shopping`, in a `BackgroundTask` after the session commits, like the receipt pushes. A second shopper or an extension pushes nobody.
- `shopping_claim` goes through the outbox, the optimistic layer (`claimed()` in `optimistic.ts`, the server's `_claimed()` in `stock/shopping.py`) and `run_commands`, like the other shopping commands. `ShoppingEntry.claimed_by` defaults to null so events stored before it still undo.
- The phone shows claims only while a trip runs. `useTrips(householdId, { live: true })` on the Shopping tab refetches `/stock` every 10 seconds while a trip runs and the tab is visible, and on focus, and refetches the household on mount so a member who just joined has a name.
- "Ask once" is `asksAboutTrip()` in `data/trip.ts`: checking an entry asks when the caller has no trip, the phone is online, the household has another member, and this phone has not said **Nein** for the household in two hours. The **Nein** is a timestamp in `localStorage` under `speis.tripAsk.{household_id}`, read and written in `try`/`catch`.
### Notification preferences

- **Deactivatability policy:** Every new server-initiated push category in Speis must ship with a persisted preference for each recipient, a settings UI switch under Household settings, and a test verifying delivery stops when disabled. Device-level OS push permission is separate. Expiry reminders (`notify_expiry`), fridge checks (`notify_check`), and shopping trips (`notify_trips`) have these controls today. Receipt arrivals (`ReceiptArrived`) and forwarding confirmations (`ForwardingRequested`) still need individual recipient controls as follow-up work.
- `GET /me` returns the effective `notify_expiry`, `notify_check`, and `notify_trips` flags for each household. `PATCH /households/{id}/membership` updates any of those flags (and `icon`) independently and returns the updated `Me`.
- Expiry reminders (`notify_expiry`) follow the main household unless the member changes the switch; returning the switch to its default clears the override. Fridge check reminders (`notify_check`) default to `true` for new memberships (while existing rows at migration preserved their prior effective expiry opt-in) and are toggled independently of `notify_expiry`.
- Both scheduled reminder types share `users.digest_times` in each household's time zone, and the sender claims each scheduled time under a row lock before sending the push. When both are enabled, expiry comes first, and a fridge check that is due for the same slot rides along in the same push as `Expiring.also` (or goes out as its own `Check` push with tag `check:{household_id}` when `combine_check_with_expiry` is off) and stamps `unsure_nudged_on`; turning off `notify_expiry` while keeping `notify_check` on still delivers fridge check pushes on the user's schedule, and turning off `notify_check` suppresses fridge checks without affecting expiry pushes.
- **Requested fridge check.** A member can ask for one fridge check reminder at any time within the next 7 days (or at their next daily reminder time). `POST /households/{id}/check-reminder` stores it in `memberships.check_remind_at` and returns the updated `Me`, whose household entry carries `check_remind_at`. A later request replaces the earlier one. Because the member asked for it explicitly, it works even when automatic weekly fridge checks (`notify_check`) are turned off, and turning `notify_check` off does not clear an already-booked reminder. Booking is refused with `check_reminder_paused` while all reminders are paused and with `check_reminder_no_phone` while no browser receives their pushes. `notifications/requested_checks.py` runs in the reminder loop before the scheduled reminders. It clears the column under the membership row lock before it pushes, so a crash loses the push and never repeats it. It then sends nothing when the reminder is three hours late, when the member is paused or without a phone, or when the smart fridge check would no longer ask about a lot with drift of 1 or more, for example because someone checked in the meantime. `smart_queue` in `stock/drift.py` mirrors the smart scope of `selectQueue` in `drift.ts`, and `shared/drift-cases.json` holds its cases for both sides. A sent reminder stamps `unsure_nudged_on`, so the weekly fridge check waits its week. When a scheduled expiry reminder is due for the member in the same run, both arrive as one push: the expiry text, then "Also: is Milk still there?", under the slot's tag, and `last_digest_slot` is claimed so the scheduled reminder does not follow. The push opens `/h/{id}/check`. On the phone, `add/afterShop.ts` decides what the card after a receipt shows. It offers the check only when a lot outside its own questions has drift of 1 or more, the same test the sender applies, so a reminder that can be booked is one that would be sent. What the receipt added is kept in memory per household for the day and never stored.
- **Bought again, from an automatic eBon.** `receive_ebon` returns an `Arrival` whose `replaced` names the food an older lot of which the purchases probably replaced, by `replaced_by` in `stock/drift.py`. That is the rule of `replaces` in the app's `overlap.ts`, and the `bought again:` cases in `shared/drift-cases.json` run against both, so the push never asks what the card on Eat soon does not show. `ReceiptArrived.replaced` carries the name in both languages, as one message goes to every member.

## Configuration

`config.py` reads every setting once at startup into a frozen msgspec struct. A missing or malformed variable stops the app before it accepts requests. In development, `mise.toml` sets every variable to a local value, and a git-ignored `.env` file overrides them.

| Variable | Example | Used for |
| --- | --- | --- |
| `DATABASE_URL` | `postgresql+asyncpg://speis:...@speis-db:5432/speis` | Database |
| `PUBLIC_URL` | `https://speis.jsorial.com` | Origin check, OAuth redirect URI, Open Food Facts user agent |
| `GOOGLE_CLIENT_ID` | | Sign-in |
| `GOOGLE_CLIENT_SECRET` | | Sign-in |
| `COOKIE_SECRET` | 32 random bytes, base64 | Signs the short-lived OAuth state cookie |
| `OFF_URL` | `https://world.openfoodfacts.org` (the default) | Open Food Facts server; tests point it at a stub |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | `uv run vapid --gen && uv run vapid --applicationServerKey` in `backend/` prints the public key; the private key is `private_key.pem` without its first and last line, on one line | Pushes: the daily reminder. Push is on when both are set. The VAPID subject is `PUBLIC_URL` |
| `EMAIL_INGEST_SECRET` | 32 random bytes, base64 | The Cloudflare Email Worker sends it with each receipt mail |
| `EMAIL_INGEST_MAIL_DOMAIN` | `bon.speis.jsorial.com` | The domain of the household receipt addresses |
| `SHORTCUT_ICLOUD_URL` | `https://www.icloud.com/shortcuts/...` | Optional iCloud link for the prebuilt **Bon an Speis** iOS shortcut; shows **Add to Shortcuts** in Household settings when set |
| `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | `https://<account id>.r2.cloudflarestorage.com`, `speis-belege`, and an R2 API token with write access to that bucket | [Receipt collection](#receipt-collection). Collection is on when all four are set |
| `RECEIPT_MODELS` | `gemini,haiku` or `haiku,ocr,gemini` (the default is empty) | The models that read each collected photo besides our OCR, in the order their reads answer the member. `ocr` places our OCR, last unless named. A model without its key is left out. Requires the R2 settings |
| `REDACT_RECEIPTS` | `true` (the default is `false`) | Blank each collected photo and its OCR text below the total before any model reads it or it is stored. Requires the R2 settings |
| `IDENTIFY_MODELS` | `gemini,haiku` (the default is empty, which is off) | The models asked about [what a receipt line is](#what-a-model-says-a-line-is), in order. A model without its key is left out. Does not need the R2 settings |
| `GEMINI_API_KEY` | | For `gemini` in `RECEIPT_MODELS` and `IDENTIFY_MODELS`. Without it, Gemini is not asked |
| `ANTHROPIC_API_KEY` | | For `haiku` in `RECEIPT_MODELS` and `IDENTIFY_MODELS`. Without it, Haiku is not asked |
| `ALEXA_SKILL_ID` | | Phase 2, rejects requests from other skills |

## Build and deployment

### Dockerfile

```dockerfile
FROM node:26-slim AS web
WORKDIR /web
RUN npm install --global pnpm@12
COPY frontend/package.json frontend/pnpm-lock.yaml frontend/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY frontend/ ./
RUN pnpm build

FROM ghcr.io/astral-sh/uv:python3.13-bookworm-slim
WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy
COPY backend/pyproject.toml backend/uv.lock ./
RUN uv sync --locked --no-dev --no-install-project
COPY backend/ ./
RUN uv sync --locked --no-dev
COPY --from=web /web/dist ./static
ENV PATH="/app/.venv/bin:$PATH" LITESTAR_APP=speis.app:create_app
EXPOSE 8000
HEALTHCHECK CMD python -c "import urllib.request; urllib.request.urlopen('http://localhost:8000/api/health')"
CMD ["sh", "-c", "alembic upgrade head && litestar speis sync-foods && litestar run --host 0.0.0.0 --port 8000"]
```

Node 25 and later no longer ship corepack, so the build stage installs pnpm with npm.

Litestar serves the built frontend from `./static`. `create_static_files_router(html_mode=True)` alone is not enough: it answers an unknown path with `404.html`, not `index.html`. So `/assets/` uses the static files router, and one catch-all `GET` handler serves every other file from `./static`, or `index.html` for any other path outside `/api`. Client routes then work after a reload, and an unknown `/api` path stays a `404`. Vite puts a content hash in every file name under `/assets/`, so those files get `Cache-Control: immutable`. Every other file gets `no-cache`, among them `index.html` and `sw.js`, so a new deploy reaches the phones. A `404` gets `no-store`. The service worker also fetches a precache file that failed once more with `cache: "reload"` (`pwa/refetch.ts`), because Workbox fetches hashed assets through the browser cache, which may still hold a `404` it kept before. Coolify deploys by rolling update, so for a moment the old container answers for the new build's assets with `404`, and Cloudflare would otherwise keep that `404` and tell browsers to keep it for four hours, failing the new service worker's install long after the deploy.

Both start commands are safe to repeat. Alembic skips migrations that already ran. `sync-foods` upserts. A crash during start therefore needs no cleanup.

### Coolify

The Coolify instance has one server (`localhost`) and two existing projects. Traefik serves the apps and gets certificates from Let's Encrypt. The domain `jsorial.com` uses Cloudflare DNS with the proxy turned on, like `eldeer-car.jsorial.com`. The GitHub repository `John98Zakaria/speis` is public.

The app runs at `https://speis.jsorial.com`. Before the first deploy, you add a proxied `speis` DNS record in Cloudflare, the same way as for `eldeer-car`.

1. Create the project `speis` with the environment `production`.
2. Create a standalone PostgreSQL 17 database in that project. It is reachable only on the internal Docker network.
3. Create an application from the repository with build pack `dockerfile`, port `8000`, the domain from `PUBLIC_URL`, and automatic deploys on push to `main`.
4. Set the variables from [Configuration](#configuration) in Coolify. Secrets never go into the repository.
5. Back up the database to Cloudflare R2:
   1. In Cloudflare, create an R2 bucket `speis-backups` and an R2 API token with **Object Read & Write** on that bucket only.
   2. In Coolify, add an S3 storage with the endpoint `https://<account-id>.r2.cloudflarestorage.com`, the region `auto`, the bucket `speis-backups`, and the token's access key and secret key. Enter the keys in the Coolify UI, not in a chat or the repository.
   3. Create a daily backup schedule for the `speis` database that uploads to this storage and keeps 30 backups.
   4. Restore one backup into a scratch database once, to prove that the backups work.

   The R2 free tier includes 10 GB of storage. A compressed dump of this database stays in the megabyte range, so 30 daily backups fit easily.
6. Set up receipt collection in Cloudflare R2:
   1. Create the buckets `speis-belege` for captures and `speis-belege-training` for the extended test set.
   2. Delete captures 90 days after upload: `npx wrangler r2 bucket lifecycle add speis-belege expire-raw-captures receipts/ --expire-days 90`. The training bucket gets no lifecycle rule.
   3. Create two R2 API tokens. The server's token has **Object Read & Write** on `speis-belege` only and goes into the `R2_*` settings in Coolify. The learning workflow's token has **Object Read & Write** on both buckets and goes into the `.env` of the one developer machine that works the capture queue, as `R2_LEARN_ACCESS_KEY_ID` and `R2_LEARN_SECRET_ACCESS_KEY`. Enter the keys in Coolify or `.env`, not in a chat or the repository.
7. Set both VAPID keys to enable reminders. Each app process checks every 15 minutes for scheduled times in the past three hours. No separate scheduled task is required.

### Continuous integration

GitHub Actions runs on every pull request:

- Backend: Ruff, Pyright, and pytest against a Postgres service container.
- Frontend: Biome, `tsc --noEmit`, Vitest, and `pnpm build`.
- Schema drift: CI runs `mise run gen-api` and fails if `openapi.json` or `schema.d.ts` changed. See [Keeping types in sync](#keeping-types-in-sync). A backend change that breaks the frontend types therefore fails in CI, not on a phone.
- Translation keys: CI fails if `de.json` and `en.json` have different keys.
- Shared stock cases: both test suites run `shared/stock-cases.json`.

## Testing

- Backend tests call the HTTP API with Litestar's `AsyncTestClient` against a real Postgres database. The test session runs the Alembic migrations down and up once, and each test starts with empty tables. Google's token endpoint and keys are mocked with `respx`, and the tests sign ID tokens with a local key. The tests check what a caller sees: the response and the stock after it. They do not check which SQL ran.
- The command tests cover every convergence rule. Each test sends commands in two different orders and checks that the stock ends the same.
- Every command is tested twice in a row, and the second call must return `duplicate` and change nothing.
- A migration test downgrades to the first migration, inserts a user, and upgrades, to prove the chain runs on an existing database.
- Frontend unit tests cover `apply.ts` through the shared cases, the optimistic shopping effects and undo, the mapping from API shapes to view models, the unpack session, and the expiry chips.
- One Playwright test (`mise run e2e`) runs the core loop against a real backend on its own disposable database, on automatically selected ports (8100 and 5174 when available): dev sign-in, add Milch from the grid, see it on the use soon list, tap the glass icon, find it on the shopping list, add it from the list chip on the add screen, undo, and add it offline and see it sync after reconnecting.
- Two Playwright tests cover recipes and Do I have: write a recipe from the search, see 2 of 3 at home, list the missing one, cook it from the Cook tonight card and find the leftovers on Eat soon; then ask for a food in stock, one that ran out, and one nobody confirmed for 25 days, and open a kind of food.
- Two Playwright tests drive the receipt scanner through Chromium's fake camera, which `e2e/camera.ts` feeds a drawn receipt on a dark table: the scanner outlines it, the shutter opens the corners, a corner moves with the arrow keys, and **Bon lesen** uploads one flat photo, which the server reads and names as no store's. Closing the scanner returns to the barcode camera.
- A Playwright test picks the photo of a torn REWE receipt from the gallery, drags the four corners onto the receipt, and checks that the uploaded image is the tall receipt, not the 4:3 photo, and that the server reads its one line.
- Unit tests for `findReceipt()` draw receipts with rows of thin strokes: white and grey eco paper on a dark table, eco paper on a lighter wooden one, a receipt that runs off the frame, and paper the colour of the table, which falls back to the print. One draws a pale stone table with pores and veins around white paper. One test uses a photo: a crumpled, torn receipt on pale travertine (`scanner/pale-stone-table.png`, 270 x 360, its print below the payment line shuffled within each 4 x 4 cell), whose corners are found within 8 px. Another, prepared the same way, is a restaurant receipt on a woven tablecloth (`scanner/woven-tablecloth.png`), found within 6 px.
- Two Playwright tests drive the scanner through Chromium's fake camera. `e2e/camera.ts` draws an EAN-13 code into a Y4M video that holds the package in view, which counts as one read each time the camera opens. A code the household linked before opens the sheet with its food at once. An unknown code asks for the food, and the next scan of the same code adds it without asking. The e2e backend points `OFF_URL` at a closed local port, so Open Food Facts is never called.

## Delivery order

Each step ends with something that runs and can be checked.

1. **Phase 0.** Repository skeleton, Dockerfile, Coolify app and database, Google sign-in, a scanner test page, and the PWA manifest. Check: sign in and scan inside the installed app on an iPhone and on an Android phone.
2. **Schema and households.** Migrations, `/api/me`, automatic main household, invites, the household switcher. Check: two Google accounts share one household.
3. **Foods.** `foods.yaml` with the starter set, `sync-foods`, search, the add grid. Check: "jogurt" finds Joghurt.
4. **Stock commands.** The command endpoint, `apply`, shared cases, the stock view, and the use soon list. Check: the convergence tests pass, and the core loop works online.
5. **Offline.** Outbox, persisted cache, and optimistic updates. Check: in flight mode, add three items and use up one, then reconnect, and the stock is correct on a second phone.
6. **Barcodes.** Resolve endpoint, Open Food Facts client, aliases, and the confirmation flow. Check: a second scan of the same package adds it without a question.
7. **Phase 2.** Push notifications, live updates, and Alexa, each as its own step. The shopping list moved into step 4 with the UI draft.
