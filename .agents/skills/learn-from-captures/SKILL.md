---
name: learn-from-captures
description: >-
  Turn the receipt photos that collection keeps in the R2 bucket into fixes:
  pull them, triage what today's code still gets wrong, fix the largest group
  with text-only tests, keep each learned capture as an approved receipt of the
  private extended test set, and delete it. Use when asked to learn from
  captures, work the capture queue, or improve receipt reading from real uploads.
---

# Learn from captures

With collection on, every photo upload lands in the receipts bucket as `receipts/<household>/<capture>/`: the images `1.jpg`, `2.jpg` …, `record.json` (`Capture` in `backend/src/speis/receipts/collect.py`, every read of the photo) and, once the member added the receipt, `review.json` (`Review`, what they kept). This skill finds the captures today's code still gets wrong, fixes the code, keeps each learned capture as a redacted receipt of the extended test set, and deletes the capture.

There are two tiers of test receipts:

- **The corpus** in `backend/tests/receipts/corpus/`: public, the maintainers' own receipts, redacted by hand, one per distinct failure. **add-receipt** adds to it.
- **The extended set** in the training bucket `speis-belege-training`: private, one approved receipt per learned capture, unlinked from households. Nothing deletes from it.

Captures are other households' purchases and the repository is public. **A capture never enters the repository, not even redacted**: no image, OCR text, receipt layout or review goes into the workspace, a test, a commit or a PR. A fix learned from a capture gets its public regression test as text only:

- a parser test on the OCR lines it needs: item lines only, with no header, total or payment line;
- a row name and its label in `backend/tests/receipts/labels.tsv`, asserted in `backend/tests/test_receipt_matching.py`;
- a case in `backend/tests/test_generic.py`;
- or a synthetic receipt.

The full receipt lives only in the extended set. In a PR, give counts, never receipt contents.

Captures stay in `${SPEIS_CAPTURES:-$HOME/.local/share/speis/captures}` and the extended set in `${SPEIS_EVAL:-$HOME/.local/share/speis/eval}`, both outside the repository. The scripts refuse an extended set that overlaps the captures or lies inside the repository.

One machine works the queue. Only it has `promoted.tsv`, which says which capture became which receipt, so a second machine would promote the same capture again.

A bucket rule deletes each capture 90 days after upload. Work the queue at least monthly.

## 1. Set up once

The workflow has its own R2 token, with Object Read & Write on the receipts bucket and the training bucket. Put it in the root `.env`, which mise loads, as `R2_LEARN_ACCESS_KEY_ID` and `R2_LEARN_SECRET_ACCESS_KEY`, next to the app's `R2_ENDPOINT` and `R2_BUCKET`. `R2_TRAINING_BUCKET` defaults to `speis-belege-training`. A worktree has no `.env` of its own: copy or link the main checkout's. Never print the values or commit them.

The commands below run from `backend/` and use these two variables:

```sh
captures="${SPEIS_CAPTURES:-$HOME/.local/share/speis/captures}"
eval_set="${SPEIS_EVAL:-$HOME/.local/share/speis/eval}"
```

## 2. Pull

```sh
mise run captures:pull
```

It runs `aws s3 sync` on `receipts/` only, which copies what is new and never deletes a local file. It prints only errors, so no capture key reaches the terminal log.

## 3. Triage

With the Compose database running (`mise run db`):

```sh
uv run python -m scripts.triage_captures --details
```

The script makes its own database with this checkout's migrations and catalog, replays today's parsers on the OCR text in each `record.json` and today's matching on each `review.json`, and prints a count per kind and store, largest first. With `--details` it also writes `$captures/triage.tsv`, readable only by you, with one tab-separated line per finding: kind, store, capture, row, detail. Read the lines from that file; never paste them into a PR or a chat. Add `--ocr` after a change to `receipts/photo.py`, so OCR reads the images again. A finding that a change fixed is gone on the next run.

