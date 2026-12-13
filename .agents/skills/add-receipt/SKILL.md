---
name: add-receipt
description: >-
  Use this skill when the user wants to add a new receipt (photo, app screenshots,
  or PDF eBon) to the Speis corpus, make store and generic parsers read it, blank
  sensitive data while preserving receipt structure, have another agent simplify
  the diff, and open and merge the PR.
---

# Add receipt

Add a real receipt to `backend/tests/receipts/corpus/`, make Speis read it accurately, redact sensitive data without breaking receipt structure, simplify the code through a fresh agent, and land the PR.

## 1. Collect receipt details

Ask the user for any detail missing from their request. Skip questions they already answered.

- **Source files.** Path to the photo, scrolling screenshots in order, or PDF.
- **Name.** Short lowercase slug without the store prefix, such as `rossdorf-curved` or `dm-eco`. The corpus folder becomes `<store>-<name>` or `other-<name>` and must match `[a-z]+-[a-z0-9-]+`.
- **Type of paper.**
  - **Paper photo.** Single photo of a physical receipt. Note the paper condition, such as thermal white, blue or grey eco paper, curled, creased, torn, or faint print.
  - **App screenshots.** Multiple scrolling screenshots of one digital receipt.
  - **PDF or eBon.** Digital receipt PDF.
- **Store or generic.**
  - **Existing store.** One of the store keys in `backend/src/speis/receipts/stores.py` (`aldi`, `edeka`, `kaufland`, `nahkauf`, `rewe`, `wolt`).
  - **Generic.** `other`, read by `parse_generic` in `backend/src/speis/receipts/generic.py`.

## 2. Build ground truth from the original receipt

Never treat current parser output as ground truth.

1. For photos or screenshots, inspect every image directly and transcribe each bought item name, unit count, and whether items are cut off or unreadable.
2. For a PDF, inspect its extracted text from `backend/` with `uv run python -c "from pathlib import Path; from speis.receipts.pdf import pdf_text; print(pdf_text(Path('<path>').read_bytes()))"`.
3. Record the expected list of bought items (excluding deposits, empties, and voided scans) and the expected `missing` value (`null`, `items_missing`, or `amount_missing`).

## 3. Redact sensitive data while preserving structure

The repository is public. Never copy an unredacted photo or raw PDF into the workspace.

### Photos and screenshots

Run the structure-preserving redaction script from `backend/` on each image to a temporary path outside the repo:

```sh
uv run python scripts/redact_receipt.py <input-image> /tmp/redacted-1.jpg
```

The script strips EXIF and GPS metadata, preserves the ICC colour profile that `frontend/src/scanner/findReceipt.ts` relies on, and fills only the receipt paper interior below the total line (keeping one safe structural line directly below the total when present, such as Aldi's `<N> Artikel` or REWE's `Geg. Mastercard EUR ...`) plus personal or payment boxes using the local paper colour. The background and outer paper edges stay intact.

Inspect every redacted output image directly before adding it to the corpus:

1. Confirm zero sensitive data remains, including card numbers, PAN, IBAN, terminal IDs, VU numbers, TSE signatures, barcodes, QR codes, loyalty or Payback numbers, customer names, order IDs, and personal notes.
2. Confirm the redaction never extends over any border of the receipt — all physical paper edges and the surrounding background must remain untouched, with no full-width solid bar cutting across the background.
3. Verify that redaction does not affect the frontend border detection algorithm (`frontend/src/scanner/findReceipt.ts`): run it on both the original image and the redacted image and confirm before and after deliver the same receipt borders.
4. If anything sensitive survives, redaction crosses a paper edge, or border detection shifts, rerun with `--skip-below-total`, `--after <regex>`, `--cut-fraction <0-1>`, `--blank-text <regex>`, or `--blank-box x0,y0,x1,y1` and inspect and re-verify again.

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
uv run python scripts/add_receipt.py <store>-<name> /tmp/redacted-1.jpg
```

1. Read `backend/tests/receipts/corpus/<store>-<name>/expected.json` and check every row (`text`, `name`, `units`) and `missing` against your ground truth from step 2.
2. Run backend tests and linters from `backend/`:
   ```sh
   uv run pytest tests/test_corpus.py tests/test_generic.py tests/test_redact_receipt.py
   uv run ruff check && uv run ruff format --check && uv run pyright
   ```
   Also run the matching store test file (`tests/test_rewe_photo.py`, `tests/test_aldi.py`, `tests/test_edeka.py`, `tests/test_kaufland.py`, or `tests/test_wolt.py`) when you edited that parser.
3. For a single paper photo, `frontend/e2e/receipt-corpus.spec.ts` automatically includes the new folder and tests it through the scanner corner detector. Run it when the local database is available:
   ```sh
   cd frontend && pnpm playwright test e2e/receipt-corpus.spec.ts -g <store>-<name>
   ```
   If corner detection clips a line on a new paper type (such as blue or grey eco paper), fix `frontend/src/scanner/findReceipt.ts` and add a scanner unit test.

## 6. Ask another agent to simplify the code

After all tests pass, dispatch a fresh independent agent to review and simplify your code changes (`git diff main...HEAD`).

- When running in Orca, follow the `orchestration` skill to spawn a dedicated Orca worker tab.
- Outside Orca, spawn a fresh subagent.

Give the simplification agent:

1. The goal and the list of modified code files.
2. Strict rules to remove dead code, collapse redundant regexes or one-caller wrappers, tighten names and comments to match repository style, preserve exact parser and OCR behavior, and leave redacted corpus images and `expected.json` untouched.

When the agent finishes, review its diff yourself and rerun verification (`mise run check` from the repo root, or `uv run ruff check && uv run ruff format --check && uv run pyright && uv run pytest tests/test_corpus.py tests/test_generic.py` from `backend/`).

## 7. Open the PR and merge it

1. Check `git status` and `git diff --stat` to confirm no temporary files or unredacted assets are staged.
2. Commit in clean, logical commits (parser and OCR changes, redacted corpus fixture, simplification cleanup).
3. Push the branch and open a ready PR:
   ```sh
   gh pr create --title "fix(receipts): <short summary>" --body "<concise Why, What changed, Verification>"
   ```
   Include before and after `evaluate_generic.py` numbers whenever you changed `generic.py` or `photo.py`.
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
