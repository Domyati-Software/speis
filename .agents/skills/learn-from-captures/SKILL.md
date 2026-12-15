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

The scripts keep captures and receipts safe under accidents, crashes, retries, wrong configuration and text that members wrote. They do not defend against you deliberately tampering with your own local files, such as a hand-edited `ledger.json`, links planted to redirect a path, or files changed while approval runs. Review them against this bar, and add no machinery for the tampering cases.

There are two tiers of test receipts:

- **The corpus** in `backend/tests/receipts/corpus/`: public, the maintainers' own receipts, redacted by hand, one per distinct failure. **add-receipt** adds to it.
- **The extended set** in the training bucket `speis-belege-training`: private, one approved receipt per learned capture, unlinked from households. Nothing deletes from it.

Captures are other households' purchases and the repository is public. **A capture never enters the repository, not even redacted**: no image, OCR text, receipt layout, item name, price or review goes into the workspace, a test, a commit or a PR. A fix learned from a capture gets its public regression test as text only, with **invented item names and prices** that reproduce the structure the fix needs, such as the column layout, the tax letter, a price on the next line or an abbreviation pattern:

- a parser test on invented item lines, with no header, total or payment line;
- an invented row name and its label in `backend/tests/receipts/labels.tsv`, asserted in `backend/tests/test_receipt_matching.py`;
- a case in `backend/tests/test_generic.py`;
- or a synthetic receipt.

This overrides add-receipt step 6, which adds a receipt's literal row names: for a fix learned from a capture, invent a name of the same pattern. The full receipt lives only in the extended set. In a PR, give counts, never receipt contents.

Captures stay in `${SPEIS_CAPTURES:-$HOME/.local/share/speis/captures}` and the extended set in `${SPEIS_EVAL:-$HOME/.local/share/speis/eval}`, both outside the repository. Every script refuses a root inside the checkout, roots that overlap, and a `drafts/` or `approved/` folder that is a link. They make their folders readable only by you.

One machine works the queue. Only it has `ledger.json` beside the captures, which says which capture became which receipt, with the pages promotion wrote and the manifest approval recorded.

A bucket rule deletes each capture 90 days after upload. Work the queue at least monthly.

## 1. Set up once

The workflow has its own R2 token, with Object Read & Write on the receipts bucket and the training bucket. Put it in the root `.env`, which mise loads, as `R2_LEARN_ACCESS_KEY_ID` and `R2_LEARN_SECRET_ACCESS_KEY`, next to the app's `R2_ENDPOINT` and `R2_BUCKET`. `R2_TRAINING_BUCKET` defaults to `speis-belege-training` and must differ from `R2_BUCKET`. Keep the server's `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` in that `.env` too: the app refuses to start with `R2_ENDPOINT` and `R2_BUCKET` but without them. A worktree has no `.env` of its own: copy or link the main checkout's. Never print the values or commit them.

The commands below run from `backend/` in one shell with these settings, so every file you write is private too:

```sh
umask 077
captures="${SPEIS_CAPTURES:-$HOME/.local/share/speis/captures}"
eval_set="${SPEIS_EVAL:-$HOME/.local/share/speis/eval}"
```

## 2. Pull

```sh
mise run captures:pull
```

It checks the captures root, then runs `aws s3 sync` on `receipts/` only, which copies what is new and never deletes a local file. It prints only errors, so no capture key reaches the terminal log.

## 3. Triage

With the Compose database running (`mise run db`):

```sh
uv run python -m scripts.triage_captures --details
```

The script makes its own database with this checkout's migrations and catalog, replays today's parsers on the OCR text in each `record.json` and today's matching on each `review.json`, and prints a count per kind and store, largest first. With `--details` it also writes `$captures/triage.tsv`, readable only by you, with one tab-separated line per finding: kind, store, capture, row, detail. Read the lines from that file to understand a finding; never paste them into a PR or a chat. Never take capture keys from it for a command: a review's text lands in it. Take keys from `--keys` (step 4). Add `--ocr` after a change to `receipts/photo.py`, so OCR reads the images again. A finding that a change fixed is gone on the next run.

