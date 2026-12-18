# Speis code review

## Verdict

The most serious defect was silent loss of shopping quantities under
concurrent use. The original implementation could acknowledge a change
that a second writer then replaced. The fix is in the working tree,
with regression tests and an authenticated 30-person benchmark.
The highest remaining risk is restoring an old snapshot over someone
else's later changes.

[Production decisions](PRODUCTION_DECISIONS.md) lists the choices to
review before rollout. [Performance results](07_performance.md) includes
the before/after tables, controls and reproducible commands. No changes
were deployed.

## Scope and method

I used `036918e` as the baseline. The starting repository had 520 tracked
files. The review covered the application, service worker, email worker,
database, shared rules, scripts, tests and build configuration. I used
an inventory of source files and functions to locate concentrated logic,
traced representative user actions through the layers, and ran the full
automated checks. The deepest manual review was on writes, undo,
synchronization and purchase entry. This was a subsystem review.
Generated declarations, migration history, catalog data and individual
receipt fixtures were checked through their consumers and tests. I did
not manually verify every line or every catalog value.

After integrating #119 and #124 the inventory contains 380 Python, TypeScript and JavaScript files
outside this review directory, including tests and generated files.
There are 70 modules under `backend/src` with 10,839 lines and 132
handwritten application files under `frontend/src` with 24,703 lines
after excluding tests, declarations and generated modules. Only a
historical migration and the generated API declarations exceed 1,000
lines in this inventory.

For these measurements I counted physical source lines, parsed Python
definitions with `ast` and TypeScript functions with the TypeScript parser.
File size helped select targets. The more important question was whether
the same transition had several owners.

## 1. Stock and list mutations needed a single source of truth

The former stock service handled event encoding, validation, price
history, restocking, corrections, shopping and undo. Splitting it reduced
the main file from 967 to 694 lines. More importantly the list writer
now persists and snapshots the same computed change. It no longer reads
a key a second time to decide what to delete.

A lock on an existing row did nothing for a first purchase. Under three
30-person bursts the original API stored only 78 of 90 first stock adds
and 3 of 90 first list increments. The final implementation retained all
90 in each test. The tests read the resulting quantities after the burst.

I kept ordered batch execution and savepoints. Writers addressing a
single food, recipe or link can proceed alongside independent changes.
Mixed batches, undo and structural changes take the household lock.
The whole-household control roughly doubled the p95 for a burst of
different foods in the in-process measurement.

[Stock, shopping and undo](01_stock_and_shopping.md) explains the locking
scope, identifiers, compatibility with existing payloads and remaining
work on price handling.

## 2. Undo depended on assumptions about what changed

The server used to record the absence of a missing lot or shopping entry
as a state to restore. Undoing that no-op could delete a later addition.
New events carry changed keys only. Restoring to a deleted location now
rejects that one undo and allows the rest of the batch to proceed.

On the phone, a batch used to give every action the same starting
snapshot. Undoing the second add could take the first away too. The new
path advances stock between commands. This also removes the duplicated
logic that attempted to predict every shopping entry an action might
touch.

This fixes the demonstrated no-op and batch cases. Stock checks and
minimum updates have conflict checks. Ordinary lot undo is still
order-dependent. A decision about conflict handling
is needed before changing saved-event semantics.

## 3. One failed household could stall another

A single global flush loop coupled independent households. Stale reads
could supersede newer state, and a pending refresh could put information
back after sign-out. The queue is now ordered per household with stale
read and session checks. Pending changes from another household continue
when one household loses its connection.

The next hard problem is durable storage. The current design still
replaces a shared IndexedDB value. A tab with an old copy can overwrite
another tab's changes. Rejected actions and discarded unsent work need
an explicit recovery experience.

[Offline queue and projections](02_offline_and_cache.md) covers the race
tests, storage boundary and snapshot implementation.

## 4. Purchase construction had drifted across entry points

Scanned purchases, pre-filled shopping baskets and receipt rows share
command creation. Large purchases split at whole packs, preserving the
number of packs removed from the list. Editing or restoring a receipt
row retains the receipt text and exact price. The purchase reducer fell
from 771 to 648 lines.

