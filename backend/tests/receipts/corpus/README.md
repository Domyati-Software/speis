# Receipt corpus

Every real receipt that Speis reads, one folder each, named `<store>-<name>`. `tests/test_corpus.py` reads each one and checks that it gives exactly the rows and the completeness in its `expected.json`, so a rule change for one store that breaks another receipt fails there.

A folder holds either:

- `receipt.txt`: a PDF's text as `pypdf` extracts it, cut after the total. The test reads it with the PDF parsers.
- `1.jpg`, `2.jpg` …: a photo or the screenshots of one receipt, in upload order. The test sends them through the photo route, so OCR, stitching and the photo parsers all run.

And `expected.json`, with one row per line:

```json
{
  "rows": [
    {"text": "ALDI 317329", "name": "MEERSALZSCHINKEN", "units": 1},
    {"text": null, "name": "BELEG WURST/SCHINKEN", "units": 1}
  ],
  "missing": {"type": "items_missing", "count": 1}
}
```

`missing` is null, `items_missing` with a `count`, or `amount_missing` with `cents`.

A photo so blurry that OCR spells its names differently from one read to the next ends its name in `-blurry`, such as `dm-blurry`. One of creased paper, whose folds do the same, ends in `-creased`. With its header painted out, its names need only read alike.

## Adding a receipt

The repository is public. A receipt prints card numbers, terminal IDs and a TSE signature under the items, so:

- For a photo, crop it or paint it over below the items first. The script copies images exactly as they are.
- A PDF never goes in. The script writes its text up to the total line and checks that the cut text gives the same rows, or it refuses.

From `backend/`:

```sh
uv run python scripts/add_receipt.py aldi-cut-at-banner ~/Downloads/bon.jpg
uv run python scripts/add_receipt.py edeka-d 1.png 2.png 3.png
uv run python scripts/add_receipt.py rewe-weekend ~/Downloads/eBon.pdf
```

The script writes `expected.json` from what Speis reads today and prints the rows. Check each row against the original. If a row is wrong, fix the parser and run the script again. Then [label each purchase and verify its first food suggestion](../README.md).

When a rule changes on purpose, give the name without files to read the folder again and rewrite its `expected.json`. Then check the diff:

```sh
uv run python scripts/add_receipt.py kaufland-2
```

## Running

The OCR cases carry the `ocr` marker and take about 2 s per image. CI runs them with the rest.

```sh
uv run pytest tests/test_corpus.py            # everything
uv run pytest tests/test_corpus.py -m ocr     # only the images
uv run pytest -m "not ocr"                    # everything except OCR
```