The store is the chain that the receipt's header names, from `CHAINS` in `backend/scripts/captures.py`. The header is the lines before the first priced row, with a decimal comma or point, and a price alone on its line makes the line above a row too, so a brand among the items names no chain. Without a chain, the store is the one today's parser reads, else the one the model read, else `other`. The models cannot name a chain Speis does not read: they answer `other` for Penny. The reference model is the one the member got, else the first with lines.

Matching replays, for each reviewed line, today's row of the same text, so a parser fix that renames a row counts. A reviewed line today's read has no row for is `unaligned` and matched by its reviewed name.

A capture whose draft passes approval's checks, or whose receipt is approved, has checked ground truth. Triage compares it with that receipt alone, as the extended tests do: today's read with its rows, and matching of its rows with its labels. The model reads and the review count only for a capture without one.

| Kind | What it means |
| --- | --- |
| `duplicate` | Byte-identical complete images of the capture kept, in the same household. Nothing is wrong with the code. |
| `possible_duplicate` | The same rows (name, units, unit price), at least 2, as an earlier capture of the household, but other images, whatever store the models named. Its other findings stay. A person decides. A pair told apart with `--distinct` is not reported again. |
| `incomplete` | Images or a review but no `record.json` for a day: the upload stopped. |
| `expired` | The receipts bucket no longer has it. Only reported when `R2_BUCKET` is set and the bucket was listed. |
| `unreadable` | Neither OCR nor a model read any lines. |
| `new_chain` | A major chain Speis does not read, such as Penny or dm, even when only OCR read the photo. |
| `photo_parser_missing` | A store Speis reads in uploads or mail but not in photos, such as Kaufland. |
| `generic_miss` | A shop that is no chain, and the generic parser rejects it or misses rows the reference model read. |
| `rows_missed` | A store with a photo parser, and the parser rejects it, reads it as another store, or misses rows the reference model read. A header that names the store counts even without a model read. |
| `wrong_first` | The member added a catalog food, matching suggests another first. |
| `missed_food` | The member added a catalog food, matching suggests none. |
| `false_food` | The member marked the row not food or left it without one, matching suggests a food. |
| `custom_food` | The member added a food the catalog lacks. Once the capture is promoted, triage compares today's first suggestion with the row's label in the draft or approved `labels.tsv`, and the finding clears when they match. |
| `units` | The member kept other units than today's read of the same row gives. |
| `unaligned` | Today's read has no row of the reviewed line's text. |

## 4. Fix the largest group on a branch

Take the largest (kind, store) group and keep its capture keys in `group.txt`, since the next triage rewrites `triage.tsv`:

```sh
uv run python -m scripts.triage_captures --keys --kind rows_missed --store rewe > "$captures/group.txt"
```

`--keys` prints one capture key per line, from the capture folders, never from a review's text. For `duplicate` and `possible_duplicate` each line holds the key and then the key of the capture kept.

Batch several captures of one store into one branch and PR. Look at each capture's images where they are, in `$captures`, to build ground truth per add-receipt step 2. The review and the model reads are hints, never ground truth: a member can add the wrong food, and a model can invent a row.

| Kind | Route |
| --- | --- |
| `new_chain` | The **add-store** skill. Look at the photo first to confirm the chain: OCR can mangle the header. |
| `photo_parser_missing` | Add a photo parser to the store's existing module: `parse_<store>_photo` registered in `PHOTO_PARSERS`, headerless recognition per add-store step 1.4, and a text test in `backend/tests/test_<store>.py`. Then add photos to the store's input types in `frontend/src/add/ReceiptStores.tsx` and the copy per add-store step 3. Its brands and logo exist already. |
| `generic_miss` | Improve `backend/src/speis/receipts/generic.py` per add-receipt step 4: store-agnostic, and false accepts on `backend/tests/receipts/generic/not/` stay 0. Look at the photo first: a chain shop whose header OCR lost, or that prints only the merchant's name, takes its chain's route. |
| `rows_missed`, `units`, `unaligned` | Fix that store's parser in `backend/src/speis/receipts/<store>.py` per add-receipt step 4. |
| `unreadable` | Fix OCR in `backend/src/speis/receipts/photo.py` with a synthetic receipt drawn in a test, else forget the capture as unlearnable. |
| `wrong_first`, `missed_food`, `false_food` | Fix matching per add-receipt step 6, with invented row names. |
| `custom_food` | A catalog gap: add the food to `backend/src/speis/foods/foods.yaml`, or a synonym to an existing one, with a regression case in `backend/tests/test_receipt_matching.py`. Prefer a new food or tag over a new category. |
| `duplicate` | Forget it with `--duplicate-of`, as below. Nothing is promoted. |
| `possible_duplicate` | Never forget it on the finding alone. Open both captures' images side by side. Only when they show the same paper receipt, forget the later one as unlearnable, as below. Otherwise it is another purchase: record that with `--distinct`, as below, and work its other findings. |
| `incomplete`, `expired` | Nothing to learn. Remove the local copy with `--local-only` once the bucket no longer has it, as below. |

