---
name: learn-from-captures
description: >-
  Turn the receipt photos that collection keeps in the R2 bucket into fixes:
  pull them, triage what today's code still gets wrong, fix the largest group
  with add-store, add-receipt or the generic parser, promote the captures to
  the private extended test set, and delete them. Use when asked to learn from
  captures, work the capture queue, or improve receipt reading from real uploads.
---

# Learn from captures

With collection on, every photo upload lands in the receipts bucket as `receipts/<household>/<capture>/`: the images `1.jpg`, `2.jpg` …, `record.json` (`Capture` in `backend/src/speis/receipts/collect.py`, every read of the photo) and, once the member added the receipt, `review.json` (`Review`, what they kept). This skill finds the captures today's code still gets wrong, fixes the code, keeps each learned capture as a redacted receipt of the extended test set, and deletes the capture.

There are two tiers of test receipts:

- **The corpus** in `backend/tests/receipts/corpus/`: public, redacted by hand, one receipt per distinct failure. **add-receipt** adds to it.
- **The extended set** in the training bucket `speis-belege-training`: private, redacted automatically, unlinked from households, one receipt per learned capture. Nothing deletes from it.

Captures are personal data and the repository is public. They stay outside the repository, in `$SPEIS_CAPTURES` or `~/.local/share/speis/captures`, and the extended set in `$SPEIS_EVAL` or `~/.local/share/speis/eval`. Never copy either into the workspace, a test or a commit. In a PR, give counts, never receipt contents.

A bucket rule deletes each capture 90 days after upload. Work the queue at least monthly.

## 1. Set up once

The workflow has its own R2 token, with Object Read & Write on the receipts bucket and the training bucket. Put it in the root `.env`, which mise loads, as `R2_LEARN_ACCESS_KEY_ID` and `R2_LEARN_SECRET_ACCESS_KEY`, next to the app's `R2_ENDPOINT` and `R2_BUCKET`. `R2_TRAINING_BUCKET` defaults to `speis-belege-training`. A worktree has no `.env` of its own: copy or link the main checkout's. Never print the values or commit them.

## 2. Pull

```sh
mise run captures:pull
```

It runs `aws s3 sync` on `receipts/` only, which copies what is new and never deletes a local file. `mise run captures:pull-eval` copies the extended set, on a machine that lacks it.

## 3. Triage

From `backend/`, with the Compose database running (`mise run db`):

```sh
uv run python -m scripts.triage_captures
```

The script makes its own database with this checkout's migrations and catalog, replays today's parsers on the OCR text in each `record.json` and today's matching on each `review.json`, and prints a count per kind and store, largest first, then one tab-separated line per finding: kind, store, capture, row, detail. Add `--ocr` after a change to `receipts/photo.py`, so OCR reads the images again. A finding that a change fixed is gone on the next run.

The store is the chain the OCR text names first, header first, from `CHAINS` in the script; else the store today's parser reads; else the store the model read; else `other`. The models cannot name a chain Speis does not read: they answer `other` for Penny. The reference model is the one the member got, else the first with lines.

A receipt scanned more than once counts once. Two captures of one household are the same receipt when their images are byte-identical, or when they read the same store and the same rows (name, units, unit price), today's OCR read first, else the reference model's, with at least 2 rows. Triage keeps the capture with a review, else the first received, and reports each other one only as `duplicate`.

| Kind | What today's code gets wrong |
| --- | --- |
| `duplicate` | The same receipt as the capture the detail names. Nothing is wrong with the code. |
| `unreadable` | Neither OCR nor a model read any lines. |
| `new_chain` | A major chain that no photo parser reads, such as Penny or dm. |
| `generic_miss` | A shop that is no chain, and the generic parser rejects it or misses rows the reference model read. |
| `rows_missed` | A store with a parser, and the parser rejects it or misses rows the reference model read. |
| `wrong_first` | The member added a catalog food, matching suggests another first. |
| `missed_food` | The member added a catalog food, matching suggests none. |
| `false_food` | The member marked the row not food or left it without one, matching suggests a food. |
| `custom_food` | The member added a food the catalog lacks. |
| `units` | The member changed the units read. |