Long recipe names could create a recipe successfully and then fail when
saved as a food. Food names now accept 80 characters at the API boundary.
Location inputs use the server's 40-character limit. The welcome flow is
now five focused sections with shared page controls.

The add route still contains a 739-line component. Receipt import and
camera lifecycle should be separated next. The suggested boundary and
tests are in [purchases and UI](03_purchases_and_ui.md).

## 5. Membership checks have to survive competing updates

The service now serializes location set changes and membership decisions.
Member administration reloads the acting member's role after waiting.
A user belonging to several households also needs a consistent fallback
when one membership is removed. Trip start and end now coordinate with
claim changes.

The benchmark assumes at most thirty members. No cap was introduced.
Owner changes were timed from one owner, while location and trip actions
were also measured as 30-person bursts. The remaining invite and
revocation questions are in [households and access](04_households_and_access.md).

## 6. Scanner geometry can be tested independently

The scanner was the largest active module at 1,192 lines. It now delegates
outline fitting and hull construction to a separate geometry module.
Scoring rules and parser fixtures stayed unchanged. The more important
remaining challenge is finding the first stage at which each known bad
photo diverges from its printed receipt.

[Receipts and catalog](05_receipts_and_catalog.md) covers the geometry
split, OCR limitations, product matching and lookup cache.

## 7. Waste counts and price estimates need distinct evidence

Zero-unit discards no longer appear in the waste log or inflate the
ranking of wasted foods. Discards also refresh the phone's cached
report. Exact price handling has a separate open issue. The current
pack size can differ from the pack represented by a past receipt.

The email worker, notification loops and PWA have different rules for
retries and cached state. A duplicate delivery can enqueue a receipt
twice. A reminder can be lost after it is marked sent. These require
delivery and retention decisions. See [reporting and operations](06_reporting_and_operations.md).

## Performance findings

With identical application code, the new lock added 0.38 ms at the
median for one add and 0.40 ms for a burst of 30 different foods.
The latter is small relative to run-to-run variation. For 30 writers
adding to the same existing lot it added 49 ms. Thirty receipt batches
of twenty items reached 3.85 s at p95. A 500-add sync on one device
took 2.51 s. An add followed by undo was slower under contention.

The [shared-household Locust run](07_performance.md#shared-household-over-http)
also measured the effect of one reconnect on 29 other people. Their
single adds took 2.9 s at the median during a 500-command sync. Ordinary
concurrent adds took 150 ms. JSON encoding of 500 commands took 0.049 ms.

Client preparation for 200 changes fell from 9.34 to 2.76 ms. The
combined compressed JavaScript assets decreased by 62 bytes. The
existing entry chunk size warning remains. The paired large-image scanner
test showed a 27% slower p95 on a busy shared host. A second paired run
did not reproduce it. This still needs a device check. [Full timing tables](07_performance.md)
separate lock overhead from total changes and include client, scanner,
build and reporting measurements.

## Recommended sequence

1. Review the undo policy, offline batch duration and compatibility of
   IDs and longer names before rollout. Keep the concurrency tests.
2. Make rejected and unsent actions recoverable. Test account changes,
   concurrent tabs and crashes during acknowledgement.
3. Isolate receipt import and camera state in the add route. Preserve the
   browser flows while reducing the number of callbacks in one component.
4. Decide how to value mixed packs, deduplicate inbound mail and handle
   missed reminders. These decisions affect persisted records.
5. Turn the slowest representative cases into repeatable device and
   deployment measurements before setting latency targets.

## Verification before integrating #119 and #124

`mise run check` passed. It covered 1,052 backend tests, including the
48 corpus cases, 295 frontend tests, three build assertions and nine
tooling tests. Generated API and icon checks, type checking, lint and
parity of 1,014 translation keys passed. The working tree passed
`git diff --check`. The Locust UI regression test was added after the
full run started. All 15 focused benchmark tests, including that case,
passed together. The interactive page loaded with the household selector.

`mise run e2e -- --workers=4` completed with 109 reported passes.
There were 97 ordinary passes and 12 expected failures in the existing
receipt-photo suite. Those 12 OCR discrepancies remain open.

The review used local databases, controlled identities and synthetic
load. No production service, OAuth provider, mail delivery, live push
provider or physical phone was used for verification.