A capture with no finding teaches nothing new for now. Promote it (steps 5 to 9) when it adds coverage the extended set lacks, such as a store or paper type it has few of. Otherwise leave it: the bucket rule deletes it, and triage then reports it `expired`.

Of **add-receipt**, steps 2 (ground truth), 4 (parsers) and 6 (matching, with invented names) apply. Of **add-store**, the parser, the brands, the logo and the frontend apply. Their corpus and image steps do not: the invented text test and the extended set replace them. Pause either skill before it opens or merges a PR, until step 8 here is done.

A duplicate goes like this, first as a dry run, then again with `--yes`. The script first checks each capture's images here against that capture's own in the receipts bucket, by count and md5, then compares the two sets and refuses unless they are the same bytes:

```sh
uv run python -m scripts.triage_captures --keys --kind duplicate | while read -r key kept; do
  uv run python -m scripts.forget_capture "$captures/$key" --duplicate-of "$captures/$kept"
done
```

A possible duplicate goes only after you compared both photos. Take `key` and `kept` from a line of `--keys --kind possible_duplicate`, and name the kept capture in the reason:

```sh
uv run python -m scripts.forget_capture "$captures/$key" --unlearnable "same receipt as $kept, photos compared"
```

When the photos show two different purchases, record it. It deletes nothing, and triage no longer reports the pair:

```sh
uv run python -m scripts.forget_capture --distinct "$captures/$key" "$captures/$kept"
```

Local leftovers go from this machine alone, once the bucket no longer has them:

```sh
uv run python -m scripts.triage_captures --keys --kind expired | while read -r key; do
  uv run python -m scripts.forget_capture "$captures/$key" --local-only
done
```

## 5. Promote each learned capture

On the fix branch, for each capture of the group:

```sh
while read -r key; do
  uv run python -m scripts.promote_capture "$captures/$key" rewe
done < "$captures/group.txt"
```

The store is a photo parser's store or a chain from `CHAINS`. The script needs `R2_BUCKET`, and refuses a capture whose images here are not exactly the ones the receipts bucket has for it, by count and md5: pull again. It redacts the images as collection does unless the capture was redacted already, and refuses a photo it cannot cut below the total. It writes `$eval_set/drafts/<store>-<random>/` in the corpus's layout: the images, `expected.json` with today's read (the model's if today reads nothing) and `labels.tsv` with the member's added foods, `?` for the rest. It records the md5 of each page it read and the sha256 of each page it wrote in the ledger, and prints the drafts. A promotion cut short resumes under the same name when you run it again.

Check each draft before approval:

1. **Privacy.** Look at every image at full resolution, header and margins included, even when `record.json` says `"redacted": true`. Automatic redaction can leave a delivery address, a name or a loyalty number above the items. Mask anything personal per add-receipt step 3, write the masked file over the page, check the saved file there, and note the page number for `--masked`. Never delete a page: approval refuses a draft with fewer pages than promotion wrote.
2. **Rows.** Check every row and `missing` in `expected.json` against the photo per add-receipt step 2, and correct the file.
3. **Labels.** Give every row name in `labels.tsv` exactly one line with its catalog key, keys joined by `|`, or `none`. Leave no `?`, and add a line for a row you added to `expected.json`.

