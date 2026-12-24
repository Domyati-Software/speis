---
name: learn-from-captures
description: >-
  Turn the receipt photos that collection keeps in the R2 bucket into fixes:
  pull them, triage what today's code still gets wrong, identify every store
  group, and spawn one worker agent per store group on its own branch/worktree
  with text-only tests, then serialize promotion, approval into the private
  extended test set, and deletion in the coordinator until no actionable
  findings remain. Use when asked to learn from captures, work the capture
  queue, or improve receipt reading from real uploads.
---

# Learn from captures

With collection on, every photo upload, PDF upload, or emailed PDF lands in the receipts bucket as `receipts/<household>/<capture>/`: either the images `1.jpg`, `2.jpg` … (`kind: "photo"`) or `receipt.pdf` (`kind: "pdf" | "email"`), `record.json` (`Capture` in `backend/src/speis/receipts/collect.py`, every read of the receipt) and, once the member added the receipt, `review.json` (`Review`, what they kept). This skill finds the captures today's code still gets wrong, fixes the code, keeps each learned capture as a redacted receipt of the extended test set (`1.jpg`..`N.jpg` for photos, `receipt.txt` for PDFs), and deletes the capture.

The scripts keep captures and receipts safe under accidents, crashes, retries, wrong configuration and text that members wrote. They do not defend against you deliberately tampering with your own local files, such as a hand-edited `ledger.json`, links planted to redirect a path, or files changed while approval runs. Review them against this bar, and add no machinery for the tampering cases.

There are two tiers of test receipts:

- **The corpus** in `backend/tests/receipts/corpus/`: public, the maintainers' own receipts, redacted by hand, one per distinct failure. **add-receipt** adds to it.
- **The extended set** in the training bucket `speis-belege-training`: private, one approved receipt per learned capture, unlinked from households. Nothing deletes from it.

Captures are other households' purchases and the repository is public. **A capture never enters the repository, not even redacted**: no image, OCR text, receipt layout, item name, price or review goes into the workspace, a test, a commit or a PR. A fix learned from a capture gets its public regression test as text only, with **invented item names and prices** that reproduce the structure the fix needs, such as the column layout, the tax letter, a price on the next line or an abbreviation pattern:

- a parser test on invented item lines, with no header, total or payment line;
- an invented row name and its food in a table of `backend/tests/test_receipt_matching.py`, such as `GERMAN_NAMES` (`backend/tests/receipts/labels.tsv` holds only the rows of corpus receipts);
- a case in `backend/tests/test_generic.py`;
- or a synthetic receipt.

This overrides add-receipt step 6, which adds a receipt's literal row names: for a fix learned from a capture, invent a name of the same pattern. The full receipt lives only in the extended set. In a PR, give counts, never receipt contents.

Captures stay in `${SPEIS_CAPTURES:-$HOME/.local/share/speis/captures}` and the extended set in `${SPEIS_EVAL:-$HOME/.local/share/speis/eval}`, both outside the repository. Every script refuses a root inside the checkout, roots that overlap, and a `drafts/`, `staging/` or `approved/` folder that is a link. They make their folders readable only by you.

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

It copies what is new and never deletes a local file. It prints only errors, so no capture key reaches the terminal log.

## 3. Triage

With the Compose database running (`mise run db`):

```sh
uv run python -m scripts.triage_captures --details
```

It replays today's parsers and matching on each capture in a database of its own and prints a count per kind and store, largest first. With `--details` it also writes `$captures/triage.tsv`, readable only by you, one line per finding. Read a finding there; never paste it into a PR or a chat, and never take capture keys from it, since a review's text lands in it. Take keys from `--keys` (step 4). Add `--ocr` after a change to `receipts/photo.py`. A finding that a change fixed is gone on the next run. The script's docstring says how it decides each kind.

The store is the chain the receipt's header names (`backend/scripts/chains.py`), else the one a model named, else the one today's parser reads, else `other`. A named store comes first because REWE's parser reads a Penny receipt too. Once a capture's draft passes approval's checks, or its receipt is approved, triage compares the capture with that receipt alone, as the extended tests do: it reads the receipt's redacted pages or `receipt.txt` again, not the capture's photos or `receipt.pdf`, and no longer looks at the model reads or the review.

