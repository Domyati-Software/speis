# Review product and receipt matches

Run the review offline from the project root. It uses the bundled barcode file and
the public, labeled receipt corpus by default. No database or live product lookup is
needed. Use absolute paths because the task runs in `backend`.

```sh
mise run learn-products -- --output "$HOME/speis-reports"
```

Add any of these options to change the inputs.

| Option | File |
| --- | --- |
| `--barcodes PATH` | A gzipped CSV from `build_retail_barcode_index.py` |
| `--titles kaufland=PATH` | A JSON object such as `{"K-Classic":["Chicken Nuggets"]}`. Repeat for more sources. |
| `--titles spar=PATH` | A JSONL file with one product per line, such as `{"brand":"SPAR","title":"Milch"}` |
| `--lines PATH` | A tab-separated file with headers `store`, `printed` and optionally `expected`. Replaces the public corpus. |

Use the store key from the receipt parser. For a known line, put a catalog food key
in `expected`, separate acceptable alternatives with `|`, or use `none` for a negative.
Leave the field blank for a new label. The learner searches before it checks the answer.
Use only public or invented lines for shared reports. Keep private data outside the
repository. The command replaces reports of the same name after a successful run.
Import TSV fields as text to preserve barcode zeros and avoid interpreting names as formulas.

## Decide what needs fixing

1. Read `summary.tsv` and inspect individual rows in `products.tsv`. Barcode rows use the
   German resolver without household history. A blank store denotes a barcode. A store
   title uses direct receipt rules. A title without a rule might still match by fuzzy search.
2. Sort `unresolved_names.tsv` by missing count and store count. Check that the product
   means the same thing across stores. A frequent word like “Classic” can name many foods.
3. Use `unmapped_tags.tsv` to find tags with no direct food mapping. Look at
   `conflicts.tsv` when the product name and the barcode resolver disagree. Check
   whether a broad category won or a more precise tag supplied missing information.
4. Read `receipt_candidates.tsv` for the retrieved products, category votes and reasons
   for abstaining. A proposal requires category and title support. Competing predictions
   and screened products veto it. An incorrect suggestion remains visible for review.
5. Inspect `abbreviation_pairs.tsv` for possible expansions from correctly predicted,
   labeled examples. A unique word in those products might still have other meanings.
   At Kaufland, `MÜ` can mean Müller before Doppeldecker. Avoid expanding it everywhere.
6. Check `shortened.tsv` for collisions. The simulation uppercases each name, shortens
   words of seven or more letters to five letters and a dot, then clips at 18 characters.
   It compares direct receipt rules on the full and shortened names. Barcode titles use
   the first listed brand and a generic till. A collision means different full-name
   predictions share a shortened label. A question mark means no direct prediction.
   This measures sensitivity to shortening. It cannot measure accuracy on unseen receipts.

For a shared rule, verify the product and add a store-specific example and a nearby
counterexample in `backend/tests/test_receipt_matching.py`. Keep the printed receipt
key intact. Add a narrow rewrite in `backend/src/speis/foods/till.py` or correct the
catalog entry when even the full name fails. Run `mise run db` and then
`mise run test:focus tests/test_receipt_matching.py tests/test_barcodes.py`.
Use fresh receipts or products held out from rule development to check generalization.
Generated files never change live matching.

## Review new imports

The barcode import command runs the gap check before publishing. The brand builder
runs it after processing `--titles` or `--rewe`. These checks produce the first five
reports under `backend/data/product-review/barcodes` or `backend/data/product-review/brands`.
Both commands accept `--report-dir PATH`. The brand builder infers the store key from
each JSON filename and uses the active `retail_brands.tsv` for review even when
`--output` writes a candidate table elsewhere.

For just those reports without importing, run
`uv run python -m scripts.catalog_gaps --output "$HOME/speis-gaps"` from `backend`.
It accepts the same barcode and title options as the full review.