The store is the chain that the receipt's header names, from `CHAINS` in `backend/scripts/captures.py`. The header is the lines before the first priced row, so a brand among the items names no chain. Without a chain, the store is the one today's parser reads, else the one the model read, else `other`. The models cannot name a chain Speis does not read: they answer `other` for Penny. The reference model is the one the member got, else the first with lines.

A receipt scanned more than once counts once. Two captures of one household are the same receipt when their images are byte-identical, or when they read the same store and the same rows (name, units, unit price), today's OCR read first, else the reference model's, with at least 2 rows. Triage keeps the capture with a review, else the first received, and reports each other one only as `duplicate`.

| Kind | What today's code gets wrong |
| --- | --- |
| `duplicate` | The same receipt as the capture the detail names. Nothing is wrong with the code. |
| `unreadable` | Neither OCR nor a model read any lines. |
| `new_chain` | A major chain Speis does not read, such as Penny or dm, even when only OCR read the photo. |
| `photo_parser_missing` | A store Speis reads in uploads or mail but not in photos, such as Kaufland. |
| `generic_miss` | A shop that is no chain, and the generic parser rejects it or misses rows the reference model read. |
| `rows_missed` | A store with a photo parser, and the parser rejects it or misses rows the reference model read. |
| `wrong_first` | The member added a catalog food, matching suggests another first. |
| `missed_food` | The member added a catalog food, matching suggests none. |
| `false_food` | The member marked the row not food or left it without one, matching suggests a food. |
| `custom_food` | The member added a food the catalog lacks. |
| `units` | The member kept other units than today's read of the same row gives. When today's read has no row of the same text, the detail says so. |

## 4. Fix the largest group on a branch

Take the largest (kind, store) group and keep its captures in `group.txt`, since the next triage rewrites `triage.tsv`:

```sh
awk -F'\t' '$1 == "rows_missed" && $2 == "rewe" {print $3}' "$captures/triage.tsv" | sort -u > "$captures/group.txt"
```

Batch several captures of one store into one branch and PR. Look at each capture's images where they are, in `$captures`, to build ground truth per add-receipt step 2. The review and the model reads are hints, never ground truth: a member can add the wrong food, and a model can invent a row.

| Kind | Route |
| --- | --- |
| `new_chain` | The **add-store** skill. Look at the photo first to confirm the chain: OCR can mangle the header. |
| `photo_parser_missing` | Add a photo parser to the store's existing module: `parse_<store>_photo` registered in `PHOTO_PARSERS`, headerless recognition per add-store step 1.4, and a text test in `backend/tests/test_<store>.py`. Then add photos to the store's input types in `frontend/src/add/ReceiptStores.tsx` and the copy per add-store step 3. Its brands and logo exist already. |
| `generic_miss` | Improve `backend/src/speis/receipts/generic.py` per add-receipt step 4: store-agnostic, and false accepts on `backend/tests/receipts/generic/not/` stay 0. Look at the photo first: a chain shop whose header OCR lost, or that prints only the merchant's name, takes its chain's route. |
| `rows_missed`, `units` | Fix that store's parser in `backend/src/speis/receipts/<store>.py` per add-receipt step 4. |
| `unreadable` | Fix OCR in `backend/src/speis/receipts/photo.py` with a synthetic receipt drawn in a test, else forget the capture as unlearnable. |
| `wrong_first`, `missed_food`, `false_food` | Fix matching per add-receipt step 6. |
| `custom_food` | A catalog gap: add the food to `backend/src/speis/foods/foods.yaml`, or a synonym to an existing one, with a regression case in `backend/tests/test_receipt_matching.py`. Prefer a new food or tag over a new category. |
| `duplicate` | Forget it as unlearnable, as below. Nothing is promoted. |

Of **add-receipt**, steps 2 (ground truth), 4 (parsers) and 6 (matching) apply. Of **add-store**, the parser, the brands, the logo and the frontend apply. Their corpus and image steps do not: the text test above and the extended set replace them. Pause either skill before it opens or merges a PR, until step 8 here is done.

