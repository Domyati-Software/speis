# 05 · Scanner, receipts, catalog and barcodes

## Separate geometry from recognition

The 1,192-line `frontend/src/scanner/findReceipt.ts` mixed candidate
generation with polygon fitting. The remaining 924 lines own image
sampling and candidate selection. `outline.ts` owns the 272 lines of
geometry including the hull used by the fitting paths. The detector
still returns the same quad shape. No scoring weights, OCR engine,
parser fixtures or expected failures were changed.

The synthetic scanner run covers two image sizes and checks that both
produce a quadrilateral. It does not measure optical recognition. The
large image took longer in the first comparison. See the
[performance results](07_performance.md). Keep the geometry tests and
printed receipt cases separate. A plausible outline can still omit text,
and a correct quad can still produce wrong item names or totals.

On the backend `receipts/photo.py` owns orientation, close reads and
line grouping. Store parsers, the generic fallback and matching turn
transcripts into choices. Change one stage with a recorded input and
expected output from its own boundary. A detector change should keep the
corner tests intact. A store-specific parsing rule belongs beside its
store fixtures. Generalizing a rule based on one photograph can degrade
the other stores.

## The expected failures matter

Playwright uses `test.fail(wrong !== undefined, wrong)` in
`frontend/e2e/receipt-photos.spec.ts`. Twelve photographs are marked this
way. A successful test command means those known differences still match
their expected failure status. The gated corpus and photo geometry tests
are a separate check. For a future OCR pass, group those twelve examples
by the first incorrect stage and remove a marker only after comparing
its printed lines, quantities and totals with the new result.

## Catalog and lookup

`foods/product_names.py` is the largest active Python module at 727 lines.
Its 78-line `_food_from_tokens` combines several precedence rules. Pin
ambiguous names, expected food and the winning rule in fixtures. Then
separate token extraction from the ordered match decisions. A single
table of synonyms would discard important precedence.

`barcodes/off.py` maintains a process-local 10,000-entry cache for ten
minutes with a three-second lookup timeout. Results are not shared across
workers. Measure concurrent misses before introducing a shared cache. The
catalog sync upserts foods and prices and rebuilds terms. Repeating that
work at startup is a different cost from interactive lookup. Neither
lookup behavior nor startup policy changed in this review.

```sh
mise run test:frontend src/scanner/findReceipt.test.ts src/scanner/quad.test.ts src/add/photo.test.ts
mise run test:focus tests/test_corpus.py tests/test_photo_geometry.py tests/test_receipt_matching.py
mise run test:focus tests/test_barcodes.py tests/test_catalog.py tests/test_{brand,drink,store_label,austrian_food,austrian_brand}_matching.py
mise run e2e receipt-photos.spec.ts
```

External product availability, actual phone camera exposure and household
mail delivery were outside the local runs.
