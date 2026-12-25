# What makes Speis worth trying?

Competitive review for the German and English homepages · 23 December 2026, effort review added 24 December 2026

**Lead with what the next person in the household gets from your last correction.** A visitor can enter a date for milk, see the estimate on the household’s next receipt, then find the same carton in the fridge three days later. The reason to keep using Speis is visible before sign-up.

## What other apps already do

I reviewed public product pages, help articles and developer documentation for 16 products. I looked for what the person has to enter, what the app remembers, who benefits and what action comes next. These are documented capabilities. I didn’t test competitors’ recognition accuracy or paid plans. An omission from a product page is inconclusive.

| Product | Evidence relevant to this journey |
| --- | --- |
| [Pastro](https://pastro.app/receipt-scanner/) | Remembers corrections to dates and categories for the household’s next receipt. This is the closest overlap with the opening promise. |
| [Well Stockd](https://www.wellstockd.com/receipt-to-pantry) | Accepts emailed receipts and remembers repeated corrections to a retailer’s printed label on the same device, including the ingredient and storage place. |
| [Expireless](https://expireless.app/de/grocery-receipt-scanner/) | Shows a receipt review with proposed storage locations and category-based dates. |
| [Cooklist](https://cooklist.com/cooklist-app) | Imports purchases through US retailer loyalty cards and connects what’s at home to dinner ideas. |
| [Fango](https://fango.fi/en/press/) | Handles paper and digital receipts, shares lists and learns recurring purchases from receipt history. |
| [Mealyo](https://mealyo.de/) | Uses storage and purchase information to calculate dates, adapts to opening or freezing and updates stock after cooking. |
| [Pantry Check](https://pantrycheck.com/kb/expiring-screen/) | Groups food needing attention by expiration and offers reminders. |
| [Pantry Assistant](https://pantryassistant.app/pantry-tracker) | Offers short check-ins about what’s still there, with answers suggested in advance. |
| [Bring!](https://www.getbring.com/) | Syncs shared lists and notifies members about changes. Shared checkboxes alone are a weak pitch. |
| [SeePantry](https://seepantry.com/) | Flags items already in the kitchen and uses purchase history to anticipate shortages. |
| [Grocy](https://grocy.info/) | Supports stock minimums, shopping for missing ingredients and ranking recipes by how urgently food needs using. |
| [CoPantry](https://www.copantry.com/de/features/pantry-tracking) | Connects stocking, cooking and replenishment. Its [assistant integration](https://www.copantry.com/features/ai-assistant-mcp) also reads and changes household data. |
| [NoWaste](https://www.nowasteapp.com/ai/) | Offers pantry queries, meal planning and receipt entry from ChatGPT and Claude. |
| [Pantry Bliss](https://pantrybliss.com/assistants) | Connects the household’s own recipes, soonest-expiring ingredients and missing groceries in an external assistant. |
| [Savera](https://savera.kitchen/en) | Lets Claude check stock and propose changes, with confirmation before applying them. |
| [KitchenPal](https://kitchenpalapp.com/en/pantry-inventory-tracker.html) | Suggests dishes for expiring food and offers to [deduct ingredients after cooking](https://kitchenpalapp.com/en/faqs/recipes.html). |

## How to show the difference at each step

### Saturday · Scan once for both of you

Pastro and Well Stockd make a general claim about remembering corrections too easy to copy. Show the two things Speis learns separately. The household maps a printed line to a food. Package dates then inform that food’s estimate in a particular storage location. Changing the date in the hero changes the example receipt and Tuesday’s remaining days.

In Speis, [receipt links](../backend/src/speis/stock/links.py) can be corrected. [Shelf-life prediction](../backend/src/speis/foods/predict.py) uses the lower median of up to five recent observations for that food and place, with a manual override available. Only [eligible dates entered for unopened food](../backend/src/speis/stock/apply.py) contribute to that estimate. A receipt abbreviation can be ambiguous. Show it as a suggestion the shopper can check. A date estimate can’t establish food safety.

### Tuesday morning · What do we still have?

A printed date and an empty carton answer different questions. The milk could keep for several more days, but you just poured the last of it. Show why the fridge check would ask about it today.

Speis [learns the usual interval](../backend/src/speis/foods/predict.py) after at least four distinct stocking dates. The [fridge check](../frontend/src/ui/drift.ts) also considers when someone last confirmed the item, whether it was opened and whether the answer affects the list. The story assumes an established household. People confirm what is actually left.

### Tuesday afternoon · The household shops

Bring! covers coordination, SeePantry covers duplicates and Grocy covers minimums. Follow one carton through all three decisions. One is the household’s chosen minimum. Using the last carton adds milk to the list. The list shows a separate carton of oat milk at home, so it stays on the shelf. Confirming a matching purchase reduces or clears the outstanding quantity.

See [restocking and purchase matching](../backend/src/speis/stock/shopping.py) and [shopping trips](../backend/src/speis/stock/trips.py). The replenishment example requires a configured minimum. A store visit starts when someone signals that they’re shopping.

### Before checkout · Ask in a familiar chat

NoWaste, CoPantry and Pantry Bliss already integrate with external assistants. Give the visitor an outcome they can verify. Ask which saved dish uses today’s tomatoes, then ask for Parmesan. The same item appears on the shared list and in the recipe. A second request keeps one entry in the example.

Speis exposes [stock and dates](../backend/src/speis/mcp/tools_stock.py), [saved recipes and ingredient availability](../backend/src/speis/mcp/tools_recipes.py) and [shopping list changes](../backend/src/speis/mcp/tools_shopping.py). The homepage runs a scripted example locally. The product requires a connected assistant.

### Dinner · The recipe updates tomorrow’s fridge

Grocy already prioritizes dishes by expiry and KitchenPal lets cooks deduct food. Finish the story with what goes back into the fridge. The cook can confirm which ingredients ran out, which have some left and how many portions to keep. That gives tomorrow’s fridge check a better starting point.

See [dinner selection and stock changes](../frontend/src/recipes/model.ts) and the [finished cooking screen](../frontend/src/recipes/CookSheet.tsx). An ingredient being present doesn’t guarantee enough for every serving. The example says three of four ingredients are at home.

### Sunday · Speis asks what is still true

Stock goes wrong when someone eats without telling the app. End the story with the questions Speis asks to catch up. The visitor answers a fridge check of three foods with **Still here**, **Less** or **Gone**. Beside it stand three other moments, each in the app’s own words: the question about an older open pack after a shop, the fridge check question that rides along in the expiry reminder, and the note about food frozen for months.

See [which lots the check asks about](../frontend/src/ui/drift.ts), the [question after a purchase](../frontend/src/add/ReplacementPrompt.tsx) and the [reminder texts](../backend/src/speis/notifications/text.py). The reasons on the example cards use the app’s wording. The days in them are made up for the story.

## How much work each app asks for

Second pass on 24 December 2026, for the comparison section under the hero. I read each product’s public pages for how food gets in, what a receipt scan costs and what keeps the stock current. Nothing here was tested in the apps. “Not stated” means the page doesn’t mention it.

**Receipt scanning alone no longer sets Speis apart.** 11 of the 15 pantry apps advertise it. The homepage sells the work Speis takes away around the scan.

| Product | How food gets in | Receipt limits on the free plan | Price |
| --- | --- | --- | --- |
| [Pastro](https://pastro.app/de) | Receipt photo, image, PDF, voice. No barcode scanner, no email | 5 AI requests a week per person, shared with voice and recipes | Premium €3.99 a month |
| [Well Stockd](https://www.wellstockd.com/pricing) | Receipt photo, receipts emailed to a private address, Walmart and Target order emails, barcodes, voice | Free plan holds up to 10 foods | Pro $4.99 a month |
| [Mealyo](https://mealyo.de/) | Receipt photo, sharing from a supermarket app, barcode, voice | 4 receipt scans a month | Premium €7.99 a month |
| [Fango](https://fango.fi/de) | Receipt photo, or a digital receipt through the phone’s share sheet | Subscription after one free month | Shown only in the app |
| [Expireless](https://expireless.app/) | Receipt photo or PDF, voice, typing | Receipt scanning is part of Pro | Pro $4.99 a month |
| [SeePantry](https://seepantry.com/plans) | Receipt photo, fridge photo, barcode, voice | Subscription after a 7-day trial | Not stated |
| [Pantry Assistant](https://pantryassistant.app/pricing) | Tapping foods, receipt or shelf photo | 3 scans a month | Plus $4.99 a month |
| [Savera](https://savera.kitchen/en) | Shelf photo or video, receipt photo, voice | No free plan | €5 a month per household |
| [CoPantry](https://www.copantry.com/) | Receipt photo, pasted list | No limit stated | Free; paid plan not stated |
| [Pantry Bliss](https://pantrybliss.com/) | Barcode on the free plan, receipt and shelf scans | Scans listed under the Household plan | $34.99 a year |
| [NoWaste](https://www.nowasteapp.com/) | Barcode, photo, receipt | Included; free plan holds 500 items | Pro $6.99 a year |
| [Pantry Check](https://pantrycheck.com/plans/) | One barcode after another | No receipts | Free up to 200 items |
| [KitchenPal](https://kitchenpalapp.com/en/) | Barcode, voice, text | No receipts | $3.99 a month |
| Cooklist | US loyalty cards such as Walmart and Kroger, barcode | No receipts | Pro from $5.99 a month |
| [Grocy](https://grocy.info/) | Typing and barcode, on your own server | No receipts | Free, open source |
| [Bring!](https://www.getbring.com/en/home) | Shopping list only, no stock | No receipts | Core functions free |

### What the homepage claims, and why it holds

| Card on the homepage | Evidence | Limit of the claim |
| --- | --- | --- |
| One photo instead of 23 barcodes | Pantry Check, KitchenPal and Grocy add food one barcode or one typed line at a time | Fair only against apps without receipts. Pastro makes the same argument |
| One correction teaches the whole household | Well Stockd remembers a label per device | Pastro also remembers per household, so the card doesn’t say “only Speis” |
| E-receipts arrive by themselves | Only Well Stockd has an inbox address. No page mentions an automatic forwarding rule. Fango and Mealyo use the share sheet | Email import itself isn’t unique |
| Specialised in Germany and Austria | No reviewed page names a German or Austrian chain. Speis has a reader per chain | Mealyo, Pastro and Fango say they read most supermarket receipts, so “the only one” would be false |
| Dates are estimated for you | Expireless and Mealyo also propose dates | The Speis estimate learns from the household’s own package dates |
| The list fills itself | Pastro, Well Stockd, SeePantry, Grocy and Fango restock too | True for Speis, shown as a convenience, not as a difference |
| Cooking updates your kitchen | After cooking, Speis asks for each ingredient whether it is used up, and can store the leftover portions | No other app was checked for this, so the card makes no comparison |
| Speis asks before it is wrong | Speis asks about food nobody confirmed for a while: in the fridge check, after a shop, in the reminder and for food frozen over three months | Pantry Assistant also offers check-ins about what’s still there, so the card makes no comparison |
| Ask Gemini, ChatGPT or Claude | Well Stockd, Pantry Assistant, Savera and CoPantry connect assistants as well | Shown as a bonus card |

Each step of the story is named with one of these cards, and the picked step shows it in full above its demo: corrections with the receipt, dates with the kitchen, the list with the shop, assistants with the chat, cooking with the recipe and the questions Speis asks with a fridge check. The cards that fit no single step, email and store coverage, stand below the story with the one on when Speis is the wrong choice.

The cards compare against ways of working, not named brands. The last card says when Speis is the wrong choice: for nutrition tracking, for stores outside Germany and Austria and for receipts Speis can’t read fully.

### Price and platform are left out on purpose

Speis is moving to a free plan with a paid plan above it, and to the App Store and Play Store. The new sections therefore make no claim about price, scan limits or installing. The button “Get started free” and the answer on installing in the questions are older and stay, because both are true today. The table above shows where a free plan would have to sit to compare well: the capped free plans reviewed allow between 3 scans a month and 5 a week, and most paid plans cost between 4 and 8 euros or dollars a month.

### Not verified

- Cooklist’s website returned only a title. Its row comes from the US App Store listing.
- SeePantry and Fango show no prices on the web. Pantry Bliss’s free-plan details come from a page summary.
- No app was tested with a German receipt. Statements about German and Austrian stores come from marketing pages.

### Design references

The layout borrows patterns that recur on homepages collected on [Mobbin](https://mobbin.com/explore), among them Yellowbird, MANA, Graza, Slush, Maxima, Superr, Busy Bee, Cash App, Wise and Duolingo: display type that fills the screen with stickers over the letters, colour-blocked sections with one dark band, rotated stamp badges, marquee dividers and oversized pill buttons. The comparison as one big number per side follows Humble, Titan, David and Pitch. From PostHog’s site come only three small touches: buttons that press down, highlighter marks and a candid note about when the product doesn’t fit. The story as a list of steps beside one demo follows [Mural](https://mobbin.com/sites/sections/94100049-8b7d-4b4a-a114-bde6f6dd71f5), [Lyssna](https://mobbin.com/sites/sections/44e1eb5f-e08c-43ef-9f88-7dadf21e8160), [1Password](https://mobbin.com/sites/sections/9c7a270b-d8e5-4856-adc0-92907d5ede8b) and [incident.io](https://mobbin.com/sites/sections/0e8ee7bc-4aa3-4f1b-805f-89117f5d5d68).

## What to validate with visitors

After one pass through the demo, ask what the household sees on its next scan, why Speis asks about milk before its date and where the Parmesan ends up. If people recall only a receipt scanner or a chatbot, the household benefit needs to be clearer. Treat these as research questions until tested with users.