| Kind | What it means |
| --- | --- |
| `duplicate` | Byte-identical complete images or `receipt.pdf` of the capture kept, in the same household. Nothing is wrong with the code. |
| `possible_duplicate` | The same rows (similar names, equal units, no differing unit prices), at least 2, as an earlier capture of the household, but other images, whatever store the models named. So a letter OCR misread hides no repeat photo. Its findings about rows stay. A person decides. A pair told apart with `--distinct` is not reported again. |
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
| `unchecked` | Nobody reviewed the capture, and it has no finding about its rows, so nobody confirmed what matching suggests. One finding per row, with the suggested catalog key or `none`. Without this kind a wrong suggestion there would go unseen. A capture with a `possible_duplicate` finding leaves them to the capture kept. |

**The review is guidance, never the truth.** A member may tap the first suggestion without reading it, pick a food that is close enough, skip rows, or keep wrong units. The kinds from `wrong_first` to `unaligned` say only that the member and today's code disagree. Either may be wrong. Before you change matching or the catalog for one of them, decide from the photo what the row is. When the member was wrong, today's code is right: change nothing, and label the row per the photo.

## 4. Identify every store group and spawn one agent per group

From the triage output, list every distinct `store` that has actionable findings (`new_chain`, `photo_parser_missing`, `generic_miss`, `rows_missed`, `units`, `unaligned`, `unreadable`, `wrong_first`, `missed_food`, `false_food`, `custom_food`, `unchecked`, or `possible_duplicate`). Handle coordinator-only housekeeping (`duplicate`, `expired`, `incomplete`) directly as below.

For each store with findings, write its capture keys to its own file `$captures/group-<store>.txt` (never one shared `group.txt`, since the next triage rewrites `triage.tsv` and sibling agents must not collide):

```sh
{
  uv run python -m scripts.triage_captures --keys --kind rows_missed --store rewe
  uv run python -m scripts.triage_captures --keys --kind wrong_first --store rewe
} | sort -u > "$captures/group-rewe.txt"
```

`--keys` prints one capture key per line, from the capture folders, never from a review's text. For `duplicate` and `possible_duplicate` each line holds the key and then the key of the capture kept.

**Spawn one worker agent per store group in parallel**, each in its own isolated git worktree/branch off `main` (in Orca, dispatch Orca worker tabs via the `orchestration` skill with `--worktree new-child`; outside Orca, spawn one subagent per store with worktree isolation). Give each store worker:

1. Its store name and its key file path `"$captures/group-<store>.txt"`.
2. The privacy rules (never copy any capture image, OCR text, item name, price, or review into the repo, tests, commits, or PR; use invented item names and prices in tests).
3. Instructions to inspect its store's captures in `$captures`, search the web one row at a time (`<chain> "<printed name>"`), build ground truth per add-receipt step 2, fix the store's parser/matching/catalog, add invented-text regression tests, run the store's tests + linters + `pyright`, run independent review, and open a PR (or report that no code change is needed, e.g. when the member's review was wrong).
4. **Do not let parallel workers write `ledger.json` concurrently.** `promote_capture`, `approve_capture`, `forget_capture`, and triage's `--checked` and `--distinct` all update `$captures/ledger.json`, so workers stop before promotion/deletion (or return their verified ground-truth rows and labels) and the coordinator runs steps 5 to 9 serially per store as workers finish.

Batch several captures of one store into that store's single branch and PR. Look at each capture's images where they are, in `$captures`, to build ground truth per add-receipt step 2. The review and the model reads are hints, never ground truth: a member can add the wrong food, and a model can invent a row.

**Search the web for every row before you label it or add a food for it.** A till prints abbreviations such as `3Glo.D.m.i.Muschel` or `TCM Keks-Presse`, and the photo alone does not say what the product is: a pasta shape, a kitchen tool, a pet snack or a cut of meat. Search the printed name with the store's chain, such as `EDEKA "Bürg. Markklößchen"`, and decode the brand and the product from the results. Search one row at a time, with only its printed name and the chain: never the shop's address, a date, a price, the household or several rows of one receipt together. Where the results leave it open, give the row every key it may be, joined by `|`.

