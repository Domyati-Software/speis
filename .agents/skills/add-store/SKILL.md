---
name: add-store
description: >-
  Add a new store to Speis: a receipt parser registered for its input types, the
  store's own-label brands, learned from a scrape of its online products, in the
  brand table, and the store in the add screen,
  onboarding and home page. Use when a user brings a receipt from a store Speis
  does not read yet, or asks to support a store or import its brands.
---

# Add store

A store is supported when Speis reads its receipts under its own key, suggests the right food for its own labels, and lists it everywhere a user picks an import method. Lidl support is the worked example: `backend/src/speis/receipts/lidl.py`, its corpus folder `lidl-app`, and the Lidl rows in `scripts/build_retail_brands.py`.

Run the **add-receipt** skill (`.agents/skills/add-receipt/SKILL.md`) for the first receipt. This skill covers what add-receipt leaves out: the parser for a store with no rules, the brands, and the frontend.

## 1. Parser

1. Read one real receipt into text first: `photo_text` from `speis.receipts.photo` for images, `pdf_text` for PDFs. Check what `parse_receipt(text, PHOTO_PARSERS)` gives today. The generic parser often already reads the rows as `other`; a store parser still earns its place by naming the store, reading prices and scoping matching.
2. Write `backend/src/speis/receipts/<store>.py` after `billa.py`: header, total line, item regex, discounts, deposits, `AmountMissing` from the printed total. Derive a count OCR lost from line total over unit price.
3. Register it in `backend/src/speis/receipts/stores.py`: `PHOTO_PARSERS` and/or `PARSERS` by input type, before `OTHER`, and `STORE_NAMES`.
4. Recognise the receipt without its header. `tests/test_corpus.py` paints out everything above the first item and every word matching `STORE` in `backend/scripts/blank_header.py`; add the store's name there. Without the logo, accept only a layout signature no other store prints (Lidl: unit price before count, `zu zahlen`) plus an exact reconciliation with the total, so the generic parser still gets other stores' receipts.
5. A test in `backend/tests/test_generic.py` that uses this store's fixture to exercise the generic path must move to a store that still has no parser.
6. Add `backend/tests/test_<store>.py` with a small synthetic receipt: counts, weights, deposits, discounts, missing amount, headerless acceptance and refusal.

## 2. Own-label brands

Brands live in one table for every store (`backend/src/speis/foods/retail_brands.tsv`, no store column). Store-specific till readings go in `backend/src/speis/foods/till.py` under the store key, never in the brand table.

1. **Scrape the store's site for its products. Always, for every new store.** Web searches, the barcode table and brand pages do not replace it: they name labels but cannot show which suggestions a label's titles change. A task that asks for a small brand diff limits what you commit, not what you collect.
   - Find the JSON the shop grid loads. Open a category page in the browser and watch its network requests, or read the JSON embedded in the page (`__NEXT_DATA__`, `application/ld+json`) or the sitemap's product URLs. Use only public, logged-out pages.
   - Walk every food category (split one that hits a result cap into its subcategories) or sweep grocery nouns, keep food only, and write `{"<brand>": ["<title>", ...]}` to `/tmp/<store>.json`. Take the brand from the product's brand field. Where the site has none, take a known label at the start of the title and put the rest under `""`.
   - Start at one request per 1.5 s, honour `Retry-After` on 429, and make the scraper resume by merging into its output. Keep the scraper in `/tmp` beside its output. Product titles never go in the repo.
   - Record the run: endpoint, categories walked, requests, food titles, and titles per brand for the store's labels. It goes in the PR under Verification.
   - Expect thin data from stores that sell little food online (Lidl.de search is almost all non-food; Wolt items have no brand field). Scrape anyway and report the counts. If the site offers no product data at all, name the URLs and requests you tried in the PR and report the brand step as blocked, not done.
   Then add the store's GS1 company prefix in `backend/migrations/data/retail_barcodes_v1.csv.gz` (Lidl: `4056489`; a brand whose barcodes carry it is the store's label) and the store's own-brand pages, cited in a comment as for BILLA.
2. **Rebuild with the titles.** `uv run python scripts/build_retail_brands.py --titles /tmp/<store>.json --output /tmp/brands.tsv`, then diff against the shipped table. Expect regressions as well as wins: one store's few titles can strip another brand's default (CORNY lost `cereal_bars`). The rebuild uses titles only to detect non-food, so it adds no food brand row: SPAR's and BILLA's 2,800 brands added none. The scrape is still required: step 4 replays each label's kind on its titles, and they show which food words the store prints that the catalog lacks.
3. **Keep only rows that improve a suggestion.** Never apply the rebuild wholesale: a brand seen in `--titles` skips its archived row and drops out when its titles do not classify (the six-store sweep would have removed 1005 brands). Compare by `words()` key, take only added and reclassified brands, and reject those that lose a default or mix aisles. Replace each kept brand's row in `backend/scripts/store_brands.tsv` in place, keeping the shipped spelling, which `brand_as_food` shows users as the suggested name. `test_default_brand_rebuild_matches_the_shipped_table` requires the plain rebuild to equal the shipped table, so regenerate with no `--titles` and commit both files.
4. **Choose each label's kind by replay, not by name.** `uv run python scripts/compare_brand_kinds.py --store <store> <brand>...` replays the brand's barcode titles under another kind and prints every changed suggestion. Add a label to `STORE_BRANDS` only when the changes are right. Most themed labels stay `multi_food`: as `store_brand`, Lord Nelson tea flavours became fruit and Kania curry sauce became curry powder; only Bio Organic gained.
5. A label that sells one theme with clear product words (Lidl's pet food Max's World, Mila's World) gets a curated entry in `backend/src/speis/foods/brands.yaml`, after `Whiskas`.
6. Run `uv run python scripts/build_retail_brands.py`, read the diff of `retail_brands.tsv`, and add regression cases to `backend/tests/test_store_label_matching.py`, or to `test_austrian_brand_matching.py` for an Austrian store, each with a neighbour that must not change.

## 3. Frontend

1. Add the store to `STORES` in `frontend/src/add/ReceiptStores.tsx` with the input types it supports, German retailers first, and the store's real logo in `frontend/public/stores/<store>.svg`, as every other store there has. Take the official SVG from Wikimedia Commons (`https://commons.wikimedia.org/wiki/Special:FilePath/<File>.svg`) or the retailer's site. Never draw a placeholder or a text badge. Check that it has no script or external link, add `<title>` with the store's name, and screenshot it next to the other logos at the 20 px height `StoreLogo` uses.
2. Update the copy that names stores per input type in `frontend/src/i18n/de.json` and `en.json` (`hint`, `scanned_receipt`, and on the landing page `landing.swap.storesBody` and, for a store that sends e-receipts by mail, `landing.swap.mailBody`), then the e2e strings that quote them.
3. Add the store to `ADVERTISED` in `frontend/e2e/landing.spec.ts`, the stores whose logo the homepage must show.

## 4. Verify

From `backend/`: `uv run pytest -q`, `uv run ruff check && uv run ruff format --check && uv run pyright`, `uv run python -m scripts.evaluate_generic` (false accepts stay `0`). From `frontend/`: `pnpm biome check && pnpm tsc --noEmit && pnpm check-i18n` and the touched Playwright specs. Then add-receipt steps 7 and 8 for review and the PR. The store is not done without the scrape record from step 2.1 in the PR.
