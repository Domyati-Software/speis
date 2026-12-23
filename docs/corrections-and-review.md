# Corrections and shared links

This document designs how a household corrects what a barcode or a receipt line was matched to, and how the maintainers turn those corrections into knowledge every household gets. It is a design, not built yet. It follows [the design draft](design.md) and [the technical design](technical-design.md).

## Why

An Aldi line `MEERSALZSCHINKEN` is ham, and Speis offered salt. A measurement on held-out receipts put matching without AI at about 70 % of food lines right, against 63 % today. The lines it still misses lack product knowledge, not German grammar: Patros is feta, Gerolsteiner is water, a Maggi range is a soup. Households already teach Speis these facts, one link at a time, and the knowledge stays in that household. This design makes a correction quick, keeps it private to the household, and lets a maintainer move the good ones into the shipped catalog after review. It uses no AI and costs nothing to run.

## Words

- A **household link** is what `barcode_aliases` and `receipt_aliases` hold today: this code or line is this food, or not food, for this household.
- A link is **picked** when a member chose the food: another food than the one offered, a food for an unknown code or line, **Not food**, or a fix after the fact. It is **kept** when the member added what Speis offered.
- A **shared link** ships with the app in `backend/src/speis/foods/links.yaml` and applies to every household. Only a merged pull request creates one.
- A **report** is one household's latest answer for one code or line, without anything that says who or what they own.

## Scope: the household, not the user

A link belongs to the household. Stock is the household's: when Anna scans a jar and Ben scans the same jar, both must add the same food, or the household gets two lots for one thing and the shopping list goes wrong. The phone's offline alias cache, Alexa, and receipts by email all work per household too. "Only for that user" therefore means "only for that household": no correction reaches another household until a maintainer promotes it.

- **A member leaves.** The links stay, like the stock. A link made by a deleted user shows "a former member".
- **Two members disagree.** The last link wins, as it does today. **What Speis remembers** shows who linked it and when, so the household sorts it out at the table. The report holds one answer per household, the latest.
- **A user is in two households.** Each household has its own links. A fix in the parents' household does not change the user's own.

## The user side

Correcting takes two taps and a search, and every way in reuses **Not this?**, **Not food**, and **This is food**.

**While adding.** The scan sheet has **Not this?** and the receipt row form **Change food**. A known code adds at once without a sheet, so the newest row in "Scanned this unpack" gets **Not this?** when a remembered code added it. Older rows and rows added from a sheet do not: the member already saw what they became, and the lot's long press still fixes them. Picking a food there moves the units to the picked food, links the code again, and shows undo.

**After the fact, from the lot.** A long press on a lot (Eat soon, Stock, a batch row) offers **Not Milch?** (**Nicht Milch?**, under "From a REWE receipt" or "Scanned: …0613") when the lot was added from a code or a receipt line, even in a household with one place, where the sheet otherwise has nothing to offer. The food page's lot card shows the same line with **Not Milch?** next to it, so the fix is in plain sight there too. It opens the food search with "Pick another food". Picking moves the lot to that food, keeps its date, place and variety, and links the code or line to the new food for next time. Undo takes both back. For a receipt line the sheet also offers **Not food**, which takes the lot out of stock and marks the line, with undo. A lot that was added by tapping a tile has no code, and the sheet does not show the action. For a code, **Not food** forgets the link instead, since a code has no not-food link; the lot leaves stock the same way. A lot carries the code or line it came from (see Data model), so the long press finds its link without the network.

**After the fact, from the food.** The food page lists "Speis recognizes it by" (**Erkennt Speis an**): up to three codes and lines that add this food, each opening the same sheet as in the list, and **Show all** opens **What Speis remembers** filtered to that food. This is where someone who wonders why the salt jar has ham in it finds the line. The prototype showed that a list of three is as small as a count sentence and saves a tap, so it replaced the count.

**What Speis remembers** (**Was Speis sich merkt**) opens from the Household screen, whose row says how many links there are and how many are guesses ("6 remembered · ? 2 guessed"). It lists every link of the household with a search field and the filters **All**, **Receipt lines**, **Barcodes** and **Shelf lives**, in two sections: **Guessed, please check** first, then **Chosen by you**, each newest first. Guesses come first because they are the links most likely wrong. A row shows:

- the description: the variety the code was linked with, else "Code …1621"; for a line, the printed name and the store's logo ("MEERSALZSCHINKEN · Aldi"). An Aldi line's key is its article number, and nobody knows what `ALDI 317329` is, so the backend never names a line by it: a link made before links kept the printed name is named by its variety, which started as that name, and one with neither, or whose name OCR lost, has no name (`null` in `GET /receipts/links`). The app calls it "Aldi-Artikel" ("Was ist dieser Aldi-Artikel?" in the search);
- the food tile, or **Not food**;
- who linked it and when ("Anna · 3 Dec"), and a **?** on a kept link, since that was Speis's guess.

