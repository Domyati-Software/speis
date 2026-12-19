# Receipts of stores without rules of their own

Hand-written texts, not real receipts, for the rules in `speis/receipts/generic.py`. `tests/test_generic.py` checks them, and `scripts/generic_receipts.py` prints how those rules alone read these and the real corpus.

- `receipts/<store>/`: a receipt laid out the way that store prints it, as `receipt.txt` with the rows it must give in `expected.json`, like the corpus.
- `not/*.txt`: text with amounts that is no receipt. The rules must refuse each.

## Trailing OCR noise experiment

From `backend/`, run `uv run python -m scripts.evaluate_generic`. Add
`--ocr-dir /tmp/receipt-lines` to inspect the local OCR text. Each input goes directly
through `parse_generic`. The PDF set comprises five generic texts and thirteen extracted
real receipts. The photo set comprises the sharp rendered Lidl receipt and fourteen
real corpus receipts. Both sets use the same nine negatives, rendered as images for photo FAR.

Baseline parser revision `6b4243c` and the trailing-noise change gave the following results.
Item counts use merged receipt rows, matched one-to-one by uppercased, whitespace-normalized
name. Rejected receipts contribute their expected rows to recall.

| Metric | PDF before | PDF after | Photo before | Photo after |
|---|---:|---:|---:|---:|
| Accepted | 16/18 (88.9%) | 16/18 (88.9%) | 6/15 (40.0%) | 7/15 (46.7%) |
| Negative fixtures accepted | 0/9 | 0/9 | 0/9 | 0/9 |
| Item precision | 300/302 (99.3%) | 300/302 (99.3%) | 57/57 (100%) | 57/90 (63.3%) |
| Item recall | 300/318 (94.3%) | 300/318 (94.3%) | 57/178 (32.0%) | 57/178 (32.0%) |
| Exact units among matches | 300/300 | 300/300 | 57/57 | 57/57 |
| Image latency, median | — | — | 973 ms | 958 ms |
| Image latency, p95 | — | — | 1,698 ms | 1,846 ms |

Timing covers local image decoding, orientation and OCR for each of the 25 valid images.
Each run includes one cold engine start. The p95 is the nearest-rank percentile. The valid
photo OCR texts were identical across runs. Recognizing the stray token in `1,19 A  ctrl`
reconciled one additional receipt. All 33 merged names on that receipt include a six-digit
article number that the expected names omit.

Of the eight remaining photo rejections:

- Five had no matching total line. Three transcripts ended near the payment banner, one read
  `Sum  e  31.97`, and one put `SUMME  EUR` on a separate line from the amount.
- Two had a matching total and no exact suffix sum. A sideways receipt read
  `SPAGHETTI NO.12  5,  38  B`. The other receipt was short by 129 cents, the same gap
  recorded in its expected fixture.
- One had a matching total and just one priced row. Its 299 cents already matched the total,
  but the generic parser requires at least two prices.

## Geometry-aware photo experiment

Using the trailing-noise parser above, deskewing the two sides of a creased receipt paired
`SUMME  EUR  2,99` and `FLAMMKUCHENB.  2,99 B` on their respective rows. The flattened
receipt still has only one priced item. On the sideways receipt, joining touching decimal
boxes recovered `SPAGHETTI NO.12  5,38  B`, but several other price boxes span multiple
rows and their text cannot supply the missing prices. These were the only two valid photo
transcripts that changed.

| Metric | PDF before | PDF after | Photo before | Photo after |
|---|---:|---:|---:|---:|
| Accepted | 16/18 | 16/18 | 7/15 | 7/15 |
| Negative fixtures accepted | 0/9 | 0/9 | 0/9 | 0/9 |
| Item precision | 300/302 | 300/302 | 57/90 | 57/90 |
| Item recall | 300/318 | 300/318 | 57/178 | 57/178 |
| Item F1 | 96.77% | 96.77% | 42.54% | 42.54% |
| Exact units among matches | 300/300 | 300/300 | 57/57 | 57/57 |
| Image latency, median | — | — | 958 ms | 988 ms |
| Image latency, p95 | — | — | 1,846 ms | 1,727 ms |

The updated harness times OCR and reconstruction for each of the 25 valid images.
The prior timing covered decoding, orientation and OCR. In the new run the OCR-only median
was 987.7 ms and the reconstruction median was 0.11 ms.

The acceptance, recall and F1 targets were missed. Four photos still lacked a matching total
(three transcripts ended at the payment banner, one read `Sum  e  31.97`). Two had fewer than
two priced items. Two failed exact reconciliation (the sideways photo and the screenshot
receipt with a documented 129-cent gap). Joining the recognized boxes `Sum` and `e` would
produce `Sume`, so intra-word label recovery was left out.