A duplicate goes like this, first as a dry run, then again with `--yes`:

```sh
key=$(awk -F'\t' '$1 == "duplicate" {print $3; exit}' "$captures/triage.tsv")
kept=$(awk -F'\t' '$1 == "duplicate" {print $5; exit}' "$captures/triage.tsv")
uv run python -m scripts.forget_capture "$captures/$key" --unlearnable "duplicate $kept"
```

## 5. Check the group is gone on the fix branch

On the fix branch, before you promote or forget anything:

```sh
uv run python -m scripts.triage_captures --details
```

The group you fixed must be gone, and no other group may have grown. This is the check that can fail: the captures are all still there. If it fails, go back to step 4.

## 6. Promote each learned capture

For each capture of the group:

```sh
for key in $(cat "$captures/group.txt"); do
  uv run python -m scripts.promote_capture "$captures/$key" rewe
done
```

The store is a photo parser's store or a chain from `CHAINS`. The script refuses a capture that lacks any image `record.json` counts: pull again. It redacts the images as collection does unless the capture was redacted already, and refuses a photo it cannot cut below the total. It writes `$eval_set/drafts/<store>-<random>/` in the corpus's layout: the images, `expected.json` with today's read (the model's if today reads nothing) and `labels.tsv` with the member's added foods, `?` for the rest. It prints the drafts. A promotion cut short resumes under the same name when you run it again.

Check each draft before approval:

1. **Privacy.** Look at every image at full resolution, header and margins included, even when `record.json` says `"redacted": true`. Automatic redaction can leave a delivery address, a name or a loyalty number above the items. Mask anything personal per add-receipt step 3 and check the saved file there.
2. **Rows.** Check every row and `missing` in `expected.json` against the photo per add-receipt step 2, and correct the file.
3. **Labels.** Give every row in `labels.tsv` its catalog key or `none`. Leave no `?`.

## 7. Approve and upload

For each checked draft:

```sh
uv run python -m scripts.approve_capture "$eval_set/drafts/rewe-0123456789ab"
```

It refuses a draft with a `?` label, without `expected.json`, or with any file but the numbered images, `expected.json` and `labels.tsv`. It writes `manifest.json` with each file's sha256 and md5, moves the folder to `$eval_set/approved/`, and uploads those files alone to the training bucket. It refuses when the bucket already holds other content under that name, and compares each uploaded object with the manifest. After an upload cut short, run it again on the approved folder. `mise run captures:pull-eval` copies the approved set to `$eval_set/approved/` on a machine that lacks it.

## 8. Evaluate the extended set

Before the fix (on `main`) and after it, on the fix branch:

```sh
SPEIS_EXTENDED_CORPUS="$eval_set/approved" \
  uv run pytest tests/test_corpus.py tests/test_receipt_matching.py -k extended
```

Each extended receipt must read as its `expected.json` says and give each food row its label as the first suggestion. Put the passed and failed counts before and after in the PR. CI never sets the variable. Now let the nested skill open and merge its PR.

## 9. Forget

Delete each capture of the group, first as a dry run, then again with `--yes`:

```sh
for key in $(cat "$captures/group.txt"); do
  uv run python -m scripts.forget_capture "$captures/$key"
done
```

A promoted capture goes only when the training bucket holds its approved folder exactly as `manifest.json` says. The script then deletes the capture from the receipts bucket and this machine and drops its line from `promoted.tsv`. A capture nothing can be learned from, such as a blurry photo, not a receipt or a duplicate, goes without promotion with `--unlearnable "<reason>"`. A capture missing from this machine counts as deleted only when the receipts bucket has nothing under its prefix. Any refusal keeps the capture and fails the run.

## 10. Pull and triage again

```sh
rm "$captures/group.txt"
mise run captures:pull
uv run python -m scripts.triage_captures
```

This only confirms the cleanup: the forgotten captures are gone, so their findings are too. Step 5 was the check of the fix.
