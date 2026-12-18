# 06 · Reporting, delivery and operations

## Waste and monetary impact

Two offline members can discard the last unit. The second command records
zero affected units. The waste query in `backend/src/speis/stock/routes.py`
counted both events when assembling entries and ranking frequently wasted
foods. The query now excludes zero-unit discards. The client also
invalidates cached waste totals after a stock write. A test exercises each
side. The history still records the second event.

The 652-line routes file includes a 201-line impact handler. The UI's
`ImpactPage` spans 413 lines. Both monthly grouping and food ranking are
hard to compare when mixed into endpoint and UI code. A good next step is
to extract a pure monthly series builder. Feed it a fixed set of events
including a zero discard, an undone event, a month boundary in the
household timezone and an item with an estimated price. Keep the query's
timezone conversion and the command-time price snapshot explicit.

`stock/impact.py` uses the food's pack size at consumption time when
converting pieces into priced packs. A purchase of six pieces followed
by a switch to twelve can therefore change the value assigned to those
six. The event then freezes that computed value. Preserving a purchase's
original pack size would need a rule for mixed lots and existing data.
That choice is [open](PRODUCTION_DECISIONS.md).

## Mail and notifications

The 29-line email worker checks the destination domain and a 5 MiB limit
before forwarding raw mail to the API. In `receipts/inbound.py` the
140-line `_take_mail` combines sender checks, forwarding confirmations,
PDF extraction, persistence and notification planning. It updates the
first-arrival marker before PDF processing. On a first delivery that row
can remain locked while a slow PDF is parsed. The new stock write locks
can consequently wait for first mail. No actual provider or mail/stock
contention was part of the command benchmark.

Separate the verified message from the extracted receipt candidates.
Keep the final persistence step short. Before introducing a uniqueness
constraint decide whether repeated deliveries represent duplicates or
intentional resubmissions. The worker throws for an unsuccessful API
response and the ingestion code creates a new waiting receipt per decoded
attachment. A repeated delivery can queue the same receipt twice.

`notifications/reminders.py` explicitly claims the day before sending.
A process exit between commit and delivery loses the reminder.
`notifications/push.py` awaits each subscription in turn. The 30-member
limit gives no upper bound on the number of registered devices. Choose
delivery guarantees and a per-provider concurrency limit before changing
this behavior. The failed push logs include endpoints. Some dropped mail
diagnostics include sender and authentication fields. Review retention
and redaction before enabling broad access to these logs.

## Build, migrations and offline updates

The worker in `frontend/src/pwa/sw.ts` immediately activates a new build.
That makes historical IndexedDB entries and old event payloads part of
the compatibility contract. The generated schema and the long historical
migration are excluded from runtime decomposition. Rewriting either by
hand would weaken reproducibility. The development test harness allocates
disposable databases on the shared PostgreSQL instance.

I inspected the CI scope selector, mise tasks, container entrypoint,
migration history, model constraints and the generated API contract.
CI separates browser runs from normal checks. No deployed environment,
rolling upgrade, external delivery or backup restoration was tested.

```sh
mise run test:focus tests/test_waste.py tests/test_impact.py tests/test_notifications.py tests/test_receipt_mail.py tests/test_migrations.py
mise run check
mise run e2e -- --workers=4
```
