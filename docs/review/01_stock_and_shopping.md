# 01 · Stock, shopping and undo

## The missing-row race lost real purchases

`backend/src/speis/stock/service.py` locked only the lots returned by a query.
Two phones adding a new variety could both read an empty result. The first
insert then committed and the second violated the uniqueness constraint.
Shopping was worse. Its write helper read the entry again and could replace
a more recent entry using an amount computed from the previous read.

Three bursts of 30 first additions produced 12 HTTP 500s and 78 stored
units for stock. For new typed list entries the old API returned 72 errors
and 18 successes but stored just **3** units. The new path committed all
90 units in each test. The benchmark checked the resulting quantities with
a separate stock read after each burst. See [measurements](07_performance.md).

The final design keeps one request transaction and a savepoint per valid
command. The request first takes either a shared household lock and a
transaction-scoped advisory lock for one resource, or an exclusive household
row lock. A food's lots, habits and list variants share one resource. An
exact purchase can consume a generic list item, and changing a minimum
reads all lots, so a lock on just the variety would be insufficient.
Recipe IDs and normalized link keys are independent resources. Typed list
entries share a resource because the database defines their case folding.
A hash collision between resource keys would cause extra waiting.

Undo and food reassignment discover keys from saved state. They use the
exclusive path, as do batches spanning multiple resources and category
creation. This avoids acquiring a series of locks in phone-dependent order.
When adding a command, review `_resource` alongside `_handle`. The default
is exclusive. Even the shared path can wait behind an exclusive request.
Use the [decision log](PRODUCTION_DECISIONS.md) before changing batch size.

## Separate ownership of effects

The 967-line service at the review baseline mixed dispatch, persistence,
corrections, shopping rules and wire types for history. The integration
with #119 and #124 keeps the new stock checks and custom food migration.
The service now has 694 lines. `state.py` owns the snapshots, `storage.py`
persists the changes, `shopping.py` handles matching, restocking and
restoration, and `links.py` owns link keys and repairs.
The combined size grew. The specific simplification is that shopping takes
one before/after pair per key and uses it for both persistence and undo.
There is no second selection of the same keys during a write. Add also
reuses the locked habit for prediction and learning.

Previously a missing lot or absent list item could produce a snapshot
saying the key used to be empty. Undo would delete a later purchase.
The service now saves changed keys only, including for a forgotten link.
Existing event JSON stays readable. A deleted location makes a restore
return `cannot_undo` inside the savepoint. Other commands can still commit.
Stock checks and minimum changes reject undo across conflicting later
writes. Older snapshots and other kinds of undo remain a separate issue.

Custom food IDs are globally unique although command IDs are scoped to
each household. A collision now rejects only that creation. New list rows
use server-generated IDs, including when a variant changes keys. The UI
uses the food/variant or normalized text for identity. Review compatibility
with external consumers of the opaque ID. Stale food references and missing
timestamp offsets now yield command-level results.

## Verification and next boundary

The focused tests reproduced both insert races and three undo failures
against the starting code. The revised tests also cover stale custom IDs,
naive timestamps and ID reuse across households. Shared stock cases still
exercise both implementations of the pure lot rules.

```sh
mise run test:focus tests/test_stock_writes.py tests/test_stock_cases.py tests/test_stock.py tests/test_corrections.py tests/test_trips.py
git show 036918e:backend/src/speis/stock/service.py | wc -l
wc -l backend/src/speis/stock/{service,state,storage,links,shopping}.py
```

The remaining 101-line `_lot_command` still coordinates pricing and habit
learning. A next split should have one function derive lot changes and a
second record price changes from those same pairs. Preserve the existing
mixed-price merge cases and replay historical payloads before moving them.
