---
name: add-receipt
description: >-
  Add a receipt image, app screenshots or PDF eBon to the Speis corpus. Redact
  personal data, fix receipt parsing, learn store-specific abbreviations and
  improve food matching until every purchased food has the correct first
  suggestion. Verify, review and land the PR.
---

# Add receipt

Add a real receipt to `backend/tests/receipts/corpus/`. Verify both the printed rows and what a new household sees in review. Every purchased food must have the right **first** suggestion. Account for non-food items separately. An exact total or a green OCR test establishes only that Speis read the receipt.

## 1. Collect receipt details

Ask the user for any detail missing from their request. Skip questions they already answered.

- **Source files.** Path to the photo, scrolling screenshots in order, or PDF. Never a capture from the R2 bucket: captures are other households' purchases and never enter the repository, not even redacted. The **learn-from-captures** skill says which steps of this skill apply to them.
- **Name.** Short lowercase slug without the store prefix, such as `rossdorf-curved` or `dm-eco`. The corpus folder becomes `<store>-<name>` or `other-<name>` and must match `[a-z]+-[a-z0-9-]+`.
- **Type of paper.**
  - **Paper photo.** Single photo of a physical receipt. Note the paper condition, such as thermal white, blue or grey eco paper, curled, creased, torn, or faint print.
  - **App screenshots.** Multiple scrolling screenshots of one digital receipt.
  - **PDF or eBon.** Digital receipt PDF.
