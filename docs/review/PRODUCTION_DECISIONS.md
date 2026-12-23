# Production decisions for owner review

Each decision links to its GitHub issue. No production rollout, data repair
or schema migration was performed. The 30-person assumption is a benchmark
input. Nothing in this patch limits how many people can join a household.

## Security follow-up after the review

The implementation now covers several decisions recorded below. The original measurements and issue links describe the reviewed revision. No live issue status or deployment was changed.

- **#126** The server rejects stale undo with `stock_changed` for conflicting lots, shopping rows, prices, links and minimum quantities. Existing event history stays intact.
- **#128** Each account has a separate queue. Tabs retry failed writes in order and coordinate cancellation and delivery using IndexedDB. Sign-out asks before discarding unsent work. The app warns users when it cannot save a pending edit locally. There is still no durable recovery screen for rejected commands.
- **#130** Mail and push diagnostics omit sensitive sender, authentication and endpoint information. Mail parsing finishes before taking the household lock. Provider delivery guarantees and historical log retention remain operational decisions.
- **#132** Household writes recheck access after taking their lock. Concurrent invitations used by the same person for one household consume one code. An incoming receipt or forwarding request requires current authorization at storage time.

### Rolling out the changes

1. Sync pending edits on existing devices before updating. Older commands have no author ID and stay in their original storage. The new client cannot replay them under a new login.
2. Apply Alembic revisions `b37c4a71d286` and `d643f3ca09ab` before serving the new API. The container runs migrations on startup. Schedule the upgrade when event writes can pause while PostgreSQL builds the undo index.
3. Request new forwarding confirmations for any pending requests made before the upgrade. Devices without a complete push enrollment need a fresh opt-in.

The review measured the cost of the undo index on PostgreSQL 17. With 10,000 unrelated shopping events, median check times fell from 100.5–107.5 ms to 0.81–1.14 ms. On a temporary copy of the table, the median time to insert 1,000 synthetic events rose from 6.43 ms to 21.11 ms. These local measurements isolate the database operations. Production results will depend on how often the same records change.

## Before rollout

### 1. Accept the coordination cost or change batch size · [#125](https://github.com/John98Zakaria/speis/issues/125)

**Implemented locally.** Keep per-food locking for stock, habits and list
changes. It protected all 90 simultaneous first purchases and 90 list
increments. Different foods took 125 ms median at 30 concurrent writers.
Everyone on one existing lot took 203 ms. Mixed batches and undo still
take the whole household. A single offline batch of 500 adds took 2.51 s,
and 30 simultaneous 20-line receipts took 3.85 s at p95 in the controlled
run. In a separate Locust test, the other 29 members’ single adds took
2.9 seconds at the median during a 500-command reconnect, compared with
150 ms for 30 ordinary concurrent adds. [Full measurements and caveats](07_performance.md).

**Decision.** Is that wait acceptable for offline recovery? I recommend
keeping the scoped locks and existing transaction boundary initially.
Measure lock waits, batch sizes, timeouts, retries and rejected commands
under real usage. If large queues dominate, separate independent actions
on the phone while keeping a receipt and its prerequisites together.
Choosing a lower limit changes atomicity and increases round trips. No
such limit was changed.

### 2. Decide how undo should treat newer work · [#126](https://github.com/John98Zakaria/speis/issues/126)

**Still open.** No-op lot and list events now leave empty snapshots.
Stock checks and minimum changes already detect conflicting edits. For
other commands, real changes still restore old values. If one person adds milk, another adds to that
same lot and the first person undoes their purchase, the later purchase
can also disappear. Older saved events can include the former empty-key
snapshots. No history was rewritten.

I recommend rejecting a conflicting undo with an explanation and a
refresh. An alternative is an inverse adjustment for purely additive
changes. That requires decisions about partial packs, mixed prices,
reassigned lots and undo chains. Version the new behavior and test it
against stored events from older builds.

### 3. Confirm compatibility of IDs, names and command validation · [#127](https://github.com/John98Zakaria/speis/issues/127)

**Implemented locally.** New shopping rows have server-generated IDs.
The first-party UI addresses them by food/variant or text. Check any
external consumer that assumes an entry ID equals its creating command
ID. Custom food creation and rename accept 80 characters to match recipe
names. Manual new-product entry stays at 60. Decide whether to align
that screen too. Blank household and location names are rejected and a
timestamp needs an offset. An undo requiring a deleted location returns
`cannot_undo`. Zero-unit discards stay in history and leave the waste log.

**Deployment order.** Deploy the compatible API before phones start
sending longer names. An older API can reject a whole request at schema
validation. Keeping the old API during a rollback has the same risk.
Decide whether a lot above 999 units should support one large removal or
several commands with a group undo. The patch splits additions by whole
packs. Some removal actions still send the entire merged quantity.

### 4. Decide what to do with unsent work on shared devices · [#128](https://github.com/John98Zakaria/speis/issues/128)

**Still open.** A stale in-process refresh can no longer repopulate the
cache after sign-out. The saved outbox is still shared by browser tabs,
and sign-out clears unsent commands. Rejections are logged without a
durable recovery screen. Choose between warning before discard and
retaining a private per-account queue. I recommend a pending-work warning,
explicit failed-item feedback and an account-scoped transactional queue.
Test multiple tabs and account changes before migrating stored commands.

## Product and operations follow-up

### 5. Define historical price accuracy · [#129](https://github.com/John98Zakaria/speis/issues/129)

A new pack size can change the value attributed to remaining pieces from
a previous purchase. Decide whether to snapshot the original pack size
and how to handle lots merged from different packs. I recommend treating
mixed lots as estimates unless purchase-level evidence survives.

### 6. Choose delivery guarantees and log retention · [#130](https://github.com/John98Zakaria/speis/issues/130)

A duplicate inbound message opens the waiting receipt it already made, since
waiting receipts are matched by upload and content digest. A reminder
claimed just before a worker crash can be missed. Decide whether duplicate
suppression or retry matters more for each channel. Review retention and
redaction of mail sender fields, authentication diagnostics and full push
endpoints. Confirm first-mail processing cannot stall interactive writes
for too long. No provider settings or retention policies changed.

### 7. Set the release standard for photos and devices · [#131](https://github.com/John98Zakaria/speis/issues/131)

Twelve printed-receipt examples are already marked as expected failures.
Choose which stores and images must pass for release. No fixture was
weakened. The paired 1,600-pixel scanner run had similar medians but a
27% higher p95 on a busy shared host. Recheck that tail on target phones
with real frames before setting the camera performance budget.

### 8. Clarify simultaneous access changes · [#132](https://github.com/John98Zakaria/speis/issues/132)

Decide whether removing someone must cancel their previously authorized
requests. The patch rechecks roles for member administration after waiting
for the household lock. It leaves the general request-entry policy intact.
Also define whether two different invites accepted by the same person
should consume one code or both. Add a concurrent redemption test for the
chosen policy.
