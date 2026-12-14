# Receipt test data

Each [corpus folder](corpus/README.md) records the rows Speis must read from one receipt. The [matching tests](../test_receipt_matching.py) then check what a household with no saved choices sees for those rows.

For every new receipt, check each product against the original and add any new names to `labels.tsv`. Use the exact `row.name`, a tab and the correct key from `foods.yaml`. Separate equally valid keys with `|` and use `none` only for confirmed non-food purchases.

Run the following from `backend/`, replacing the folder name as needed.

```sh
uv run pytest -q 'tests/test_receipt_matching.py::test_every_receipt_item_matches[billa-ybbs]'
```

The test discovers every corpus folder. Each food needs a correct first suggestion and non-food products must have no food suggestion. A missing label, an ambiguous `?`, or a category hint fails this check. The separate aggregate benchmark excludes `?` from its scores.

`legacy_gaps.tsv` records unresolved rows from older receipts by folder and name. Remove rows as you resolve them. Never add new exceptions, even when a new receipt repeats an old name.