| Kind | Route |
| --- | --- |
| `new_chain` | The **add-store** skill. Look at the photo first to confirm the chain: OCR can mangle the header. |
| `photo_parser_missing` | Add a photo parser to the store's existing module: `parse_<store>_photo` registered in `PHOTO_PARSERS`, headerless recognition per add-store step 1.4, and a text test in `backend/tests/test_<store>.py`. Then add photos to the store's input types in `frontend/src/add/ReceiptStores.tsx` and the copy per add-store step 3. Its brands and logo exist already. |
| `generic_miss` | Improve `backend/src/speis/receipts/generic.py` per add-receipt step 4: store-agnostic, and false accepts on `backend/tests/receipts/generic/not/` stay 0. Look at the photo first: a chain shop whose header OCR lost, or that prints only the merchant's name, takes its chain's route. |
| `rows_missed`, `units`, `unaligned` | Fix that store's parser in `backend/src/speis/receipts/<store>.py` per add-receipt step 4. |
| `unreadable` | Fix OCR in `backend/src/speis/receipts/photo.py` with a synthetic receipt drawn in a test, else forget the capture as unlearnable. |
| `wrong_first`, `missed_food`, `false_food` | Once the photo shows that the member was right, fix matching per add-receipt step 6, with invented row names. |
| `custom_food` | Once the photo and a web search show that the row is a food the catalog lacks, a catalog gap: add the food to `backend/src/speis/foods/foods.yaml`, or a synonym to an existing one, with a regression case in `backend/tests/test_receipt_matching.py`. Prefer a new food or tag over a new category. |
| `unchecked` | First compare the rows and units with the photo: one that is missing or wrong takes the `rows_missed` route. Then compare each row's suggestion in `triage.tsv`, and search the web for names it leaves open. Fix a wrong one as `wrong_first`, `missed_food` or `false_food`, and promote the capture. When every suggestion is right, record that with `--checked`, as below, and take its key out of the group file, since steps 5 and 9 promote and forget every key there. |
| `duplicate` | Forget it with `--duplicate-of`, as below. Nothing is promoted. |
| `possible_duplicate` | Never forget it on the finding alone. Open both captures' images side by side. Only when they show the same paper receipt, forget the later one as unlearnable, as below. Otherwise it is another purchase: record that with `--distinct`, as below, and work its other findings. |
| `incomplete`, `expired` | Nothing to learn. Remove the local copy with `--local-only` once the bucket no longer has it, as below. |

A capture with no finding teaches nothing new for now. Promote it (steps 5 to 9) when it adds coverage the extended set lacks, such as a store or paper type it has few of. Otherwise leave it: the bucket rule deletes it, and triage then reports it `expired`.

Of **add-receipt**, steps 2 (ground truth), 4 (parsers) and 6 (matching, with invented names) apply. Of **add-store**, the parser, the brands, the logo and the frontend apply. Their corpus and image steps do not: the invented text test and the extended set replace them. Pause either skill before it opens or merges a PR, until step 8 here is done.

A duplicate goes like this, first as a dry run, then again with `--yes`. The script compares the two captures' images itself and refuses unless they are the same bytes:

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
uv run python -m scripts.triage_captures --distinct "$captures/$key" "$captures/$kept"
```

When every suggestion of an unreviewed capture is right, record it. It deletes nothing, and a row comes back only when its name or its suggestion changes. It refuses suggestions that `triage.tsv` does not show, so run `--details` on the same checkout first, and give both `--ocr` or neither. Never record a capture whose rows you did not compare:

```sh
uv run python -m scripts.triage_captures --checked "$captures/$key"
```

Local leftovers go from this machine alone, once the bucket no longer has them:

```sh
uv run python -m scripts.triage_captures --keys --kind expired | while read -r key; do
  uv run python -m scripts.forget_capture "$captures/$key" --local-only
done
```

## 5. Promote each learned capture (coordinator, serially per store)

On that store's fix branch (or `main` when no code change was needed), for each capture in `"$captures/group-<store>.txt"`:

```sh
while read -r key; do
  uv run python -m scripts.promote_capture "$captures/$key" rewe
