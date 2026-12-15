---
name: learn-from-captures
description: >-
  Turn the receipt photos that collection keeps in the R2 bucket into fixes:
  pull them, triage what today's code still gets wrong, and fix the largest
  group with add-receipt or add-store. Use when asked to learn from captures,
  work the capture queue, or improve receipt reading from real uploads.
---

# Learn from captures

With collection on, every photo upload lands in the R2 bucket as `receipts/<household>/<capture>/`: the images `1.jpg`, `2.jpg` …, `record.json` (`Capture` in `backend/src/speis/receipts/collect.py`, every read of the photo) and, once the member added the receipt, `review.json` (`Review`, what they kept). This skill pulls them, finds the ones today's code still gets wrong, and feeds them to **add-receipt** or **add-store**.

Captures are personal data and the repository is public. They stay in a folder outside the repository, `$SPEIS_CAPTURES` or `~/.local/share/speis/captures`. Never copy a capture into the workspace, a test or a commit, and never paste receipt contents into a PR, issue or chat outside this machine. Only a capture redacted and added through **add-receipt** enters the corpus.

## 1. Set up once

`captures:pull` reads the bucket with the app's own `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` from the root `.env`, which mise loads. A worktree has no `.env` of its own: copy or link the main checkout's. Never print the values or commit them.

## 2. Pull

```sh
mise run captures:pull
```

It runs `aws s3 sync`, which copies only what is new and never deletes a local file.

## 3. Triage

From `backend/`, with the Compose database running (`mise run db`):

```sh
uv run python -m scripts.triage_captures
```

The script makes its own database with this checkout's migrations and catalog, replays today's parsers on the OCR text in each `record.json` and today's matching on each `review.json`, and prints a count per kind and store, largest first, then one tab-separated line per finding: kind, store, capture, row, detail. Add `--ocr` after a change to `receipts/photo.py`, so OCR reads the images again. A finding that a change fixed is gone on the next run.

| Kind | What today's code gets wrong |
| --- | --- |
| `unreadable` | Neither OCR nor a model read any lines. |
| `new_store` | OCR text parses as no receipt, but a model read rows. |
| `rows_missed` | OCR misses rows the reference model read: the model the member got, else the first with lines. |
| `wrong_first` | The member added a catalog food, matching suggests another first. |
| `missed_food` | The member added a catalog food, matching suggests none. |
| `false_food` | The member marked the row not food or left it without one, matching suggests a food. |
| `custom_food` | The member added a food the catalog lacks. |
| `units` | The member changed the units read. |

## 4. Fix the largest group

Take the largest (kind, store) group. Batch several captures of one store into one PR.

- `new_store` → the **add-store** skill, with the capture's images as the first receipt.
- `rows_missed`, `unreadable`, `wrong_first`, `missed_food`, `false_food`, `units` → the **add-receipt** skill, with the capture folder as the source. The images are already JPEGs of at most 2000 px. With `"redacted": false` in `record.json` they still show the payment section and need redaction per add-receipt step 3. One receipt per distinct failure is enough for the corpus.
- `custom_food` → a catalog gap. Add the food to `backend/src/speis/foods/foods.yaml`, or a synonym to an existing one, with a regression case in `backend/tests/test_receipt_matching.py`. Prefer a new food or tag over a new category.

The review and the model reads are hints for ground truth, never ground truth. A member can add the wrong food, and a model can invent a row. Build ground truth from the photo per add-receipt step 2.

A capture nothing can be learned from, such as a blurry photo or not a receipt, gets a one-line `skip` file in its folder with the reason. Triage leaves it out and counts it.

## 5. Check the group is gone

Rerun the triage. The group you fixed must be gone, and no other group may have grown.