- **Store or generic.**
  - **Existing store.** Check the appropriate registry in `backend/src/speis/receipts/stores.py` for the store and input type, including `billa`.
  - **Generic.** `other`, read by `parse_generic` in `backend/src/speis/receipts/generic.py`.
  - **No grocery shopping**, such as a restaurant. Speis must read it and then refuse it. Redact it as in step 3, put it in `backend/tests/receipts/refused/<name>/` instead of the corpus ([README](../../../backend/tests/receipts/README.md#receipts-that-are-refused)) and skip step 6.

## 2. Build ground truth from the original receipt

Never treat current parser output as ground truth.

1. For photos or screenshots, inspect every image directly and transcribe each bought item name, unit count, and whether items are cut off or unreadable.
2. For a PDF, inspect its extracted text from `backend/` with `uv run python -c "from pathlib import Path; from speis.receipts.pdf import pdf_text; print(pdf_text(Path('<path>').read_bytes()))"`.
3. Record the expected list of bought items (excluding deposits, empties, and voided scans) and the expected `missing` value (`null`, `items_missing`, or `amount_missing`).
4. Identify each product independently of Speis's suggestions. Read receipt footnotes and check the retailer's shop, private labels and local terminology for unclear codes. Search only public product terms. Never upload the receipt, transaction details or other personal data. Record the intended food and evidence for ambiguous abbreviations. Keep a priced bundle as one purchase unless the till lists separate items. For a department subtotal, use only a food as broad as the printed category. Preserve a null `text` so no household saves a link for unrelated products.

## 3. Redact sensitive data while preserving structure

The repository is public. Never copy an unredacted photo or raw PDF into the workspace.

### Photos and screenshots

From `backend/`, set `original` to the absolute source path. Keep drafts, masks and OCR output in a private directory outside the repo. Use a fresh output name for each image.

```sh
work=$(mktemp -d /tmp/speis-receipt.XXXXXXXX)
candidate="$work/redacted-1.jpg"
uv run python scripts/redact_receipt.py "$original" "$candidate"
```

The script strips EXIF/GPS, keeps the ICC colour profile and estimates the paper interior below the total. Keep the items, quantities, prices, total and any safe structural line directly below it, such as Aldi's `<N> Artikel` or REWE's `Geg. Mastercard EUR ...`. Check the cut yourself. OCR can miss a total or a fragment of a signature.

Adjust the cut with `--after <regex>` or `--cut-fraction <0-1>`. Cover individual identifiers with `--blank-text <regex>` or repeated `--blank-box x0,y0,x1,y1`. **`--skip-below-total` disables both the automatic footer fill and its OCR check.** Supply the entire replacement mask yourself. For shadows, curved edges, fingers or a footer cut off by the frame, use the [traced paper fill](references/photo-redaction.md) if the automatic fill spills, leaves ink or changes the scan.

Set `candidate` to the file you intend to add. Verify **every saved output** before copying it into the corpus. Repeat after any edit or re-encode.

1. Inspect at full resolution, including the header, margins, fingers and last pixel row. Reject any remaining sensitive data, including card numbers, PAN, IBAN, terminal IDs, VU numbers, TSE signatures, barcodes, QR codes, loyalty or Payback numbers, customer names, order IDs and personal notes. Check metadata and [rerun OCR on the saved bytes](references/photo-redaction.md#check-the-saved-file). OCR can miss visible fragments and codes.
2. Compare with the original. Preserve the whole frame, every physical paper edge and the surrounding background. Reject any spill, crop or full-width bar.
3. For paper photos, run the app's `openPhoto` and `look` (`findReceipt`) on both files from `frontend/` with the same scanner version.
   ```sh
   node scripts/compare-borders.ts "$original" "$candidate" "$work/borders-1.png"
   ```
   Inspect the overlay on the redacted photo. Solid magenta shows the original outline and dashed cyan shows the redacted outline. Both must follow the same borders and retain every purchase line. The helper prints the corners and flags missing detections or a changed detection method. It cannot judge clipping. If redaction moves a border, revise the mask. If the original already clips a row, fix the scanner and rerun both.

### PDFs

Never copy the PDF into the repo. `backend/scripts/add_receipt.py` extracts `receipt.txt`, blanks `Customer`, `Order ID`, `Kunde`, and `Bestellnummer`, and cuts at the first total line that preserves the parsed rows. After running it, read `receipt.txt` to confirm no personal name, address, email, phone number, card number, or IBAN remains.

## 4. Make parsers work and improve the generic parser

Work on a fresh git branch or worktree off `main`.

### Existing store

1. Test the redacted input against `PHOTO_PARSERS` (images) or `PARSERS` (PDF).
2. Fix gaps in `backend/src/speis/receipts/<store>.py` and, for OCR geometry or text recovery, `backend/src/speis/receipts/photo.py` until the store parser matches your ground-truth rows.
3. Confirm headerless recognition still works for photos with `uv run python scripts/blank_header.py /tmp/blank-check` and delete `/tmp/blank-check` afterwards.
4. Evaluate the generic parser on the new receipt and the full benchmark:
   ```sh
   uv run python scripts/generic_receipts.py --photos
   uv run python -m scripts.evaluate_generic
   ```
5. Try to improve `backend/src/speis/receipts/generic.py` or `backend/src/speis/receipts/photo.py` when the receipt fails generically for a generalizable structural reason, such as currency, count, coupon, or OCR noise handling.
   - Keep `generic.py` store-agnostic. Never add store-name checks there.
   - False acceptance rate on `backend/tests/receipts/generic/not/*.txt` must stay `0`.
   - Add unit tests in `backend/tests/test_generic.py` for every generic parser change.
   - If the receipt cannot reconcile generically (for example, OCR misread a price digit on curled paper, the total is missing, or fewer than two priced rows appear), record the exact rejection reason from `evaluate_generic.py` and leave `generic.py` unchanged.

### Generic store (`other`)

1. Fix gaps in `backend/src/speis/receipts/generic.py` and `backend/src/speis/receipts/photo.py` until `parse_generic` reads the ground-truth rows cleanly.
2. Verify `0` false accepts on `backend/tests/receipts/generic/not/*.txt` with `uv run python -m scripts.evaluate_generic`.
3. Add focused unit tests in `backend/tests/test_generic.py`.

## 5. Add to the corpus and verify

From `backend/`, add the redacted files (or source PDF) to `backend/tests/receipts/corpus/<store>-<name>/`:

```sh
uv run python scripts/add_receipt.py <store>-<name> "$candidate"
```

1. Read `backend/tests/receipts/corpus/<store>-<name>/expected.json` and check every row (`text`, `name`, `units`) and `missing` against your ground truth from step 2.
2. Run the backend tests and linters from `backend/`.
   ```sh
   uv run pytest tests/test_corpus.py tests/test_generic.py tests/test_redact_receipt.py
   uv run ruff check && uv run ruff format --check && uv run pyright
   ```
   Also run the relevant store tests when you edit a parser.
3. For a single paper photo, run the scanner test from the repo root against its isolated database.
   ```sh
   mise run e2e receipt-corpus.spec.ts -g '<store>-<name>'
   ```
   If corner detection clips a line on a new paper type (such as blue or grey eco paper), fix `frontend/src/scanner/findReceipt.ts` and add a scanner unit test.

## 6. Match every product and improve Speis

Check every store, including `other`, and every input type. Capture the initial result before you change any matching rules.

1. Add each new `row.name` and its independently verified catalog key to `backend/tests/receipts/labels.tsv` (tab-separated). Reuse correct existing labels. Use `none` only for confirmed non-food purchases. Preserve the printed `text` that links households to products. Never mark a missed food as `?`, remove a difficult row, or broaden accepted answers to pass a test.
2. `test_every_receipt_item_matches` automatically finds each corpus folder. It replays every verified row through `match_receipt` with its store and no saved household choices. Run this from `backend/` before and after each fix.
   ```sh
   uv run pytest -q 'tests/test_receipt_matching.py::test_every_receipt_item_matches[<store>-<name>]'
   ```
   Check that `Suggested.food_ids[0]` resolves to the intended food. A lower-ranked candidate, a category hint, a create-food prompt, an `Unknown`, or a saved alias cannot count. Non-food products must receive no food suggestion.
3. **Review abbreviations on every new public receipt**, even when every first suggestion is correct. After labeling the new rows, run the [offline product review](../../../docs/product-review.md) from the repo root. One run covers the whole public corpus, including the new fixture and all stores.
   ```sh
   review=$(mktemp -d /tmp/speis-abbreviations.XXXXXXXX)
   mise run learn-products -- --output "$review"
   ```
   - When local store snapshots are available, append `--titles "STORE=/absolute/path/to/products.json"` for each relevant source. Use the actual store key. Without a snapshot, use the bundled barcodes. Keep reports outside the repo. For **learn-from-captures**, use only invented examples and follow its privacy rules.
   - In `$review/receipt_candidates.tsv`, find the new fixture's linkable rows by `store` and `printed` (`row.name`). Check the supporting products, disagreements and abstentions against step 2. Inspect abbreviated names the learner missed, including single fragments. A correct food prediction alone does not verify a word expansion.
   - Check `abbreviation_pairs.tsv` for the store and compare other stores' uses of the same fragments. Look for competing products in `shortened.tsv` and `products.tsv`. If the full product name also fails, check `unresolved_names.tsv`, `unmapped_tags.tsv` and `conflicts.tsv` for a catalog or brand issue.
   - Teach verified, reusable expansions in `backend/src/speis/foods/till.py`. Use the narrowest store and product context that distinguishes the food. For example, expand Kaufland's `MÜ` before `DOPPELDECKER` without rewriting every `MÜ`. Keep the printed alias key unchanged. Leave ambiguous guesses out of shared rules. Test a new spelling or truncation and a confusing neighbour in `backend/tests/test_receipt_matching.py`. Check another store when the same fragment has a different meaning.
4. Investigate every miss and wrong first choice. Fix the earliest cause and add a regression case for the reusable rule, including a nearby product it must leave alone.
   - Fix lost text, counts and prices in OCR or the parser. Distinguish promotional flags from brands. For example, BILLA's `IC` marks a price and `CV` identifies Clever. Scope ambiguous abbreviations to the store.
   - Check `foods/till.py`, `foods/product_names.py`, `foods/brands.yaml` and `foods/terms.py` under `backend/src/speis/`. Follow comparable stores. For bulk classifications, check `backend/scripts/build_retail_brands.py` and `backend/scripts/store_brands.tsv`.
   - Reuse the correct food or add a verified synonym in `foods/foods.yaml`. When the product represents a missing food type, add a reusable catalog entry with both languages and appropriate storage defaults. Keep varieties and brands distinct from food types. Never hard-code a receipt, price, or household answer. After changing brand inputs or catalog mappings, run `uv run python scripts/build_retail_brands.py` from `backend/` and inspect the generated diff.
5. Rerun the strict check and `uv run pytest tests/test_*_matching.py tests/test_catalog.py` from `backend/`. Check every receipt in the suite without exceptions. Run `mise run check` at the root.
6. For a single paper photo, repeat the scanner test if the parser or matcher changed. Compare `frontend/test-results/receipt-corpus/<store>-<name>.json` with the labels in receipt order. Resolve each first suggestion with `load_catalog()` from `speis.foods.catalog`. Check the counts and prices again.
7. **Before opening a PR**, require a correct first suggestion for every food and zero food suggestions for non-food rows. If public evidence cannot settle an item, finish the other rows, then ask the user about the specific label and keep the receipt pending. Never guess a food to reach 100%.

When adding a store, update `frontend/src/add/ReceiptStores.tsx` and add the store's real logo to `frontend/public/stores/`, following the **add-store** skill. Never draw a placeholder. Check the add screen, onboarding and both languages of the home page. List each store only for the import methods it supports. Verify those lists in Playwright.

## 7. Ask another agent to simplify the code

After all tests pass, dispatch a fresh independent agent to review and simplify your code changes. Include uncommitted changes with `git diff "$(git merge-base origin/main HEAD)"`. Check `git status --short` for new files that the diff omits.

- When running in Orca, follow the `orchestration` skill to spawn a dedicated Orca worker tab.
- Outside Orca, spawn a fresh subagent.

Give the simplification agent:

1. The goal and the list of modified code files.
2. Strict rules to remove dead code, collapse redundant regexes or one-caller wrappers, tighten names and comments to match repository style, preserve parsing, OCR and food suggestions, and leave redacted images, `expected.json` and verified labels untouched.

When the agent finishes, review its diff yourself and rerun the verification in steps 5 and 6.

## 8. Open the PR and merge it

1. Check `git status` and `git diff --stat` to confirm no temporary files or unredacted assets are staged.
2. Group the parser, matcher, catalog and redacted fixture changes into logical commits.
3. Push the branch and open a ready PR:
   ```sh
   gh pr create --title "fix(receipts): <short summary>" --body "<concise Why, What changed, Verification>"
   ```
   Include before and after `evaluate_generic.py` numbers whenever you changed `generic.py` or `photo.py`. In the PR and final report, give correct first suggestions over total food rows before and after, non-food mistakes, and what Speis learned. Distinguish abbreviations added to the matcher from candidates left out and explain why. Report any unresolved item explicitly.
4. Watch CI until all required checks finish:
   ```sh
   gh pr checks <pr> --watch
   ```
   If a check fails, fix it, re-verify locally, and push.
5. Before merging, pause and ask the user only if redaction safety is uncertain, an unrelated CI failure blocks the branch, or the user asked to review first.
6. Confirm the PR targets `main` and capture the verified head SHA, then squash-merge with the head guard:
   ```sh
   gh pr merge <pr> --squash --match-head-commit <head-sha>
   ```
7. Read back the merged state and confirm the merge commit landed on `main`:
   ```sh
   gh pr view <pr> --json state,mergedAt,baseRefName
   git fetch origin main && git log -n 3 --oneline origin/main
   ```
