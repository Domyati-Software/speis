# 07 · Performance with up to 30 family members

[Run the benchmarks](#run-the-benchmarks) · [Locust results](#shared-household-over-http)

## What serialization costs

For one add the new lock cost **0.38 ms at the median** in a controlled
comparison. With 30 people adding different foods the extra median was
0.40 ms and the p95 difference was 0.51 ms. Differences this small are
within typical variation here. Locking the entire household instead cost
82.82 ms at the median and 163.16 ms at p95 relative to the control.

When 30 people added to the **same existing lot**, the chosen lock added
49.41 ms at the median and 45.02 ms at p95. Writes to that food deliberately
queue. A batch that touches several foods blocks other writers in the
household through commit. The original in-process run took
2.51 seconds for 500 offline adds. With the new HTTP workload the other
29 writers waited about **2.9 seconds** for their own single adds during
a reconnect. This is the main cost to review in [#125](https://github.com/John98Zakaria/speis/issues/125).

These are two different meanings of serialization. The above measures
database coordination. Encoding a 500-command array to JSON took 0.049 ms
at the median on this machine. That microbenchmark excludes transmission,
server parsing and persistence.

## Shared household over HTTP

On December 14, 2026, the fixed Locust profile completed 3,807 HTTP requests
with no failures, including setup, warmups, expected validation errors
and checks. It verified 30 distinct accounts in one home. Across three
bursts on fresh keys it read back **90/90 units** for both stock and
shopping. The four-member quick run against `036918e` exited with a failure
and read back just **1/4** in both cases. The revised code retained 4/4.

Locust reports rounded response-time buckets. N counts only measured
requests for the named operation. Times are milliseconds over loopback
HTTP with one API process and local PostgreSQL.

| Operation | N | Median | p95 |
| --- | ---: | ---: | ---: |
| Single add, one writer | 60 | 10 | 17 |
| Different foods, 30 writers | 150 | 150 | 310 |
| Same existing lot, 30 writers | 120 | 230 | 370 |
| First lot insert, 30 writers | 90 | 250 | 390 |
| First list insert, 30 writers | 90 | 180 | 270 |
| Separate homes, 30 writers | 120 | 140 | 199 |
| Twenty-item receipts, 30 writers | 30 | 2,400 | 4,200 |
| Add then undo, 30 writers | 90 | 340 | 560 |
| Offline batch of 500, alone | 3 | 2,900 | 2,953 |
| Offline batch of 500 during reconnect | 3 | 2,800 | 2,900 |
| Single adds during the same reconnect | 87 | 2,900 | 3,000 |

Each reconnect wave starts one 500-command sync. The other 29 members
start one add each after a 50 ms delay. Their latencies exclude that delay.
Only three waves were run. The ordinary 30-writer case and reconnect
case measure user-visible request time, including connection pool waits.
They do not measure time inside PostgreSQL locks alone.

A separate 18-second mixed smoke test used all four existing personas,
30 users, 29 accepted invites and 794 completed requests with no failures.
It includes real PDF and OCR work. Receipt waves in the table submit
priced commands after recognition.

### Lock comparison over HTTP

The three `--controls` runs each completed 1,224 requests with zero
failures, including setup and warmups. Each cell gives Locust's p50 / p95
in milliseconds. The runs used fresh databases on the same host, in
column order. The table above comes from a separate full run.

| Workload | N per policy | Unlocked | Current | Whole household |
| --- | ---: | ---: | ---: | ---: |
| Single add | 60 | 9 / 10 | 9 / 13 | 9 / 10 |
| Different foods, 2 writers | 80 | 14 / 15 | 15 / 22 | 16 / 25 |
| Different foods, 4 writers | 96 | 23 / 27 | 24 / 26 | 27 / 42 |
| Different foods, 30 writers | 150 | 120 / 240 | 130 / 259 | 200 / 330 |
| Same existing lot, 30 writers | 120 | 160 / 280 | 210 / 330 | 210 / 330 |
| Separate homes, 30 writers | 120 | 120 / 180 | 140 / 190 | 130 / 188 |
| Twenty-item receipt, 1 writer | 8 | 130 / 130 | 130 / 140 | 130 / 135 |
| Twenty-item receipts, 2 writers | 10 | 240 / 280 | 250 / 280 | 250 / 260 |
| Twenty-item receipts, 30 writers | 30 | 2,100 / 3,800 | 2,200 / 4,000 | 2,200 / 3,800 |
| List adds, 30 different foods | 120 | 94 / 129 | 97 / 130 | 160 / 250 |
| Add then discard, 30 writers | 90 | 300 / 408 | 240 / 339 | 380 / 760 |

Same-lot writes cost about 50 ms more at both p50 and p95 in this run.
The 10 ms median difference for distinct foods was smaller than the 20 ms
shift in the independent-household control. Those independent requests
have no shared household lock. The data cannot isolate a small lock cost
from ordinary host variation or establish a speedup for discard.

## Original in-process measurements

The following two API tables preserve the initial review measurements.
They used an in-process ASGI client with real database transactions.
The integrated Locust workload uses TCP, signs users in through the API
and creates invitations. Compare runs using the same transport and host.

### Controlled comparison

All columns in this table use the revised implementation. Only the extra
command lock changes. The control still has normal PostgreSQL row locks
and foreign keys. The third column of timings shows the final policy.
Values are **median / p95 milliseconds per successful request**. N is
the number of timed requests per policy. The harness rotates policy order
between waves. Every timed request in this table succeeded.

| Operation | Concurrent | N | No extra lock | Whole household | Scoped |
| --- | ---: | ---: | ---: | ---: | ---: |
| Add different foods | 1 | 60 | 8.43 / 10.46 | 8.75 / 10.27 | 8.81 / 11.22 |
| Add different foods | 2 | 80 | 13.14 / 17.44 | 15.04 / 19.87 | 13.69 / 15.54 |
| Add different foods | 4 | 96 | 22.30 / 25.02 | 24.87 / 41.48 | 23.44 / 27.44 |
| Add different foods | 30 | 150 | 125.00 / 176.59 | 207.82 / 339.75 | 125.40 / 177.10 |
| Add same existing lot | 30 | 120 | 153.14 / 276.30 | 200.93 / 315.20 | 202.55 / 321.32 |
| Separate households | 30 | 120 | 123.06 / 173.59 | 125.65 / 230.50 | 132.00 / 185.07 |
| 20 priced adds | 1 | 8 | 120.13 / 123.94 | 120.74 / 127.25 | 121.26 / 128.61 |
| 20 priced adds | 2 | 10 | 182.29 / 251.83 | 179.93 / 250.92 | 184.00 / 251.96 |
| 20 priced adds | 30 | 30 | 1960.39 / 3687.09 | 2116.56 / 3809.72 | 2102.22 / 3854.81 |
| List add, distinct foods | 30 | 120 | 85.14 / 114.92 | 161.58 / 261.43 | 89.63 / 121.78 |
| Add then discard | 30 | 90 | 220.58 / 363.28 | 321.96 / 544.72 | 260.73 / 360.69 |

Thirty simultaneous receipts use the same twenty foods. The scoped policy
uses the whole-household lock for this case. Differences between those
two columns show ordinary run-to-run variation. There was only one timed
30-receipt wave per policy. Two receipts took about 184 ms at the median.
The 30-way p95 is about 3.85 seconds. These are command submissions after
recognition. No image upload, OCR or network delay is included.

### End-to-end API work inside the server process

This second comparison changes the entire implementation from `036918e`
to the revised tree. It includes routing, session cookies, membership
checks, PostgreSQL and transaction commit. It uses 30 different signed-in
accounts in one household. The separate-households control uses one home
per account. Independent requests in one wave start together. For owner
actions a single owner acts on the shared home. The removal run decreases
the family size one member at a time. Repeated role, order and trip calls
include idempotent requests.

Most importantly, the original code **stored 78 of 90 first lot additions
and 3 of 90 first list additions**. The first case had 12 HTTP 500s.
The list case had 72 HTTP 500s and 18 successful responses. A second
read found only three units across the three list entries. The revised
code had zero errors in these cases and stored 90 units in each. Timing
only the successful baseline responses biases those comparisons.

Each cell is median / p95 in milliseconds. N includes failed requests.
A status in a cell means no request met the successful operation criterion.
The normalized link handlers were rerun with the supplemental suite after
the last lock refinement. Their final measurements replace the earlier
ones in this table.

| Operation | Concurrent | N | Original | Revised |
| --- | ---: | ---: | ---: | ---: |
| Add different foods | 1 | 60 | 10.21 / 16.43 | 9.19 / 11.27 |
| Add different foods | 2 | 80 | 14.30 / 18.31 | 13.72 / 16.83 |
| Add different foods | 4 | 96 | 22.57 / 25.72 | 22.58 / 26.94 |
| Add different foods | 30 | 150 | 145.45 / 207.78 | 142.14 / 208.14 |
| Add same existing lot | 30 | 120 | 168.18 / 297.71 | 196.64 / 313.59 |
| First lot insert | 30 | 90 | 172.21 / 294.50 | 204.46 / 327.92 |
| First typed list insert | 30 | 90 | 77.04 / 115.25 | 156.12 / 253.53 |
| Separate households | 30 | 120 | 131.13 / 188.44 | 125.55 / 174.35 |
| 20 priced adds | 1 | 8 | 130.08 / 183.34 | 137.40 / 191.47 |
| 20 priced adds | 2 | 10 | 193.46 / 264.35 | 195.68 / 260.78 |
| 20 priced adds | 30 | 30 | 2150.62 / 4007.43 | 2181.91 / 3937.17 |
| List add, distinct foods | 30 | 120 | 101.09 / 183.67 | 95.28 / 179.64 |
| Change minimum | 30 | 90 | 80.65 / 106.41 | 91.60 / 127.90 |
| Missing lot | 30 | 90 | 67.07 / 84.77 | 74.38 / 98.71 |
| Create 80-character food | 1 | 25 | 400 | 6.45 / 13.73 |
| Add then undo | 30 | 90 | 210.00 / 299.56 | 336.10 / 561.89 |
| Create custom food | 30 | 90 | 89.56 / 156.65 | 89.22 / 112.92 |
| Save recipe | 30 | 90 | 90.02 / 127.73 | 83.69 / 112.62 |
| Add then discard | 30 | 90 | 228.43 / 331.59 | 213.90 / 311.55 |
| Read stock | 30 | 90 | 60.42 / 79.78 | 57.13 / 70.88 |
| Read waste | 30 | 90 | 98.22 / 194.56 | 105.62 / 204.82 |
| Read impact | 30 | 90 | 182.19 / 265.38 | 161.59 / 295.66 |
| Update location | 30 | 90 | 104.07 / 172.53 | 121.46 / 188.67 |
| Set member role | 1 | 25 | 3.40 / 5.13 | 5.70 / 6.92 |
| Set main household | 30 | 90 | 47.71 / 65.58 | 53.23 / 66.54 |
| Start or extend trip | 30 | 90 | 97.18 / 155.56 | 88.54 / 137.22 |
| End trip, repeat calls | 30 | 90 | 48.62 / 56.48 | 92.78 / 147.80 |
| Rename household | 1 | 25 | 5.30 / 6.97 | 5.51 / 9.12 |
| Order locations | 30 | 90 | 77.77 / 203.86 | 137.31 / 245.16 |
| Create location | 30 | 30 | 63.88 / 87.06 | 129.88 / 222.78 |
| Delete location | 30 | 30 | 74.01 / 100.17 | 150.02 / 238.27 |
| Remove member | 1 | 29 | 5.86 / 7.52 | 6.16 / 9.04 |
| Save receipt link | 30 | 90 | 77.50 / 108.09 | 90.11 / 121.65 |
| Forget missing link | 30 | 90 | 67.47 / 87.82 | 72.50 / 96.87 |
| Relink same barcode | 30 | 90 | 110.81 / 193.00 | 174.28 / 253.00 |
| Add then set list variant | 30 | 90 | 143.25 / 203.42 | 136.07 / 197.74 |
| Add, remove and restore | 1 | 20 | 17.79 / 21.62 | 19.85 / 24.51 |
| Blank household name | 1 | 20 | 5.28 / 6.23 | 400 |
| Rename food to 80 chars | 1 | 20 | 400 | 9.12 / 16.39 |
| Unknown food | 1 | 20 | 500 | rejected |
| Missing offset | 1 | 20 | 500 | rejected |
| 500 adds, one sync | 1 | 3 | 2696.21 / 2767.86 | 2505.06 / 2553.53 |

An 80-character food creation or rename used to fail body validation.
The revised API accepts it. Blank household names now return 400 in
1.43 ms median. Unknown food references and offset-free timestamps now
return a rejected command inside a successful batch response in 5.41
and 3.85 ms median respectively. The old requests failed with HTTP 500.
There were 20 attempts per invalid-input case.

Concurrent add-and-undo requests are a real regression. The p95 rose
from 300 to 562 ms. Undo can reach keys known only from the event, so
the service takes the exclusive lock. Thirty simultaneous trip ends,
location updates and same-barcode links also cost more. The first choice
to revisit is offline batch size. Don't relax same-key protection based
on the much faster failed insert paths.

## Client

The test starts with 300 lots, 60 list entries and 300 food records.
Preparation constructs queued commands and undo records. The original
used one snapshot for the whole batch. The new implementation advances
the state after each command. Apply measures projecting an existing
outbox over server stock, including the work done when dispatching a
second action before a render. The earlier unoptimized revision took
about 51 ms for 200 changes and was discarded.

Client values are median / p95 milliseconds. The two-household flush
includes an artificial 10 ms wait per send. Other flushes use zero-delay
requests. The sync tests use a real query client and stub IndexedDB.
Welcome and form measure React static rendering. Scanner sizes are the
long edge of a synthetic image in pixels. The receipt and basket cases
each construct commands for twenty items.

| Work | Original | Revised |
| --- | ---: | ---: |
| prepare 1 | 0.0447 / 0.0538 | 0.0291 / 0.0440 |
| prepare 20 | 0.8906 / 1.0374 | 0.3131 / 0.5197 |
| prepare 200 | 9.3404 / 9.8683 | 2.7638 / 4.2802 |
| prepare 500 | 22.2166 / 22.9776 | 6.9238 / 9.4116 |
| apply 20 | 0.7493 / 0.8105 | 0.0223 / 0.0239 |
| JSON encode 20 | 0.0025 / 0.0029 | 0.0025 / 0.0030 |
| apply 200 | 7.2247 / 7.5232 | 0.2594 / 0.3342 |
| JSON encode 200 | 0.0212 / 0.0234 | 0.0201 / 0.0229 |
| apply 500 | 17.2649 / 18.6723 | 0.7052 / 1.3222 |
| JSON encode 500 | 0.0474 / 0.0534 | 0.0488 / 0.0518 |
| restore receipt | 0.0033 / 0.0048 | 0.0024 / 0.0045 |
| unpack | 0.0026 / 0.0033 | 0.0036 / 0.0048 |
| large pack | 0.0025 / 0.0034 | 0.0040 / 0.0056 |
| edit receipt | 0.0018 / 0.0027 | 0.0028 / 0.0038 |
| basket 20 | 0.0161 / 0.0185 | 0.0177 / 0.0239 |
| receipt 20 | 0.0413 / 0.0583 | 0.0610 / 0.1339 |
| scanner 360 | 8.2364 / 8.8153 | 8.3090 / 11.1005 |
| scanner 1600 | 314.5990 / 387.0877 | 338.5899 / 428.4316 |
| welcome | 0.2817 / 0.6112 | 0.2745 / 0.6078 |
| form | 0.0256 / 0.0397 | 0.0259 / 0.0424 |
| flush 20 x 1 | 0.0172 / 0.0268 | 0.0186 / 0.0266 |
| flush 500 x 1 | 0.1474 / 0.1792 | 0.1077 / 0.1277 |
| flush 20 x 2 | 20.4652 / 21.5901 | 10.2195 / 10.3171 |

The new large-pack path emits two valid commands where the old path made
one invalid command. Basket, edit and receipt timings include command
construction and UUID creation. Receipt preparation increased by about
0.020 ms for twenty rows. The large synthetic scanner result increased by
24 ms in this comparison. Treat that as a potential regression to verify
on devices. The two runs used separate Node processes.

### Paired scanner follow-up

I loaded both detectors into one process, alternated execution order,
and compared every returned quad and method. All results matched for
these two synthetic images. Values below are median / p95 milliseconds,
after ten warm-up pairs for each image.

| Height | Pairs | Original | Revised | Median paired difference |
| --- | ---: | ---: | ---: | ---: |
| 360 pixels | 120 | 16.75 / 36.02 | 16.84 / 34.36 | −0.04 |
| 1,600 pixels | 40 | 670.66 / 970.09 | 671.59 / 1,229.89 | +15.99 |

The last column takes the median of the differences within each pair.
It can differ from subtracting the two separate medians. The host was
running other CPU-intensive tests during this run. Both versions ran
much slower than in the first comparison. The large-image median was
similar between versions, but the revised p95 was 27% higher. This is
an unresolved tail-latency signal. A rerun through `loadtest:client` with
the same baseline matched all 160 pairs and did not reproduce that
slowdown. At 1,600 pixels the p95 was 410 ms before and 400 ms after.
Repeat on target phones with captured camera frames before assigning
a change to the geometry code.

### Production build

Both builds used the same locked frontend dependencies. Sizes below are
bytes after compressing each file separately with gzip level 9 and summing.
The existing large-chunk warning remains. The raw entry bundle changed
from 660.68 kB to 660.03 kB. Aggregate asset size does not describe the
cost of one navigation.

| Assets | Original | Revised |
| --- | ---: | ---: |
| 54 JavaScript files | 349,358 | 349,296 |
| Scanner worker | 6,007 | 5,992 |
| Add route | 39,702 | 39,655 |
| Welcome route | 6,062 | 6,008 |
| CSS | 18,649 | 18,649 |

The original table used Python gzip. Running the integrated task with
Node gzip on the archived baseline and a fresh revised build gave
349,327 and 349,209 bytes respectively for all JavaScript files. The
compressor and the build ID both affect the byte count. Use the same
tool for both sides of any comparison.

## Run the benchmarks

Run from the root with mise and Docker installed. The original
[Locust personas](../../backend/loadtest/locustfile.py) and the
[fixed waves](../../backend/loadtest/household.py) share sign-in,
household invitation and command-result validation. The fixed profile
uses [these workloads](../../backend/loadtest/workloads.py). The
[local runner](../../backend/loadtest/local.py) binds an API to loopback
on a free port, uses a disposable database on the local Compose server
and drops it at exit. External barcode lookups and push are disabled.

```sh
mise run loadtest:household -- --quick --household-size 4
mise run loadtest:household -- --csv /tmp/speis-family
mise run loadtest:household -- --mixed --household-size 30 -u 30 -r 30 -t 30s
```

The fixed profile defaults to 30 and stops when the last wave finishes.
Use `--household-size 1` through `30` to change concurrency. Leave the
coordinator at one Locust user. The mixed profile uses ordinary Locust
user counts, spawn rate and duration. It defaults to 12 separate homes.
Incomplete groups have fewer members. The 30-member ceiling applies
only to the benchmark.

Read the named rows in `/tmp/speis-family_stats.csv`. Setup, warmups and
verification have separate labels. The aggregate includes all of them.
`_failures.csv` includes HTTP errors, unexpected rejections or duplicates,
missing or reordered results and incorrect saved quantities. A missing
food and a timestamp without an offset must return their specific
rejection reasons. The blank name case expects HTTP 400. A failed
verification or an interrupted fixed run returns a nonzero exit code.
Use `--quick` for correctness checks. It skips warmups and repeats.

### Compare write serialization

```sh
for policy in unlocked current coarse; do
  mise run loadtest:household -- --controls --policy "$policy" --csv "/tmp/speis-$policy"
done
```

Each invocation creates a new database. The controls select the same
subset of requests for each policy. `current` runs the application as
written. `unlocked` skips the extra command lock and `coarse` takes the
whole-household lock. Both overrides are restricted to the disposable
server with `--controls`. Ordinary database row locks still apply.
Repeat on an idle machine and rotate the run order for small differences.
The original in-process comparison alternated policies within one run.

To confirm the failure on the review baseline, run the current workloads
against an archived copy of the old API. This command deliberately
returns a failure for regressions in the older version.

```sh
mise run install:backend
mise run db
base=$(mktemp -d)
git archive 036918e backend/src | tar -x -C "$base"
(cd backend && PYTHONPATH="$base/backend/src" .venv/bin/python -m loadtest.local --quick --household-size 4)
```

### Client and build

```sh
SPEIS_BENCH_OUTPUT=/tmp/speis-client.json mise run loadtest:client
mise run loadtest:assets
```

The [client benchmark](../../frontend/loadtest/client.bench.tsx) prints a
table with sample counts, median and p95 in milliseconds. JSON export is
optional. The timings run separately from the ordinary Vitest suite.
The integrated run measured 0.0486 ms median and 0.0516 ms p95 over 100
samples for JSON encoding 500 commands. The sync mock now returns a
successful result per command. The fixtures include complete typed food,
stock and shopping records.
The [asset task](../../frontend/loadtest/assets.ts) builds the app and
measures each output file before summing its raw and gzip sizes.

For the optional paired scanner check, point the task at another
checkout’s detector. It alternates order and checks every output.

```sh
base=$(mktemp -d)
git archive 036918e frontend/src/scanner | tar -x -C "$base"
SPEIS_SCAN_BASELINE="$base/frontend/src/scanner/findReceipt.ts" mise run loadtest:client
```

These are local measurements on a shared host. They exclude real phone
hardware, disk-backed browser storage, production network latency, push,
long household histories and multiple API processes. Small changes and
tails from short runs are descriptive. No latency target was set.