## 4. Fix the largest group

Take the largest (kind, store) group. Batch several captures of one store into one PR.

| Kind | Route |
| --- | --- |
| `new_chain` | The **add-store** skill, with the capture's images as the first receipt. Look at the photo first to confirm the chain: OCR can mangle the header. |
| `generic_miss` | Improve `backend/src/speis/receipts/generic.py` per add-receipt step 4: store-agnostic, and false accepts on `backend/tests/receipts/generic/not/` stay 0. Look at the photo first: a chain shop whose header OCR lost, or that prints only the merchant's name, takes its chain's route. |
| `rows_missed` | Fix that store's parser in `backend/src/speis/receipts/<store>.py` with the **add-receipt** skill. |
| `unreadable`, `wrong_first`, `missed_food`, `false_food`, `units` | The **add-receipt** skill. |
| `duplicate` | `uv run python -m scripts.forget_capture "$SPEIS_CAPTURES/<household>/<capture>" --unlearnable "duplicate of <household>/<kept capture>"`, then again with `--yes`. Nothing is promoted. |
| `custom_food` | A catalog gap: add the food to `backend/src/speis/foods/foods.yaml`, or a synonym to an existing one, with a regression case in `backend/tests/test_receipt_matching.py`. Prefer a new food or tag over a new category. |

With **add-receipt**, the capture folder is the source. The images are already JPEGs of at most 2000 px. With `"redacted": false` in `record.json` they still show the payment section and need redaction per add-receipt step 3. One receipt per distinct failure is enough for the corpus.

The review and the model reads are hints for ground truth, never ground truth. A member can add the wrong food, and a model can invent a row. Build ground truth from the photo per add-receipt step 2.

## 5. Promote each learned capture

For each capture of the group, from `backend/`:

```sh
uv run python -m scripts.promote_capture "$SPEIS_CAPTURES/<household>/<capture>" <store>
```

`<store>` is a photo parser's store or a chain from `CHAINS`. The script redacts the images as collection does unless the capture was redacted already, and refuses a photo it cannot cut below the total. It writes `$SPEIS_EVAL/<store>-<random>/` in the corpus's layout: the images, `expected.json` with today's read (the model's if today reads nothing) and `labels.tsv` with the member's added foods, `?` for the rest. Both files are drafts. Check every row, `missing` and every label against the photo per add-receipt step 2, and correct the files. Leave no `?`.

Then copy the checked folders to the training bucket:

```sh
mise run captures:push-eval
```

## 6. Evaluate the extended set

From `backend/`, before the fix (on `main`) and after it:

```sh
SPEIS_EXTENDED_CORPUS="${SPEIS_EVAL:-$HOME/.local/share/speis/eval}" \
  uv run pytest tests/test_corpus.py tests/test_receipt_matching.py -k extended
```

Each extended receipt must read as its `expected.json` says and give each food row its label as the first suggestion. Put the passed and failed counts before and after in the PR. CI never sets the variable.

## 7. Forget

Delete each capture once its receipt is in the training bucket:

```sh
uv run python -m scripts.forget_capture "$SPEIS_CAPTURES/<household>/<capture>"...
```

Without `--yes` it prints what it would delete. With `--yes` it checks that the training bucket has the receipt's `expected.json`, `labels.tsv` and every image, then deletes the capture from the receipts bucket and this machine and drops its line from `promoted.tsv`. A capture nothing can be learned from, such as a blurry photo, not a receipt or a duplicate, goes without promotion with `--unlearnable "<reason>"`. A forgotten capture drops out of the next triage.

## 8. Check the group is gone

Rerun the triage. The group you fixed must be gone, and no other group may have grown.
