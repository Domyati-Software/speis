# 02 · Offline queue, projections and cache

## Requests can finish out of order

The previous global flush loop in `frontend/src/data/sync.ts` let one
household's failed refresh stall another. A read already in flight could
also overwrite a newer write, and a response from a signed-out session
could repopulate the cache. Four regression cases failed on the original
sync module, including a stale waste report after discard.

Each household now has one ordered drain, and independent households can
progress concurrently. A refresh captures the session and the household's
write revision. After a later write starts, an older read waits for the
drain and fetches again. Signing out clears the active queues and changes
the session marker. Old completions cannot remove a new drain. A fifth
test explicitly holds a previous account's request open during a new send.
Batch acknowledgement uses entry identity to avoid removing a new item
with the same ID. A successful send followed by a failed read keeps its
`sent` marker. The retry path can refresh without resending.

The two-household check with a simulated 10 ms send per household took
20.47 ms before and 10.22 ms after. IndexedDB was stubbed. In particular
this says nothing about multi-tab write ordering on real devices.

## Derive snapshots from the transition

The old `queries.ts` captured a render-time stock reference and mapped
every command in a batch over that one snapshot. With two adds to an
empty lot, undo of the second could remove both locally. `useCommands` now
reads the cached base and pending commands at dispatch. `prepareBatch`
advances that state in order and records actual changed rows at each step.
The client no longer predicts a separate list of all keys a command might
touch. A zero-unit operation cannot trigger an optimistic restock.

The first working revision allocated two key maps and a union for each
change. The final implementation uses unchanged object identities to find
the few keys that need saving. This requires immutable updates and unique
keys. `apply.ts` copies the array once and searches the few keys needed by
one command. At 300 lots this is much cheaper than rebuilding a map of all
lot IDs on every iteration. The projection starts with the cached catalog
and advances the minimum and pack size in command order. A snapshot of
the previous minimum includes earlier changes in the outbox or batch. See [client timings](07_performance.md).

## Remaining durability problem

The outbox and persisted query cache still have separate IndexedDB writes.
A crash between them can leave stale visible data until a refetch. Two
tabs can replace each other's whole outbox, and a storage write failure
is swallowed. Session guards cover in-process responses only. Before
changing persistence, decide what sign-out should do with unsent work.
One approach is an account-scoped store keyed by household and command
ID with explicit enqueue order. Acknowledge one set of keys in a single
transaction. Test offline reload, tab races, quota failure and switching
accounts before migrating an existing outbox.

```sh
mise run test:frontend src/data/sync.test.ts src/data/optimistic.test.ts src/data/apply.test.ts
wc -l frontend/src/data/{sync,queries,apply,optimistic}.ts
```

These four modules total 1,785 lines. The large remaining boundary is
the 735-line query module. Group selectors and invalidations
by server resource. A discard affects history, stock, impact and waste.
One test should assert the whole set to prevent future report drift.