## 6. Check the selected captures on the fix branch

```sh
uv run python -m scripts.triage_captures --check "$captures/group.txt"
```

Add `--ocr` when the fix changed `receipts/photo.py`. The check passes only when it prints `Passed`. It takes the first key of each line of `group.txt`, and fails when any finding of any kind remains for one of those captures, not only the group's own kind, when one is not on this machine, or when triage itself fails. This is the check that can fail, since the captures are all still there. Since step 5, triage compares each checked draft with its rows and labels, not with the model read or the review. Read the remaining findings of those captures in `triage.tsv` (run with `--details`), then go back to step 4, or correct the draft's rows and labels. A `possible_duplicate` among them is decided per step 4 first.

## 7. Approve and upload

For each checked draft:

```sh
uv run python -m scripts.approve_capture "$eval_set/drafts/rewe-0123456789ab" --masked 1
```

Give `--masked` once per page you masked, or not at all. Approval refuses a draft with any file but the numbered images, `expected.json` and `labels.tsv`; an `expected.json` that is not the corpus's structure with at least one row; a `labels.tsv` that does not give each row name one catalog key, keys joined by `|`, or `none`; and pages that are not the ones promotion wrote, but for the masked ones. It never changes the draft. It writes a private copy to `$eval_set/staging/`, with `expected.json` and `labels.tsv` encoded again from what it checked and a new `manifest.json`, and runs the extended tests on that copy alone with OCR and matching. When they fail, its message names the command that shows why: correct the draft and run approval again. It then records the manifest's sha256 in the ledger, moves the copy to `$eval_set/approved/`, deletes the draft, uploads the files the manifest names and then the manifest to the training bucket, and verifies every object against the manifest. It refuses a bucket that holds `receipts/` or a prefix holding other content. It prints only the folder and what it did. After an approval cut short before the move, run it again on the draft; after an upload cut short, on the approved folder. `mise run captures:pull-eval` copies the approved set to `$eval_set/approved/` on a machine that lacks it.

## 8. Evaluate the extended set

Before the fix (on `main`) and after it, on the fix branch:

```sh
SPEIS_EXTENDED_CORPUS="$eval_set/approved" \
  uv run pytest -m extended tests/test_corpus.py tests/test_receipt_matching.py
```

`-m extended` runs the extended receipts alone. Every folder must be an approved receipt whose files match its manifest, and the set must hold one, otherwise the run stops with the reason. A label may name a food this checkout's catalog lacks, as on `main` before the fix that adds it: only that receipt's matching case fails, so the before run still gives counts. Each extended receipt must read as its `expected.json` says and give each food row its own label as the first suggestion. Put the passed and failed counts before and after in the PR. CI never sets the variable. Now let the nested skill open and merge its PR.

## 9. Forget

Delete each capture of the group, first as a dry run, then again with `--yes`:

```sh
while read -r key; do
  uv run python -m scripts.forget_capture "$captures/$key"
done < "$captures/group.txt"
```

A promoted capture goes only when its approved folder matches its manifest here and in the training bucket, and that manifest is the one approval recorded in the ledger. The first deletion also needs the capture under `receipts/` in `R2_BUCKET`, so a swapped bucket name deletes nothing. The script deletes the capture from the receipts bucket and this machine, drops its ledger entry and its lines in `triage.tsv`, and prints only keys and actions. A capture nothing can be learned from, such as a blurry photo or not a receipt, goes without promotion with `--unlearnable "<reason>"`, which needs its `record.json` on this machine and also deletes its draft; an approved receipt never goes. Whatever is left of a forgotten capture's receipt here, its draft or a promotion or approval cut short, goes with it. A capture missing from this machine counts as deleted only when the ledger marked it while forgetting and the receipts bucket has nothing under its prefix, and the mark goes only once nothing of it is left here. A dry run changes nothing, not even the ledger. Any refusal keeps the capture and fails the run.

## 10. Pull and triage again

```sh
rm "$captures/group.txt"
mise run captures:pull
uv run python -m scripts.triage_captures
```

This only confirms the cleanup: the forgotten captures are gone, so their findings are too. Step 6 was the check of the fix.