done < "$captures/group-rewe.txt"
```

The store is a photo parser's store or a chain from `CHAINS` for photos, or any parser's store, chain from `CHAINS`, or `other` for PDFs (`kind: "pdf" | "email"`). The script needs `R2_BUCKET`. When it refuses a capture whose images or `receipt.pdf` here differ from the receipts bucket's, pull again. It writes a redacted draft to `$eval_set/drafts/<store>-<random>/`: redacted `1.jpg`..`N.jpg` for photos or redacted `receipt.txt` (cut below the total) for PDFs, `expected.json` with today's read and `labels.tsv` with the member's added foods, `?` for the rest. Those labels are the member's guesses, not checked labels. Run it again after a promotion cut short. Its docstring lists what it refuses.

Check each draft before approval:

1. **Privacy.** For photo drafts, look at every image at full resolution, header and margins included, even when `record.json` says `"redacted": true`; mask anything personal per add-receipt step 3, write the masked file over the page, and note the page number for `--masked`. For PDF drafts, read `receipt.txt` in full (automatic redaction cuts below the total, but a delivery address, name, email, order ID or loyalty number can appear above the items), blank anything personal in `receipt.txt`, and pass `--masked 1` to approval. Never delete a page: approval refuses a draft with fewer pages than promotion wrote.
2. **Rows.** Check every row and `missing` in `expected.json` against the photo or `receipt.pdf` per add-receipt step 2, and correct the file.
3. **Labels.** Give every row name in `labels.tsv`, after its web search (step 4), exactly one line with its catalog key, keys joined by `|`, or `none`. Leave no `?`, and add a line for a row you added to `expected.json`. Check the labels promotion filled in from the review against the photo or `receipt.pdf` as well, and correct a wrong one. An approved receipt is the truth that triage and the extended tests hold today's code to from then on, so a label copied from a careless review would teach the code the member's mistake.

## 6. Check the selected captures on the fix branch

```sh
uv run python -m scripts.triage_captures --check "$captures/group-<store>.txt"
```

Add `--ocr` when the fix changed `receipts/photo.py`. The check passes only when it prints `Passed`: no finding of any kind is left for the captures `group-<store>.txt` names first on each line, and each is on this machine. This is the check that can fail, since the captures are all still there. Read the remaining findings of those captures in `triage.tsv` (run with `--details`), then go back to step 4, or correct the draft's rows and labels. Decide a `possible_duplicate` among them per step 4 first.

## 7. Approve and upload

For each checked draft:

```sh
uv run python -m scripts.approve_capture "$eval_set/drafts/rewe-0123456789ab" --masked 1
```

Give `--masked` once per page you masked, or not at all. Approval checks a private copy of the draft, runs the extended tests on it, moves it to `$eval_set/approved/` and uploads it to the training bucket. Its docstring lists every refusal. When the extended tests fail, its message names the command that shows why: correct the draft and run approval again. After an approval cut short before the move, run it again on the draft; after an upload cut short, on the approved folder. `mise run captures:pull-eval` copies the approved set to `$eval_set/approved/` on a machine that lacks it.

## 8. Evaluate the extended set

Before the fix (on `main`) and after it, on the fix branch:

```sh
SPEIS_EXTENDED_CORPUS="$eval_set/approved" \
  uv run pytest -m extended tests/test_corpus.py tests/test_receipt_matching.py
```

`-m extended` runs the extended receipts alone, and stops with the reason when a folder is not an approved receipt or the set is empty. A label may name a food this checkout's catalog lacks, as on `main` before the fix that adds it: only that receipt's matching case fails, so the before run still gives counts. Put the passed and failed counts before and after in the PR. Now let the nested skill open and merge its PR.

## 9. Forget (coordinator, serially per store)

Delete each capture of the group, first as a dry run, then again with `--yes`:

```sh
while read -r key; do
  uv run python -m scripts.forget_capture "$captures/$key"
done < "$captures/group-<store>.txt"
```

A promoted capture goes once the training bucket holds its approved receipt as approval recorded it. A capture nothing can be learned from, such as a blurry photo or not a receipt, goes without promotion with `--unlearnable "<reason>"`; an approved receipt never goes. Any refusal keeps the capture and fails the run, and a run cut short can run again. The script's docstring lists every condition.

## 10. Pull, triage again, and confirm clear

```sh
rm -f "$captures"/group-*.txt
mise run captures:pull
uv run python -m scripts.triage_captures
```

This confirms the cleanup: the forgotten captures are gone, so their findings are too. Step 6 was the check of each store's fix.

If `triage_captures` still reports any actionable findings (for example, new captures pulled since step 2), spawn another round of per-store agents per step 4 until `triage_captures` reports zero actionable findings (or only items blocked on a human decision such as an ambiguous label or irreversible deletion).