A tap opens a sheet that shows what the code or line becomes now and who linked it ("Speis guessed, Anna kept it today"), then offers **That's right** for a guess (it becomes the member's pick), **Another food** (or **This is food** for a not-food line), **Not food** for a line, and **Forget**. **Forget** deletes the link with undo, so the next scan or receipt asks again. Changing a link never changes stock already added; the lot's long press does that.

The list also shows every **shelf life** Speis learned from the household's typed dates, one row per food and place: "Milch · Kühlschrank", then "~ 9 days · learned from the last 3 dates you entered". Under **All** they follow the links in their own section, the search finds them by food or place, and the food filter applies. A tap opens a sheet with what Speis learned, **Go to the food**, and **Forget**, which sends `forget_shelf_life` with undo, so the estimate in that place goes back to the built-in one. The Household row counts shelf lives with the links.

## What a correction records

Every link a member confirms writes the household link as today, plus three fields: `linked_by`, `linked_at`, and `picked`. When the household shares its reports, the same transaction also writes a report. A report holds:

- the source: barcode or receipt line, and the store for a line;
- the key: the barcode, or the receipt text key (`ALDI 317329`), and the printed name (`MEERSALZSCHINKEN`);
- what Speis offered first, and which rule offered it: shared link, receipt word, Open Food Facts, search, or nothing;
- what the household chose: a catalog food's key, **Not food**, or a custom food with its name normalized;
- whether it was picked or kept;
- the catalog version that offered it, and the week.

A report never holds, and nothing that reads reports ever sees: who linked it, the household's name or members, the variety (people type it), the stock, dates, places or quantities, the other lines of the same receipt, or the exact time. A code of restricted circulation (EAN-13 starting 20 to 29, UPC starting 2 or 4) holds a store's own article or a weighed price, so it is never reported. A line without a key is never reported either.

## Consent and retention

The Household screen has **Help match foods** (**Beim Erkennen helfen**), on by default: "Speis shares which food you pick for a barcode or receipt line, so it gets them right for everyone. Never who you are or what you have." Any member can switch it off. Switching it off deletes the household's reports at once. The maintainers already run the database that holds every household's stock, so the line that matters is what leaves the server: only counts per code or line do, and only the promoted facts ever reach the public repository.

A report is replaced by the household's next answer for the same key and deleted 12 months after its last change. Deleting a household deletes its reports. Weekly counts (see Measuring) hold no household and stay.

## Data model

```sql
-- where a lot came from; copied by move, freeze and split
lots (..., barcode text, receipt_text text)

-- household links: three new fields each, two more for lines
barcode_aliases (
  ...,                                    -- household_id, barcode, food_id, variant, pack_size
  linked_by uuid references users on delete set null,
  linked_at timestamptz not null,
  picked boolean not null                 -- a member chose it; false: kept what Speis offered
)
receipt_aliases (
  ...,                                    -- household_id, text, food_id (null: not food), variant
  linked_by uuid references users on delete set null,
  linked_at timestamptz not null,
  picked boolean not null,
  store text,                             -- rewe, aldi, ...: the store it was last linked from
  name text                               -- the printed name, for the list; equals text except Aldi,
                                          -- and null for an Aldi line whose name is not known
)

households (..., share_reports boolean not null default true)

link_reports (
  household_id uuid references households on delete cascade,   -- for one vote and deletion only
  source text not null check (source in ('barcode', 'receipt_line')),
  key text not null,                      -- the barcode, or the receipt text key
  store text,                             -- receipt lines only
  name text,                              -- receipt lines only: the printed name
  offered text,                           -- catalog key or 'not_food' offered first, null: nothing
  offered_by text not null,               -- shared, word, off, search, none
  food text not null,                     -- catalog key, 'not_food', or 'custom'
  custom_name text,                       -- lower(unaccent(name)) of a custom food
  picked boolean not null,
  catalog text not null,                  -- hash of foods.yaml and links.yaml that offered it
  week date not null,                     -- Monday of the week of the last change
  primary key (household_id, source, key)
)

match_counts (                            -- no household, kept forever
  week date, source text, store text,
  offered_by text,                        -- the rule that answered
  outcome text,                           -- kept, replaced, corrected_later
  count int not null,
  primary key (week, source, store, offered_by, outcome)
)
```

Commands change in three places:

- `add` gets an optional `barcode` or `receipt_text`, and the lot keeps it. A first draft kept an `origin` only on the `add` event, but a lot moves, merges and splits after it is added, and the phone needs the code offline for the long press, so the lot carries it. Two lots that merge keep the first one's code or line. An `add` with a code that is no valid barcode keeps its units and drops the code, since the units arrived either way.
- `link_barcode` and `link_receipt_text` get `picked`, and a line gets `store` and the printed `name`. Phase 2 adds `offered_food_id` and `offered_by`; the phone knows both when it links. A relink keeps the report's first `offered`, so a late fix shows what Speis got wrong.
- New `set_food` (lot, food) moves a lot to another food and relinks its code or line as picked, in one undoable event. A food of `null` takes the lot out of stock: a line is linked as not food, a code is forgotten. It is not counted as thrown away. New `forget_link` (source, key) deletes a link.

Links from before this change get `picked = true`, and `linked_by` and `linked_at` from the newest `link_barcode` or `link_receipt_text` event for the key, if there is one. Speis cannot tell what it offered back then, and counting an old link as picked means phase 4 never drops it in favor of a shared link.

`match_counts` grows by one when a household links a key the first time (kept or replaced), and by one `corrected_later` when it later picks another food for a key it had kept.

## Precedence

The backend answers a code or line in this order and stops at the first answer:

1. **Household link.** `Known`, or `NotFood` for a line. A picked link and a kept link both count here.
2. **Shared link** for this exact code, or this store and line text. `Suggested` with `sure: true`: the receipt row shows no **?**, and a code still opens the sheet on its first scan in a household, so the household sees the product name once.
3. **Receipt word** (lines only): a word or abbreviation in `links.yaml` such as `GEROLST` → water or `PATROS` → feta. `Suggested`, with **?**.
4. **Open Food Facts** categories for a code, **food search** for a line. `Suggested`, with **?**, as today.
5. Nothing: `Unknown`.

`links.yaml` ships with the build. Each process loads it once, like `foods.yaml` in `foods/catalog.py`, so a new shared link reaches every household with the next deploy. A household's picked links never change. After a deploy, `sync-foods` deletes every **kept** link that disagrees with a new shared link: the household only accepted Speis's guess, and Speis now knows better. The next receipt then shows the shared answer. Lots already in stock stay as they are.

## The review side

The maintainers review. There is no admin page: it would need a maintainer role and its own sign-in rules for a task done once or twice a month by a developer.

1. **Export on the server.** `litestar speis links export > evidence.json`, run as a Coolify one-off command, groups the reports and writes counts only: no household id, no user. Custom food names appear only when three households typed the same one; others count as "a custom food". Keys already in `links.yaml` or under `rejected` are left out unless households corrected them.
2. **Review on a laptop.** `uv run python scripts/review_links.py evidence.json` writes `review.md`. For each barcode it fetches the Open Food Facts name and categories, slowly, from the maintainer's machine. Each candidate comes with its evidence and a ready YAML line. The maintainer works through it, alone or with an assistant, and edits `links.yaml` and `foods.yaml`.
3. **A pull request.** `feat(foods): shared links from week 49`. Its body lists each promotion with its counts ("MEERSALZSCHINKEN, Aldi: ham, 4 households, 3 picked; Speis offered salt"). CI runs the matching score, and the body quotes before and after. Merging and deploying is the promotion. Rejected candidates go under `rejected` with their key and food, so the next export hides them.

`review.md` sorts candidates into sections, strongest first:

- **Shared links households corrected.** Any household that picked another food than a shared link. First, because a wrong shared link misleads everyone.
- **Exact links.** One code, or one store and line text. Strong: three or more households, at least 80 % on one food, and at least two of them picked it, because a kept answer is weak evidence (people tap **Add 16 items** without reading). Medium: two households agree. One household is listed only when it picked against a **?** suggestion, and then as weak.
- **Words.** A word that appears in three or more different keys, all linked to one food: `GEROLST.` in `GEROLST. MEDIUM` and `GEROLST. NATURELL` → water. These generalize to lines nobody has linked yet.
- **New foods.** A custom food name typed by three or more households, and the codes and lines linked to it: a missing catalog food, or a missing alias of one.
- **Open Food Facts categories.** A category that the reviewed codes of one food share, which `off_categories` lacks.
- **Conflicts.** One key, two foods with two households each. Usually a line that names a range (`MAGGI FIX`), so it stays unshared.

A promotion produces one of:

| Evidence | Change |
| --- | --- |
| One code, one food | `links.yaml` `barcodes: {"<ean>": water}` |
| One store and line | `links.yaml` `receipt_lines: [{store: aldi, text: ALDI 317329, food: ham}]`, or `food: not_food` |
| A word across lines | `links.yaml` `receipt_words: [{word: GEROLST, food: water}]` |
| A spelling or other-language name | `foods.yaml` alias; a brand never becomes an alias, since search and Alexa read aliases |
| A category | `foods.yaml` `off_categories` |
| A missing food | a new `foods.yaml` entry |
| Wrong or unclear | `links.yaml` `rejected: [{source, key, food}]` |

## Abuse and mistakes

- Nothing one household does changes another's answers until a maintainer merges a pull request.
- A household has one vote per key; answering again replaces its vote. Linking a thousand codes wrongly makes a thousand single-household candidates, which the review shows as weak.
- The export counts, per candidate, the households under 30 days old, so a burst of new accounts stands out.
- The reviewer checks each code against its Open Food Facts name, and the CI score must not fall.
- A shared link that turns out wrong shows up at the top of the next review, and a revert removes it. A household that corrected it is already fine, because its picked link comes first.
- A household's own mistake stays its own, and **What Speis remembers** fixes it.

## Measuring

**A score in CI.** Each row in a corpus `expected.json` gets `food`: a catalog key, `not_food`, or nothing when the row has no label. The 375 lines the arena labelled, with their dev and test split by receipt, move into the repository the same way. `tests/test_matching.py` matches every labelled row with no household links and prints right, wrong and missed per store, twice: with all of `links.yaml`, and without its exact `receipt_lines`, because an exact link learned from a corpus receipt scores that receipt by heart. Only the second number shows knowledge that generalizes. The test fails when either number falls below `matching-baseline.json`, and a promotion PR raises the baseline.

**Live, per week.** `litestar speis links stats` prints from `match_counts`, for the last eight weeks, per source and store: the **first-time hit rate** (kept, less corrected later, over all first links of a key in a household), the share answered by each rule, and the share that was `Unknown`. After a promotion deploy, the hit rate should rise and the share answered by shared links should grow, while `corrected_later` on shared links stays near zero.

## Phases

1. **Fix it yourself.** The lot's `barcode` and `receipt_text`, `set_food`, `forget_link`, the new link fields, **Not Milch?** on the long press and the lot card, **Not this?** on the newest "Scanned this unpack" row, the food page's list, and **What Speis remembers**. Done when an end-to-end test adds `MEERSALZSCHINKEN` as salt, fixes it to ham from the lot, and the next receipt shows ham; and the list shows who linked it.
2. **A score.** Food labels in the corpus and the arena lines, `test_matching.py`, the baseline. Can ship next to phase 1. Done when CI prints today's numbers, about 63 % on the test split.
3. **Reports.** The link command fields, `link_reports`, `match_counts`, **Help match foods**, `links export` and `links stats`. Done when tests show the export has no household id, user, variety or restricted code, switching off deletes the household's reports, and `stats` prints a week.
4. **Shared links.** `links.yaml`, its loader, the precedence above with `sure`, `sync-foods` dropping disagreeing kept links, `review_links.py`, and the first promotion PR. Done when the score rises in that PR, a test household with a kept link to salt gets ham after sync, and one with a picked link to salt keeps it.
5. **Later.** Proposals for `off_categories` from the reviewed codes, and contributing strong barcode facts back to Open Food Facts by hand.

## Open questions

- **Household or user scope.** The request said user. Recommendation: household, for the reasons under Scope. A per-user layer would make one jar add two foods depending on who scans it.
- **Opt-out or opt-in.** Recommendation: opt-out, on by default, explained on the Household screen. With a few dozen households, opt-in yields too few reports to group. Opt-in is the choice if Speis opens to the public; it changes one default.
- **Should a shared code add at once?** Recommendation: no. `Suggested` with `sure` costs one tap on the first scan per household and shows the product name, which catches a wrong shared link before it reaches the stock.
- **Store the product name for the list?** Recommendation: no, as today. The variety is filled from it and serves the list; a code with no variety shows its last four digits.
- **Thresholds.** Three households and 80 % only sort the review. With few households, a maintainer may promote a single picked report after checking the product, and says so in the PR.
- **Aldi article numbers.** Aldi Nord and Aldi Süd may number the same product differently. Recommendation: keep one store key `aldi` until the corpus holds an Aldi Nord receipt, then split it.
- **A promoted new food and a household's custom food.** Recommendation: they stay separate. Merging a custom food into a catalog food moves stock and recipes and is a feature of its own.
- **Contributing to Open Food Facts.** Recommendation: by hand, later, only for codes with strong evidence where Open Food Facts has no category. Never automatic.
