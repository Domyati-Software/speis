# Speis design draft

Speis is a progressive web app (PWA) that tracks the food in a household's pantry, fridge, and freezer. It installs to the home screen on iOS and Android. It runs as one container on a Coolify server. The backend is Litestar. The frontend is React. The UI is in German and English.

This document is a draft for discussion. Sections marked "Open" are decisions that are not made yet.

The [technical design](technical-design.md) explains how the app is built. Where the two documents differ on schema or API details, the technical design wins.

## The problem to solve

Most pantry trackers fail for one reason. Data entry costs more effort than the user saves, so the user stops entering data. After two weeks the app no longer matches the shelf, and the user stops trusting it.

Every design choice below serves one goal: adding an item and using up an item each take less than five seconds. If the app meets that goal, the inventory stays accurate, and the useful features work. Those features are "what expires soon", "do we have X", and the shopping list.

## Decisions so far

| Question | Decision |
| --- | --- |
| Who uses the app | Households. A user belongs to one main household and any number of secondary households. |
| Quantity | Presence plus a level: full, half, or nearly empty. Never grams. |
| Expiry kind | Each date is either use by (hard, bin it after) or best before (soft, check it). |
| UI | Follow the [Speis design system](design-system.md) for shared styles and controls. See [the unpack flow](#adding-things-the-unpack-flow) for the behaviour of the add screen. |
| Login | Google sign-in. |
| UI language | German and English. |
| Database | Postgres as a Coolify-managed database. |
| Voice input | An Alexa custom skill for German and English. It links to a household, not to a user. |
| Food granularity | Generic foods, such as "Milch" or "Joghurt". No brands, no package sizes. |
| Add methods | Scan a barcode, or pick a food from the household's frequent foods. A barcode always resolves to a generic food. |
| Current household | The user picks it. Stock, search, and the shopping list always show the current household. |

## Households

A household is the unit that owns everything: locations, custom foods, stock, and the shopping list. Users do not own stock. Users are members of households.

- Each user has exactly one main household.
- A user can join other households as secondary households, for example the parents' home.
- The user picks the current household with a switcher in the header. Every screen shows the current household only: stock, search, the "use soon" list, and the shopping list. Every add goes into the current household.
- The current household is part of the URL: `/h/{household_id}/...`. Links and browser history therefore always point at one household.
- At start, the app opens the household that was current last time on this device. On a new device, or if the user left that household, the app opens the main household. A weekend at the parents' home stays on their household until the user switches back.
- Expiry notifications default to on for the main household and off for secondary households. Each member can change this under **Household**. Turning expiry reminders off for the main household requires checking a box and confirming. Other households and fridge check reminders (`notify_check`, on by default for new memberships) use a single switch.
- On first sign-in, the server creates **Home** or **Zuhause** and makes it the main household. When the original owner finishes setup, the server personalizes that name if nobody has renamed it. Existing households keep their names.
- A member joins a household through an invite link. Anyone who opens the link by the end of the next day in the household's timezone can join, so one link posted in a group chat brings in everyone there. The link lasts one to two days.
- A member can make any of their households the main household.

Roles stay minimal. An `owner` can invite members, remove members, and rename or delete the household. A `member` can change the stock and the shopping list.

The **Household** screen opens from the gear on **Home**, and its back button returns there. It holds everything about the current household: its name, the members and the invite code, the places (fridge, freezer, cellar, …), your other households, and a button to leave. An owner can let another member manage the household too, which is how the last owner hands it over before leaving. Every member can add, rename, reorder, and delete places; a place with food in it cannot be deleted. The rules for leaving show next to the button before anybody taps it.

Destructive actions never ask "are you sure?". They happen at once and show **Undo** for five seconds. Leaving a household, removing a member, and deleting a place reach the server only when the undo time is over.

## Adding things: the unpack flow

People add food in batches. They come home with a bag and unpack six to fifteen things in a row, often with one hand. A camera takes a second or two to start and to focus, and a barcode is often creased, wet, or on the curved side of a bottle. The add screen must therefore never make anybody wait for the camera, and it must never depend on the camera.

The add screen is an unpack session, not a single scan:

- **The screen is usable at once.** The bottom sheet, its search field and the shopping list render before the camera starts. Shopping list items have the same food illustrations as Inventory. A typed item with no matching food has a basket icon. The camera area shows a calm placeholder until the first frame arrives. Nothing waits on the camera.
- **The camera starts once per session.** It stays on between items. Adding an item does not restart it. The session ends when the user closes the screen or after two minutes without a scan, to save battery. The camera pauses while a receipt list covers it.
- **A scan never interrupts.** A code the household has scanned before is added at once, with the estimated date, and lands at the top of "Scanned this unpack" marked "just now". A scan of that code again adds one more unit to the same row, so three yogurts are three beeps. A code that Open Food Facts maps to a food, and a food tapped in the grid or found by search, fill the bottom sheet first: the item, a card with the estimate ("~ 7 days, estimated, usual for dairy, best before") and an optional **Set real date**, and the usual location. Tap **Add** for a food from search or the grid. For a barcode, tap **Add & scan next**. A second scan of the same code while the sheet is open adds one more unit; a scan of a different code saves the open item first, and so does closing the screen or **Done, 6 items added**; only the **×** next to the add button drops it.
- **Dates are optional.** Every row in "Scanned this unpack" has **Set date**, which opens "What does the package say?" with Today, +2 days, +1 week and a month calendar. Saving there sends a `set_expiry` for that lot, which makes the date exact and teaches Speis the product's real shelf life.
- **A scan gives clear feedback.** A short vibration where the phone supports it, a sound, and the scan frame turns green. The user then looks at the packages, not at the screen.
- **The user can always get out of the camera.** The search field at the top of the sheet searches foods in place: the matches replace the grid or the list, the camera goes away, and the dock slides down until the field is left. A new food is offered only once something is typed that no food is called. The sheet shows the shopping list as dashed chips, "From your list" before the first add and "Still on your list" after it; one tap adds that food and takes it off the list. Anything not bought stays on the list. Most fresh food has no barcode, so these two paths are as important as the camera.
- **The camera and a grid, no switch.** Add opens on the household's frequent foods and a search, with the camera off. A dock in the thumb zone holds the ways in. Until a member's mail has reached the receipt address, a slim row on top asks to **Get eBons by mail**; it goes for good once one arrives. **Import eBon (PDF)** follows, because one receipt adds a whole shop, with the stores it reads. **Barcode** turns the camera on (so does dragging the grab bar down) and **Receipt photo** opens the receipt scanner. Once the camera is on or something is added, the dock shrinks to one row of the three. The sheet lists added items above the frequent foods grid. Leftovers come from cooking a recipe. A dish is a custom food in the leftovers category, always use by ("~ 3 days, use by" in the fridge, "~ 3 months" in the freezer), counted in portions, and carries the pot mark on its tile everywhere.
- **An unknown barcode is named once.** A code that neither the household nor Open Food Facts knows opens "New product": the name (prefilled with the Open Food Facts product name when there is one), and the required category directly below it. While no category is chosen, the field says that it is missing and that it sets the shelf life and date type, and offers matching categories as one-tap suggestions. Speis never picks one by itself. The main button always names and does the next step: **Enter a name**, **Shorten the name**, **Choose a category**, then the action itself, so nobody gets stuck on a greyed-out button. "Or is it one of these?" lists matching foods below and folds away once a category is chosen. The category brings up the place and the estimate card ("~ 4 days, check it" for best before, "~ 2 days, use by" for meat) with an optional row for the printed date. **Add & scan next** creates the food, adds it and links the code, so the next scan adds it at once. A name typed in search that matches no food opens the same screen without a code.
- **The app is honest when the scanner struggles.** After five seconds with a code in view but no read, a hint suggests searching instead. If the camera permission is denied, the camera area explains how to allow it, and the rest of the screen still works.
- **The app shows what it read.** After a first scan, the sheet shows the product name from Open Food Facts, without its brand, as a hint, for example "Schlagsahne 30 %, 200 ml", next to the food it maps to, "Sahne". **Not this?** picks another food. The app does not store the product name.
- **A receipt opens as a list.** **Kassenbon einlesen** reads digital PDF receipts from REWE, Nahkauf, Kaufland, EDEKA, BILLA Austria and Wolt Market. The logos sit next to the button. **Foto oder Screenshots vom Bon** opens a receipt scanner for a photo of a paper Aldi, REWE or Austrian BILLA receipt, upright, sideways or upside down. Like a document scanner, it outlines the receipt it sees in the camera, on white paper or grey eco paper, so the user sees what it caught before taking the photo. The shutter shows the photo with the receipt's four corners, which the user can drag onto the receipt's corners, and **Bon lesen** reads the receipt flat and cut from the table. **Neues Foto** goes back to the camera. **Aus der Galerie** in the scanner picks a photo taken earlier, which opens on the same corners, with **Anderes Foto** in place of **Neues Foto**, or the screenshots of a receipt that the EDEKA app shows only on screen, several at once in the order they were taken, which it reads as they are. Without a camera, the gallery still works. A line under both buttons says which works where. Either way Speis shows the receipt as a list in place of the camera, one row per food line in receipt order. Deposits, empties, and discounts never show up. Aldi prints a line once per item, so an item bought twice is one row with two units. When all prices are readable and fall short of the printed total, a card normally shows **Read**, the gap in amber and **Total**. If one misread digit can explain the gap on a photo, the card shows the difference quietly (“Preise ergeben 0,60 € weniger”), the total and the photo. A printed count such as Aldi's “35 Artikel” checks for missing items independently. If it agrees with the rows, an amount discrepancy alone gets a quiet note. When prices on the photo are unreadable the card says how many (“2 Preise nicht lesbar”) and shows the printed total if known. It omits the partial sum. On a photo, an overshoot also gets a quiet note. A price note alone never asks for confirmation. An unreadable price is missing from stock and spending only for its own item. When the prices contradict the total, or a price stands on no item's line so that they may have shifted, they stay visible for review and none of them counts. PDFs, forwarded eBons, shortcuts and model reads keep the prices they did read. A free item shows 0,00 €. With no issue to review, the printed total sits under the line count. Each row shows the food, below it the receipt text, and then the estimate and usual place ("~ 7 days · Fridge"). A variety that differs from the receipt text stands behind the food ("Ketchup · POR."). A badge on the picture has the units printed on the receipt ("2 Stk x" is two). On the right is the amount printed for all units. Three for 1,00 € still show 1,00 € after a quantity edit. A line with no readable price or one added by hand leaves it out. A line the household linked before shows its food. Any other line gets the food whose name comes closest, marked with an amber **Guessed** tag next to its name, so a wrong guess stands out. Under the price, **Change** opens the food search for that line. On a narrow phone the buttons keep their labels on one line and omit decorative icons to make room. A row shows its receipt text in full, never cut off, so the user can tell a wrong guess from the row. Every row with a food starts checked, and unchecking it leaves that line out of this receipt.
  - Tapping a row with a food opens the same form as a scan: **Not this?** (**Change food** under a receipt line's text), units, the estimate card with **Set real date**, and the place. **Done** returns to the list. A food picked for a line is picked for every line with the same text.
  - When correcting a match, the original receipt line stays above the search field. Results pair the food illustration with a short clue or its category and usual storage. **Change** lets you pick again before saving.
  - A line with no close food sits at the top under **Needs a food**, unchecked. Under the printed line sit its answers as buttons of one size: **Choose** and **Not food** side by side, and above them a suggested food when Speis has one. Only the likeliest is green: the suggestion, or **Choose** without one. Tapping the row or **Choose** opens the food search, which shows the receipt text under its title ("On the receipt: PATROS NATUR 150G"). The search starts with the line's words, without amounts such as "150G", when they find a food, and the matches come before a new food named after the line. When the words find nothing, the search starts empty with the frequent foods, so a field that offers only a new food named after the receipt never opens. **Change** on the row and **Change food** in its form open the same search for a row with a food, starting with its words only when they find a food other than the one it has. Picking a food checks the line. A search with no match leads to **New product**, with what was typed as its name; adding there creates the food, picks it for every line with that text, and returns to the list, and **Back** returns to the list unchanged. Its row has **Not food** as well.
  - Not everything on a receipt is food. **Not food** in the form, or in the search that **Change** and **Change food** open, marks a line such as a carrier bag or detergent, and the household remembers it. On later receipts the line sits under **Not food** at the bottom, collapsed and unchecked, and **This is food** takes it back.
  - **Add 16 items** adds every checked row with its estimate, remembers each food the user picked for a line the same way it remembers a barcode, and returns to the scan screen, where the items show in "Scanned this unpack" and the counter, each with undo. Speis saves every receipt it read with at least one line as a waiting receipt in the same request that reads it, so a receipt survives a closed tab or a lost answer. **Review later** closes the review and says the receipt is saved. Closing asks first: **Keep reviewing**, **Review later**, which keeps the receipt waiting but not the changes made in this review, and **Throw receipt away**, the one destructive choice. Adding the items or throwing the receipt away takes it off the waiting list for everyone, and a receipt is added only once even when two phones open it. **Undo** after adding puts it back on the list. The list replaces any receipt still open, and a scan does nothing while it is open.
  - **The first receipt explains its review.** On a new household's first receipt the review has **How this works** below the list, folded to one line with the current step ("Step 2 of 3"). Tapping it opens its three steps: **Match missing foods**, **Check guesses** and **Add to stock**. Each step counts what is still open, and only the current step says how. Closing it, or adding the receipt, ends it on this device, and taking that receipt back brings it back. A receipt whose food is all in the stock already opens without it, and so does the correction of an eBon that was added automatically. With nothing selected, the last step says so. In every review, a line whose food or variety you chose says **Remembered for the next receipt**, as long as adding the receipt saves that choice.
  - **The first receipt gets a recap.** A new household's first receipt is the moment Speis starts to be useful, and a five-second message does not show that. So that receipt, once, ends on Home with a card on top: how many items are in, how many went to each place, and what has to go first ("Zuerst dran: Sahne, 31. Dez."). The card asks for nothing and blocks nothing. It is gone on the next screen, and taking the receipt back takes it along. Every later receipt stays as it was, and a household that has already tracked 50 items never sees the card.
  - **Check items and prices on the photo.** When items may be missing or prices need checking, the review has a switch between **List** and **Photo**, and the card above the list has the photo in small, which opens it. A swipe to the side switches too. The photo has an outline over every line Speis read, tilted with the paper, so the lines without one stand out. The outline is green for a checked food, white and dashed for an unchecked one, amber for a line without a food and grey for one that is no food. **Blur read**, a button on the photo, fades what was read. Tapping an outline frames it and shows its row below the photo, with the price, **Edit**, **Change** and **Not food**. The three buttons fit one line even at 320 px. Under the photo a bar says what is missing ("0,44 € fehlen", "8,12 € von 8,56 € gelesen").
  - **Missing items are added beside the photo.** Only a possible missing item puts **Add missing** at the end of the list. The bar under the photo always offers it, even when only prices need checking. It opens the food search over the lower half, without the keyboard, so the photo stays in view and scrolls. Until the search closes, no other row or outline opens. The food becomes a row marked **Added by hand**. The card then says how many were added by hand and drops the amber row once nothing is missing, or counts the missing items down. If an item count or amount is still missing, **Add** asks the member to check the receipt before continuing.
  - **Later keeps the photo.** Whoever reopens the receipt from the waiting list, on any device, finds the same photo view. The photo loads with the list, and the list, the card and **Add missing** work without it. If it cannot be loaded, the photo view says so and offers to try again. Throwing the receipt away deletes its photo immediately. A waiting receipt expires after 14 days. After adding, nobody can open the photo. **Undo** within 24 hours restores it with the receipt. At 24 hours Speis deletes the photo and later **Undo** restores only the receipt.
  - Reading a receipt needs the network.
- **Basket items wait for confirmation.** When you unpack a shopping basket, Speis warns you before you leave with unsaved items. If you leave, your edits are lost and the items stay in your basket. Items already added to inventory stay there.
- **Home offers the basket.** People open Speis on Home when they are back from the store, and nobody looks for the basket at the end of the Shopping tab. While checked entries wait, Home shows one row above **Eat soon**, "2 Sachen warten im Korb · Jetzt auspacken", which opens the same unpack screen. It has nothing to close or set up and goes away once the basket is unpacked. It stays hidden while someone else is at the store, as their basket is still filling. Your own trip does not hide it: you may be home while it still runs.
- **A counter shows progress.** "6 items added" at the top confirms that the scans landed. Once something came off the shopping list, it reads "3 of 8 from your list" instead. Tapping it lists the session's items, each with undo. **Done unpacking** closes the screen.

## The first minutes

Choose English or German on the welcome screen. The default names for the fridge, freezer and pantry follow each member’s language until someone renames them.

The store logos autoplay even when the device requests reduced motion. On touchscreens the pause button sits beside the logos. With a mouse or keyboard it appears on hover or focus. The scan preview shows its result immediately with reduced motion.

The optional practice session uses a sample receipt on screen. After the scan it leads with what Speis already read, “Speis recognized 7 of 11 items”, above the lines that still need a decision. Fix any line right away, or tap **Review 4 items** and the guide leads through the ones still open. The button counts down with each fix and turns into **Done** when nothing is left. In the guide, type **Orange juice** to match **ORNG JUICE 1L** and tap **Green** to choose the grape variety. Each line you fixed then says **Remembered for the next receipt**. The last screen shows those lines twice, under **Today** as Speis read them (not recognized, guessed or recognized) and under **Next time** with the food you chose. Practice leaves your inventory unchanged.

Account setup has three steps.

1. **Start a household or join one.** Setup uses the first name, for example **Alex's Home** or **Alex's Zuhause**, and falls back to **Home** or **Zuhause**. After joining, guests get a playful suggestion to propose a shared name. The owner can rename it later in Settings. Joining with an invite code makes the shared household the main one and removes the empty household from sign-up. A wrong code says so and keeps what was typed.
2. **Put Speis on the Home Screen.** Skipped when Speis already runs from the Home Screen. An iPhone gets three numbered steps for Safari's Share menu. Where Chrome offers to install Speis, on Android or a desktop, the step shows **Install**, which opens Chrome's own prompt and goes on once Speis is installed. An Android browser that offers nothing, such as Firefox, or a prompt someone already dismissed, gets three steps through the ⋮ menu. A desktop browser without a prompt skips the step. **Later, continue in the browser** always goes on. While Chrome still offers it, the Household screen shows **Install Speis** for someone who skipped this step.
3. **Choose reminder times.** Each person can pick one or more times, starting with 08:00. **Allow notifications** asks the phone for permission. **Not now** skips this step. You can add, change, or remove times under **Household**. All enabled households share your times. Each uses its own time zone.

Someone who follows an invite link joins first and starts at step 2. An iPhone asks steps 2 and 3 again once per device, because Safari and the Home Screen app keep separate storage and reminders only work from the Home Screen. People who used Speis before these steps existed skip them.

A new household sees **Add one item** on Home and Inventory, with shortcuts to photograph a receipt, scan a barcode or practise with a sample receipt. Home waits for food before showing inventory counts or statistics. The add grid starts with a mixed starter set (milk, eggs, butter, bread, yogurt, cheese, tomatoes, cucumber, apples, bananas, onions, potatoes) until the household's own habits replace it. Screens that need stock, such as the fridge check, say so instead of showing zeros.

## Core loop

1. **Add.** Tap **+**. The add screen opens with search, the shopping list and the foods this household adds most often. Tap **Barcode** to start the camera.
   - Scan a package. The app turns the barcode into its food, for example "Milch". See [Barcode scanning](#barcode-scanning).
   - Or tap "Milch" in the grid, for loose vegetables, bread, and leftovers.

   Either way, the app preselects the usual location and predicts the expiry date. Tap once to confirm. Adding Milch again with the same expiry date adds one more unit to the same lot.
2. **Look.** Open **Home** (**Zuhause**) to see the household’s next decision. **Eat soon** (**Bald essen**) lists the oldest dates first. The stock view groups lots by food: "Milch: 2, expires Fri and Tue". Its search field asks **Do I have …?** (see [Recipes and "Do I have?"](#recipes-and-do-i-have)).
3. **Use up.** Eat soon puts overdue food, today’s food and the next three days in one list. Up to five lots all have their actions in view. With six or more, the first four appear above **+ n more**. Tap it to show the rest, then **Show less** to fold the list again. Tap the fork and knife for food or the glass for a drink. The buttons have accessible labels **Eat** and **Drink**. For items past their date, **Check** reopens the date review. Tap **⋯** or swipe left to mark an item as opened or **Throw away** food. Using up or discarding a single unit takes effect immediately. With two or three units, tap a quantity to remove it. Each choice shows how many will remain. Larger lots use a stepper with an **All** shortcut. **Undo** restores the food and reverses any automatic change to the shopping list.

**A touch answers.** Where the phone can vibrate, the everyday gestures answer with a short buzz, so nobody has to look for a toast: a food marked eaten, opened or thrown away, the last answer of a fridge check, and a long press buzz for 15 ms; a fridge check answer, a level tap, a swipe that opens a food's menu, a switch between households and an entry ticked into the basket buzz for 10 ms. iPhones cannot vibrate from a web app, so nothing depends on it. It stays silent for people who asked their device for less motion. `haptic` in `ui/haptics.ts` is the one place that decides.

**Counted by the piece.** Some foods go one at a time: eggs, bread rolls, sausages, lemons. The catalog marks them with a pack size (eggs: 10), and a custom food gets the same with **Count by the piece** on its page. Their lots count pieces and have no fill level. The row shows the number of pieces. In Eat soon, choosing a quantity removes that many pieces. The food detail page keeps its inline stepper for multiple pieces. Adding a pack adds its pieces. The scan sheet shows **Per pack** with the usual size, or what Open Food Facts says the package holds ("6 Stück"), and a changed size is remembered for that barcode, so the next scan of the 6-pack adds 6 at once. Adds without a code use the size the household added last. The shopping list still counts packs: unpacking one box of eggs takes one off the list. In the fridge check, **Less** takes one piece. When cooking, **Some left** takes the recipe's number of pieces and leaves at least one. A homemade dish counts its portions the same way.
4. **Restock.** A food that runs out, or whose last one is nearly empty, goes onto the household's shopping list automatically. When adding a food to the shopping list with one left at home, choose **Spoiled, buy a replacement** to record it as waste and add a replacement. **Undo** reverses both changes.

The item page shows every lot of one food. **Move** on a lot, or a tap on its place, asks where it goes and lists every other place of the household; for a lot of more than one it also asks how many, all by default. Moving into a freezer freezes it with a freezer date. In Eat soon, hold or right-click the food name to open the same sheet. In Inventory, tapping an item or batch opens the food page. The separate **⋯** button or a right click opens the move sheet. A switch, **Always keep in stock**, decides whether the food goes on the shopping list when the last one is gone or nearly empty; it is on for every food until someone turns it off. **Keep at least** below it sets how many the household wants at home; a nearly empty opened one does not count toward it. So the last milk set to nearly empty puts milk on the list, and a second, sealed one keeps it off. When the last one of such a food is eaten or thrown away, the undo message says that it is now on the shopping list. A food the household made itself can be renamed there. One tap on **Put on the shopping list** lists the food; when it is already listed, the row says so and opens the list.

The app groups different brands of the same food. Fresh milk and long milk stay separate because they have different storage needs. A generic food answers the questions people ask at home: "Do we have milk?" and "What do I need to buy?". Brand and package size answer neither question, and asking for them slows every add.

Search matches both languages and common spellings: "Joghurt", "Jogurt", and "yogurt" find the same food. A search with no match offers **Add "Hafermilch" as a new food**.

Adding has no date step. The app estimates the date from the household's history, the food, or its category, and shows it with "~": "~ 7 days". The estimate leans short. Only a date someone typed counts as exact. **Set real date** is always there and always optional; it opens a sheet with `Today`, `+2 days`, `+1 week`, a calendar, and the date kind. A corrected date is remembered for that food in that place, so the next estimate is right.

**Past its date.** When Home opens and something is past its date, a sheet asks "What happened to the Joghurt?", one item at a time and oldest first, with "1 of 2 to sort out". **Eaten** and **Thrown away** take the whole lot out. Only best before offers **Still fine**, which sets an estimated date two days out so the question comes back then. Use by offers **Frozen in time** instead, which moves the lot to the freezer, because past use by nobody should eat it. The sheet shows those answers and one quiet link below them. For a date Speis guessed the link reads "Does the package say something else?" and unfolds the two corrections, the date from the package and whether it is best before or use by. For a date the household typed it opens the date picker. Most people never need either, so neither competes with the answers. **Thrown away** is in neutral ink, not the green of a good outcome, and every button is at least 44 px high. **Ask me later** hides the sheet for the rest of the day. A use by lot nobody answered for a week after its date is logged as gone: it leaves the stock and counts as unknown, never as waste.

**Waste log.** Open the food report from Home or Settings to see the waste log. It shows this month so far, "18 eaten, 2 thrown away", with a bar for eaten, frozen, and thrown away, and a toggle for last month. Once both months have an outcome, a line compares with the month before: "3 fewer than November. Nice work.", and counts the months in a row that got better. **Thrown away most** names the three foods thrown away most in the period chosen above, each with what the throws had in common: "Opened, then forgotten" or "Usually 6 days after buying". Where a food was mostly thrown away before its date, the date came too late, and the row offers the fix in one tap: **Expect 5 days from now on** sets the food's shelf life in the place most of it was kept to one day less than it usually lasted, and the toast offers Undo. The button is missing where the household was warned in time (the food was thrown away on or after its date), where it fixed the days itself, and where the shelf life is that short already. Below it, every item thrown away this month, with the day and who did it. Food logged as gone does not appear: nobody knows what happened to it.

**Undo and offline.** Every stock change shows a dark message at the bottom with a check mark, **Undo**, and a bar that runs down over the five seconds undo is possible. A message that something failed, such as a receipt no store's rules read or a household change the server refused, is red with a warning sign instead, so it never looks like a success. Without a connection, a strip on top says "Offline, 2 changes will sync"; changes wait in the outbox and go out on their own.

The tab bar has **Home**, **Inventory**, the round **+** in the middle, **Recipes**, and **Shopping**.

### Where expiry predictions come from

1. The number of days the household fixed for this food and location.
2. Otherwise, the household's own typed dates for this food and location, after at least one.
3. Otherwise, the default shelf life from the built-in food catalog.
4. Otherwise, for a food the household made itself, the rough estimate of its category.
5. Otherwise, no expiry date. The app marks the lot for review.

The app shows which source an estimate came from. The add sheet, the date sheet and the food page say "learned from the last 3 dates you entered" for the household's own dates, and "usual for dairy" for a built-in estimate. The food page lists how long the food keeps in each place it is stocked or usually kept. Saving a date that Speis learns from says so in its toast: "Speis learned: Milch keeps ~ 12 days in Kühlschrank". Speis learns from a typed date for a sealed lot that is not earlier than the day the lot was added. It learns nothing from an estimate or from the date of an opened lot. **What Speis remembers** lists every learned shelf life, and **Forget** there brings back the built-in estimate.

The Speis Intelligence screen names four things Speis remembers for a household: barcodes, receipt lines, where each food goes, and shelf lives. Each card shows how many of them this household has taught Speis so far, and no number while there are none. A place counts for each food the household has put away itself, not for the places Speis would guess.

Open **What Speis remembers** from Home or Household, or tap a shelf life on the food page. Type a number from 1 to 3,650 or use the plus and minus buttons to adjust the days. **Set** fixes the days, and every add there takes them until someone forgets them. A fixed value reads "10 days · set by you" without "~", exact to the day, in the add sheet, the date sheet and the keep line. What Speis remembers lists fixed shelf lives too, in the same sheet. **Forget** always forgets what the sheet shows: the fixed days if there are any, else the learned dates. Typed dates still teach Speis while days are fixed, so forgetting fixed days brings back what it learned, which a second **Forget** clears.

### Opened shortens the date

Opened milk keeps for about three days, whatever the carton says. **Opened** splits the opened unit into its own lot with the shorter date, and never makes a date later. How many days comes from:

1. The household's own dates for opened lots of this food, after at least one. A date someone types for an opened lot is remembered as how long this food keeps once open, the same way a typed date for a sealed lot teaches the sealed shelf life. It takes no extra step: correcting a date is all it needs.
2. Otherwise, the catalog's days for the food, such as 3 for milk.
3. Otherwise, for a food the household made itself, its category's days: 3 for dairy, 2 for meat, 1 for fish. A category with no single sensible answer, such as vegetables or canned food, has none.
4. Otherwise opening keeps the date.

A catalog food without days has none on purpose. Butter and eggs sit in the category where milk keeps three days, and do not take them.

## Household overview

Home opens at `/h/$householdId`. It is the household's page. Its name is the heading, with the faces of its members, today's date and the weekly streak beside it. The faces open the member list. Under the heading, the first screen of a phone answers three questions without scrolling: what wants eating, what is at home and how the month is going.

**Eat soon** (**Bald essen**). One card lists what is overdue, due today or due in the next three days, oldest first. Its first line counts what is due today, including anything overdue, and asks for a check if anything is past its date. Once today is clear, it counts the next three days. Each row names the food, its date and its place, and carries two controls: the button that eats or drinks it, and the menu that throws it away, moves it or marks it opened. Both act on Home. A phone shows three rows before **Show all**, a wider screen shows six, and neither hides a single row. A recipe that uses the pressing food follows the card.

**What is at home.** A tile counts the lots in stock. One bar splits them by place, and each place is written under it with its count. The count matches Inventory, where a carton of eggs is one row. A household with more than four occupied places reads three by name and the rest together. The tile opens Inventory.

**The month.** A dark tile carries the month's name, the estimated value saved, and one bar for what was eaten, frozen and thrown away, with each count written under it. A month in which nothing was thrown away says so. Where nothing was saved, the figure is how much of the food was used, such as "5 of 7". Until this month has a result, last month stands in under its own name, and a line says that this month has none yet. A household with no result in either month reads what will count, and no zero. The tile opens the food report.

**Shopping list.** A row under the two tiles counts the unchecked entries and names the first three. While someone is at the store it names them instead. An empty list says "Nothing to buy". Where the tiles have room for a third, the row becomes that tile.

**Statistics.** Below the first screen, **Food value and waste** (**Eure Bilanz**) previews the food report, and every preview opens it. Two sentences come with the household and need no report: what was rescued this week, and how many more or fewer items were thrown away so far than in all of last month. Speis compares the two months only once this month has an outcome and last month had one too. The previews are:

- **Trend.** Saved and wasted value for each month since the household's first record, up to six, with both sums in one sentence. It appears from the second month.
- **Biggest saves** and **Thrown away most.** The three largest saves and the three foods thrown away most in the last three months. Both open the report on that period.
- **Receipts.** What the receipts of the newest month with a receipt add up to. The row says that food added without a receipt is not in it, so nobody reads it as all the household spent.

Amounts carry the tilde wherever the report marks them as estimated. A value nobody recorded is left out.

The statistics load after the page, so the food, the stock and the month never wait for them. While they load, the outline of the trend holds their place. If they fail, one line says so and offers to try again, and the link to the report stays.

**Quiet days.** If nothing presses, the card says so, names the first food dated beyond the next three days and offers a fridge check, unless one is due and already stands above the card. A tilde marks an estimated date. After the last lot leaves an established kitchen, the card asks for the next shop with **Unpack shopping**, the stock tile goes away and the month takes its width. The shopping list stays in reach, including any automatic restock. A new household keeps its [first steps](#the-first-minutes) and sees no tile and no statistics.

**Wide screens.** From 768 px Home is a dashboard of two columns. The food to act on and the offer keep the left. The tiles and the statistics fill the right, with three tiles in one row and the two lists side by side once they fit. A list on its own takes the whole width. Settings always keeps a plain link to the report.

**Offers.** Home shows one offer at a time, after everything else on a phone and under the food on a wide screen. It waits for reminder and first check eligibility before showing an invitation or an assistant suggestion. Closing an offer leaves the spot empty for that visit. The browser remembers a dismissed invitation for that household. In the first three days of a month the offer is last month's recap: "November-Rückblick", what the household saved as the link to the report, and **Share**, which opens that month as a picture to send. It comes before the other offers, because it is the only one that runs out. Once dismissed, it stays gone for that month. What came in or went stale leads Home, above **Eat soon** on a phone and on a wide screen. Receipts that wait and automatic imports come first, under the household's name. A fridge check that is due follows as one row, "Fridge check · 2 items to check", and the calm card then leaves its own offer of a check out. The first receipt recap and the basket come after them. All of them keep their places when the shelves are empty. The question about food past its date still opens as a sheet.

**The weekly streak.** Home shows next to the date how many weeks in a row the household has kept its kitchen up to date: "Serie: 3 Wochen". A week counts when anyone in the household unpacks, uses up, throws away, moves, freezes or checks something. Nobody has to do anything extra for it, and there is nothing to switch on. The first week counts at once, so a new household starts at 1. One quiet week is forgiven, so a holiday or a shop every two weeks ends nothing. Two quiet weeks in a row end the streak, and it starts again at 1. The label is grey until the running week counts and green from then on. The streak never sends a notification.

The food report shows how much was eaten, frozen and thrown away for the selected period. The chart includes written counts for each outcome. Selecting a month in the six-month chart highlights that month and updates the saved and wasted amounts below it.

**Spending by category.** Below that chart, the food report shows what the household paid for food, month by month: one bar per month for the last six, and under them the chosen month's total and its categories, largest first, each with its share and amount ("Dairy & eggs 38 % 16,88 €"). It opens on the newest month that has a receipt, so the first days of a month are not blank. After the five largest categories, the others fold into one row with their sum; a tap lists them. The amounts are the prices printed on receipts, so they are exact and nobody types anything. Food added without a receipt has no price and is not counted, and the section says so. A household with no receipt yet reads how the section fills.

## Recipes and "Do I have?"

A new household starts with an empty Recipes tab. Choose **Write a recipe**, give it a name and set the portions. Steps and notes are optional.

Tap a food under **From your kitchen** to add it. Speis offers up to four foods by earliest expiry, skipping ingredients already in the recipe, pet food and foods past their use-by date. When the kitchen is empty, the editor offers common ingredients. Search for other foods or create a new one. Arrow keys move through the results, Enter adds the highlighted choice and Escape clears the search.

Enter an amount such as “500 g”, “1 can” or “4” when picking an ingredient or change it in the list. Mark staples like salt or oil **Always on hand** to leave them out of the “4 of 6 at home” count.

**A started recipe is not lost by accident.** Closing the editor, the browser's Back and a swipe back ask **Leave without saving?** once something was typed, with **Keep editing** first. An untouched recipe closes at once, and so do **Save** and **Delete**, which has its own Undo.

The phone matches every recipe against the stock, so matching also works offline:

- An ingredient is **at home** when the food has a lot anywhere in the household. The first lot by expiry date is the one the recipe uses.
- An ingredient is **soon** when that lot is overdue, expires today, or expires in the next three days.
- **Cook tonight** features one recipe on Recipes and Home. Among recipes with ingredients expiring soon, Speis prefers one using food due today, then the most soon ingredients, the earliest date and the fewest missing ingredients. A recipe with a past use-by date never gets the featured spot. The card shows up to three ingredient illustrations, what expires soon and what’s missing.
- The recipe page repeats the illustrated ingredients from **Cook tonight**. Each ingredient shows whether it is at home. Missing ingredients go on the shopping list one at a time or all at once.

**Cook this** opens a sheet with one row per ingredient at home, each with **Used up**, **Some left**, or **Not used**. An ingredient that expires soon and is still sealed starts as Used up; everything else starts as Some left. Used up eats as many units as a plain number in the amount says, otherwise one. Some left lowers the level by one step. **Save leftovers** is on by default with half the portions: it adds a custom food named after the recipe, category leftovers, to the first fridge with a use-by date three days out, or the household's own prediction for that food. Cooking the same recipe again reuses that food. **Done cooking** shows one toast with undo for the whole meal. Once someone changed an answer in the sheet, a tap beside it no longer closes it, so a stray tap cannot throw the answers away; its close button and Back still do.

**Do I have …?** is the search field of the Inventory tab. It answers each food in one of three ways:

- **Yes:** how many and where, every lot with its date and when someone last saw it.
- **Probably:** the food is in stock, but nobody has added or confirmed it for 21 days, the age at which Inventory marks a lot unsure. **Still there** confirms every lot, **Gone** uses them up with undo.
- **No:** when it was last eaten or thrown away, a button that puts it on the shopping list, and the recipes that use it.

Without a query the screen shows the last three foods asked about on this device and the kinds of food in stock, with a red clock when something of that kind expires today and an amber clock for the next three days. A kind opens every lot of it in every place, soonest first, one group per food and variety: Gewürze lists Zimt and Pfeffer.

Typing in Inventory filters the list by food, alias or variety. Enter or the arrow opens the full **Do I have …?** answer. Choose a place in the row below search. The filter button beside the field opens the categories, and they close once one is chosen. The chosen one stays in view as a chip that takes back only itself. Each filter counts the matches allowed by the others. **Clear filters** resets all three.

Under **All**, a tap on a place's heading folds it away, and this device remembers that. This is offered while at least two places hold food and neither a search nor a category is set. The heading keeps its count and says how many items are due ("2 due"), or how many to check once only best-before dates have passed ("3 to check"). A search or a category shows its matches in folded places too.

## Data model

Inventory is a log of events. The current stock is a view computed from the log. This choice has three reasons:

- Offline sync becomes simple. The phone queues events with client-generated UUIDs. The server applies each UUID once, so a retry after a dropped connection does no harm.
- "Thrown away" and "used up" are different events, so waste statistics come for free later.
- Undo is "append the reverse event".

```python
# --- People and households ---

class User:
	id: UUID
	google_sub: str              # stable Google account id, unique
	email: str
	display_name: str
	avatar_url: str | None
	locale: Literal["de", "en"]
	main_household_id: UUID      # composite FK (id, main_household_id) -> Membership
	                             # so the main household is always one the user belongs to

class Household:
	id: UUID
	name: str

class Membership:
	user_id: UUID
	household_id: UUID
	role: Literal["owner", "member"]
	notify_expiry: bool | None   # None follows the main household

class Invite:
	token: str                   # random; anyone with it can join until it expires
	household_id: UUID
	created_by: UUID
	expires_at: datetime

# --- Foods ---

# A generic food: "Milch", "Joghurt", "Paprika". Never a brand.
# Built-in foods ship with the app. Custom foods belong to one household.
class Food:
	id: UUID
	household_id: UUID | None    # None for built-in foods
	name: dict[Literal["de", "en"], str]   # custom foods may have only one language
	aliases: list[str]           # "Jogurt", "yogurt", "Yoghurt"; used by search and Alexa
	category: str                # "dairy", "vegetables", "bakery", ...
	icon: str | None             # the tile's picture; None for custom foods, which show two letters
	default_location_kind: Literal["fridge", "freezer", "pantry", "other"]
	default_shelf_life_days: dict[LocationKind, int]   # built-in guesses: fridge 7, freezer 90
	pack_size: int | None        # set for a food counted by the piece: pieces in a usual pack

# How one household uses one food. Created on first add.
class FoodHabit:
	household_id: UUID
	food_id: UUID
	default_location_id: UUID | None
	learned_shelf_life_days: dict[LocationId, int]   # median of the household's recent adds
	add_count: int               # sorts the add grid
	last_added_at: datetime
	pack_size: int | None        # the pack this household added last, for a counted food

# --- Stock ---

class Location:
	id: UUID
	household_id: UUID
	name: str                    # "Kühlschrank", "Gefrierfach", "Vorratskammer"
	kind: Literal["fridge", "freezer", "pantry", "other"]

# A lot is all units of one food and variety in one location with one expiry date:
# "the two milks that expire on Friday". A milk with another date is another lot,
# and so is a chocolate pudding next to a vanilla one.
class Lot:
	id: UUID
	food_id: UUID
	location_id: UUID
	expires_on: date | None
	variant: str | None          # "Schoko", "405", "Mutti Polpa": the variety or printed description
	opened_on: date | None
	units: int                   # >= 1, derived from events. Usually 1. Pieces for a counted food.
	level: Literal["full", "half", "low"]   # level of the opened unit, derived from events
	date_kind: Literal["use_by", "best_before"]
	last_confirmed_at: datetime  # set by add and by the fridge check

class Event:
	id: UUID                     # generated on the client, used for idempotent sync
	household_id: UUID
	lot_id: UUID
	user_id: UUID
	at: datetime
	kind: Literal["added", "opened", "level_set", "used_up", "discarded", "moved", "frozen", "confirmed"]
	source: Literal["app", "alexa"]
	payload: ...                 # one shape per kind
```

A lot with `units: 3` and `level: "half"` reads as "three jars, one of them half full". When the last unit of a food is used up, the lot leaves the stock view and the food goes onto the shopping list. A nearly empty opened unit counts as gone for the list: `level: "low"` on the last unit lists the food too.

The shopping list is a separate table of entries per household. An entry points to a `Food` or holds free text.

The field on top of the list suggests foods while someone types. The name in the app's language decides the order: one that starts with the text, then one with a word that does (H-Milch for "milch"), then any other match, and among those the foods the household adds most come first. Foods that match only in the other language come last. A tap puts that food on the list. A food already listed says what a tap does: "Steht drauf · +1" adds one more, and "Im Korb · zurück auf die Liste" takes it back out of the basket. Enter or **+** takes the highlighted suggestion, or else adds the food with exactly that name, or the text as written, such as "Milch vom Bauern". A number in front or behind sets how many: "2x Milch", "2 Milch" and "Milch 2x" put two on the list. The suggestions come from the foods on the phone, so they work offline.

On the list, tap a food to edit its variety or take it off the list. Adjust quantities on the right and check off items on the left. Once a food is checked, the basket count and **Unpack now** stay above the tabs as the list scrolls. A typed entry such as "Milch vom Bauern" that is unpacked as Milch leaves the list with the add, and undoing the add puts it back.

### Varieties

Speis records generic foods, so a chocolate and a vanilla protein pudding are both Proteinpudding. People still want to tell them apart in the fridge. Each lot therefore has an optional **variety** (Sorte), free text such as "Schoko", "Vanille", or "405" for a type of flour. Every screen that names a lot shows it after the food: "Proteinpudding · Schoko". The variety is part of what makes a lot: two varieties are two lots and two rows in the inventory, and the same variety merges.

The variety never slows down adding. The add sheet has an optional Sorte field. Its chips show the varieties the household already has for that food, in stock or remembered for a barcode, and then the catalog's suggestions, such as the types of flour. A suggestion is only a chip and is never chosen on its own. A barcode or receipt line remembers the variety it was added with, so the second scan of a chocolate pudding adds a chocolate pudding at once. A new barcode or receipt line starts with its printed description as the variety, the Open Food Facts product name or the receipt text, so a tin of chopped tomatoes and a tube of paste never look alike. A variety never names a brand: "Ostmann Zimt gemahlen 40 g" fills in "Zimt gemahlen". The user can change or clear it. **Sorte ändern** on the long-press sheet and the food page changes the variety of a lot, and undo takes it back.

For some foods the variety is the thing people care about. "Gewürze" alone says nothing; Zimt, Paprika edelsüß and Kreuzkümmel do. The catalog marks these foods with `needs_variant`: today spices and tea. Such a lot goes by its variety alone, "Zimt" and not "Gewürze · Zimt", and the food's name stands under it: "Gewürze". Spices have a category of their own, Gewürze, so the Inventory filter and **Do I have …?** show every spice at once. For such a food without a variety, the Sorte field says **Sorte fehlt** and asks "Welche Sorte?". Adding still works without one, so the five seconds hold. The row in "Scanned this unpack" then shows **Sorte fehlt**, and a tap on it asks for the variety, renames the lot, and links the scanned code with it. The next scan of that jar adds Zimt at once.

The shopping list, recipes, "Do we have …?", the add grid, and the staple rule stay per food. Pudding runs out when the last pudding of any variety is gone. This holds for spices too: running out of Zimt while Pfeffer is still there puts nothing on the list. Varieties are for telling lots apart, not for restocking. Restocking per variety would change the shopping list's key, its commands and the restock rule on the server and the phone, and waits until people ask for it.

The split between `Food` and `FoodHabit` matters for households. What milk is stays the same in every household, so built-in foods are shared. Where a household keeps milk and how fast it goes off are habits of that household, so they live on `FoodHabit`.

### The built-in food catalog

The [built-in catalog](../backend/src/speis/foods/foods.yaml) lists common foods. Each entry has a German name, an English name, aliases, a category, an icon, a default location, and default shelf lives. Each category has an icon too. A migration loads the file, and a later migration updates it. The catalog gives a new household useful predictions from the first add.

```yaml
- key: milk
  name: {de: Milch, en: Fresh milk}
  aliases: [Milk, Frischmilch, Vollmilch, fettarme Milch, Leichtmilch, Kuhmilch, whole milk]
  category: dairy
  icon: milk                   # a Speis illustration name
  location: fridge
  shelf_life_days: {fridge: 7, freezer: 90}
  off_categories: [en:milks]   # Open Food Facts categories that map to this food
```

A household that wants a finer split adds custom foods, for example "Hafermilch" next to "Milch". The app never splits foods on its own.

The same food illustration appears on its category-coloured tile in Eat soon, Inventory, Do I have…?, the add grid, search, the receipt list and the food page. Several built-in foods can share an illustration, such as the kinds of milk. Each names its icon explicitly. Category cards in Do I have…? use the category icon. Custom foods, cooked dishes and recipes show their two letters. The [food icon design system](food-icons.md) covers drawing, sizing, colour and variety modifiers.

## Authorization

Every stock and catalog route sits under `/api/households/{household_id}/...`. One Litestar guard loads the caller's `Membership` for that household and rejects the request if none exists. Handlers below the guard receive the membership and never check access again. Owner-only routes add a second guard that checks `role == "owner"`.

## Login with Google

The backend runs the OpenID Connect authorization code flow with Google. It asks for the `openid`, `email`, and `profile` scopes only. These scopes do not need Google's app verification. The backend keeps no Google tokens after sign-in. It sets its own long-lived, `HttpOnly` session cookie.

1. The user taps **Sign in with Google**. The browser navigates to `/api/auth/google/start`.
2. The backend redirects to Google with `state` and a PKCE challenge.
3. Google redirects back to `/api/auth/google/callback`.
4. The backend validates the ID token, finds or creates the `User` by `google_sub`, and sets the session cookie.
5. The backend redirects to `/`, or to a pending invite link.

The login flow is the largest platform risk in the project. An installed iOS PWA has its own cookie storage, separate from Safari. If the Google redirect leaves the installed app and finishes in Safari, the session cookie lands in Safari and the PWA stays signed out. The first prototype must test this flow on a real iPhone, in the installed app. If the redirect flow fails, the fallback is Google Identity Services: Google returns an ID token to JavaScript in the page, and the page posts it to the backend.

## Alexa

Voice input helps when your hands are full, for example when you unpack groceries. Voice is bad at dates and exact names, so the skill does only the tasks that need neither.

### What the skill does

| You say | Intent | Effect |
| --- | --- | --- |
| "Alexa, sag Speis, ich habe Milch in den Kühlschrank gestellt." | `AddItem` | Adds a lot. The expiry date comes from the learned shelf life. |
| "Alexa, sag Speis, die Butter ist alle." | `UsedUp` | Appends `used_up`. The food goes onto the shopping list. |
| "Alexa, sag Speis, der Joghurt ist schlecht." | `Discarded` | Appends `discarded`. |
| "Alexa, sag Speis, setz Kaffee auf die Einkaufsliste." | `AddToShoppingList` | Adds a shopping list entry. |
| "Alexa, frag Speis, haben wir noch Eier?" | `HaveItem` | Answers from the stock view, with location and expiry. |
| "Alexa, frag Speis, was läuft bald ab?" | `ExpiringSoon` | Reads the first three lots of the "use soon" list. |
| "Alexa, sag Speis, rückgängig." | `Undo` | Appends the reverse of the last event that came from Alexa. |

The English model has the same intents with English sample phrases.

The skill never asks for an expiry date. If the app has no expiry prediction for the food, the lot gets no expiry date, and the app marks it for review. The user can set the date later in the app with one tap.

### Linking Alexa to a household

An Echo device stands in one home and every person in the home speaks to it. The skill therefore links to a household, not to a user.

1. In the app, the user opens **Settings**, then **Connect Alexa**, for the current household. The app shows a six-digit code that is valid for ten minutes.
2. The user says "Alexa, sag Speis, mein Code ist 482913."
3. The backend stores the Alexa `userId` from the request with that household.

```python
class AlexaLink:
	alexa_user_id: str           # context.System.user.userId, unique per Amazon account and skill
	household_id: UUID
	linked_by: UUID              # the Speis user who created the code
	created_at: datetime
```

Events from Alexa carry `source: "alexa"` and the `user_id` of `linked_by`. If the request has a recognized Alexa voice profile (`context.System.person.personId`), a later version can map the voice profile to a Speis user.

The code flow replaces Alexa account linking. Account linking requires the backend to run its own OAuth 2.0 authorization server, and that is a large piece of work for one household. The code flow is enough because the skill stays private and does not go through Amazon certification.

### Matching spoken names to foods

Generic foods make voice input much more reliable. People say "Milch", not a brand name, and the built-in catalog already knows "Milch".

Alexa returns the spoken item as text, for example "Paprika" or "die rote Paprika". The backend matches the text against the names and aliases of the built-in foods and the household's custom foods with Postgres trigram similarity (`pg_trgm`). Search in the app uses the same matching.

- One good match: use the food.
- Several close matches: Alexa asks back, "Meinst du Milch oder Hafermilch?"
- No match on `AddItem`: create a custom food with that name. The app marks it for review.

The item slot uses a custom slot type. The built-in food catalog generates its values and synonyms. Alexa custom slots also return words that are not in the list, so the list improves recognition and limits nothing.

### Technical shape

- The skill endpoint is a Litestar route, `POST /api/alexa`, in the same container. It needs no AWS Lambda.
- The route verifies the Alexa request signature and timestamp before it does anything else. The `ask-sdk-webservice-support` package does this check.
- The interaction models for `de-DE` and `en-US` live in the repo as JSON and are deployed with the ASK CLI.
- The skill stays in the development stage. Skills in the development stage work on the Echo devices of the developer's Amazon account. Other people, for example the parents, need a beta test invite.

### Alexa risks

- The invocation name may have to be two words, for example "meine Speis". Amazon's rules for one-word invocation names are strict. Not verified for development-stage skills.
- Beta test invites expire after 90 days. Not verified. Other households may need a new invite each quarter.
- Amazon removed the API that let skills read and write the built-in Alexa shopping list in 2024. The skill therefore cannot sync with "Alexa, setz Milch auf die Einkaufsliste" without the "sag Speis" part. Not verified.

## Languages

- The frontend uses `react-i18next` with one JSON file per language. The default comes from the browser. The user can change it during onboarding or in settings, and the server stores it in `User.locale`.
- Dates and numbers use the `Intl` API with the user's locale.
- The API returns error codes, not sentences. The frontend translates the codes.
- Built-in foods have a German and an English name. A custom food has the name its creator typed. The app shows that name in both languages until someone adds a translation.
- Default location names follow each member’s language. Once renamed, a location keeps the same name for everyone.

## Architecture

```
phone (installed PWA)
  React + Vite + vite-plugin-pwa (service worker)
  TanStack Query, cache persisted to IndexedDB
  offline queue of events
        │  HTTPS, same origin, session cookie
        ▼
one container on Coolify
  Litestar
    /api/*      JSON API, OpenAPI schema
    /*          the built React files
  reminder loop: checks for due reminders every 15 minutes
        │
        ├──▶ Postgres (Coolify database with scheduled backups)
        ├──▶ Google OpenID Connect (sign-in)
        ├──▶ Open Food Facts API (first scan of a barcode)
        └──◀ Alexa (POST /api/alexa, signed requests)
```

One container serves both the API and the frontend. The frontend and API share one origin, so the app needs no CORS setup. Cookie auth works without extra configuration. Coolify deploys one Dockerfile.

The TypeScript API client is generated from the Litestar OpenAPI schema. The frontend and backend then share one definition of every type.

### Backend

- Litestar with Advanced Alchemy (SQLAlchemy) and Alembic migrations.
- msgspec structs for request and response bodies. Validation happens at the API boundary. Internal code trusts the types.
- `authlib` for the Google OpenID Connect flow.
- `pywebpush` with VAPID keys for push notifications.
- Each app process checks for reminders. A row lock keeps two processes from sending the same reminder.

### Frontend

- React, Vite, TanStack Router, and TanStack Query.
- `vite-plugin-pwa` (Workbox) for the service worker and manifest.
- `react-i18next` for German and English.

## Barcode scanning

A barcode identifies a package. The app turns it into a generic food and forgets the rest. A scan of "Weihenstephan H-Milch 1,5 %" adds "Milch".

The backend resolves a barcode in this order:

1. **Household alias.** The household scanned this barcode before. The app adds the food at once, with the variety the barcode was last added with. The user sees only the expiry confirmation.
2. **Open Food Facts.** The backend asks Open Food Facts for the product's categories, for example `en:milks`. It matches the categories against `off_categories` in the built-in food catalog and suggests "Milch". Pet food lives in Open Pet Food Facts, so the backend asks for every product type, and Open Food Facts sends it there: a can of cat food (`en:wet-cat-food`) suggests "Katzen-Nassfutter" under Tierfutter. The user confirms with one tap, or picks another food from the grid.
3. **No match.** Open Food Facts does not know the barcode, or no category matches. The app shows the food grid and search. The user picks a food or creates a custom food.

After step 2 or step 3, the backend stores the barcode as an alias of the chosen food and variety. Every later scan of that package takes the fast path in step 1. Adding the package with another variety updates the alias.

```python
class BarcodeAlias:
	household_id: UUID
	barcode: str
	food_id: UUID
	variant: str | None
```

The app stores no brand, product name, or image from Open Food Facts. The lookup happens once per barcode per household. A wrong alias is fixed by long-pressing the lot and picking **This is not Milch**, which replaces the alias.

The frontend keeps the household's aliases in IndexedDB. A known barcode therefore works offline. An unknown barcode scanned offline opens the food grid.

The frontend uses the `barcode-detector` package. The package uses the native `BarcodeDetector` API on Android Chrome. iOS Safari has no `BarcodeDetector`, so the package falls back to a ZXing WebAssembly build.

## Platform constraints

These constraints come from the browsers, not from the stack.

- On iOS, the user installs the app from Safari with **Share** then **Add to Home Screen**. The app cannot show an install prompt on iOS. Android Chrome can show one.
- An installed iOS PWA does not share cookies with Safari. See [Login with Google](#login-with-google).
- iOS supports web push only for installed PWAs, from iOS 16.4. The user must allow notifications from inside the installed app.
- iOS can delete website storage after seven days without use. Installed PWAs are exempt. The server is the source of truth, so lost local storage costs a re-download and nothing more.
- Camera access works in installed PWAs on current iOS and Android. The camera, service workers, and push all need HTTPS. Coolify provides HTTPS through Traefik and Let's Encrypt.
- Open Food Facts asks clients to send a descriptive `User-Agent` and to stay under about 100 product reads per minute. The app looks up each barcode once per household, so it stays far below that limit.

## Next features

### Receipts by email

REWE sends the eBon as an email; Kaufland keeps it in its app. Today it takes five steps to get it into Speis: open the mail, save the PDF, open Speis, tap **Kassenbon einlesen**, pick the file. That is too much to do after every shop.

- **Each household has its own address.** The Household screen shows it, for example `bon-k7m2xq@speis.jsorial.com`, with **Copy** and a short guide for each store that mails its eBon, for forwarding that mail there from the address you sign in with. **New address** replaces it, and the old address stops working.
- **Only members can send.** Speis takes a receipt only from the address a member signs in with, and only when the mail proves it came from there. A store cannot send to the address directly, and neither can anyone who learns it. Automatic forwarding from that address in Gmail, Outlook, or Hotmail counts, since the forward proves which mailbox sent it.
- **Confirming a forward.** Gmail and Yahoo mail the receipt address a link before they forward to it. Speis shows that link on the Household screen, "Gmail asks before anna@gmail.com forwards mail here", with **Confirm in Gmail** and **Done**, when the address it names belongs to a member. A member who signs in with Gmail sees three steps instead, with this link as the second: add the address in Gmail's settings, confirm, and create a filter that forwards only eBons, so the rest of their mail stays put.
- **A receipt waits.** A receipt that arrives by email does nothing to the stock on its own. The add screen shows it as a card above the camera, "REWE receipt, arrived today, 14 items", with **Review**. Review opens the same list as **Kassenbon einlesen**. Home shows the same card while a receipt waits, because people open Speis there.
- **Receipts that were never reviewed go away.** After 14 days a waiting receipt disappears. Two waiting receipts show as two cards, newest first. A card stays until someone adds it or throws it away: **Review** opens the list, and **Throw away** deletes it for everyone. A receipt read in the app waits here too until it is added. The same receipt uploaded or mailed again opens the one already waiting. There is no in-between. A row above the cards says how many receipts wait and folds the cards away on this phone; the row itself stays while any receipt waits, so none is out of sight.
- **Only receipts get in.** Mail with no PDF the parsers can read, or from anyone but a member, is dropped and leaves no trace in the app. Speis keeps only the receipt lines it read, never the mail or the PDF.

### iPhone shortcut (Apple Intelligence)

An iPhone with Apple Intelligence can read a paper receipt through Apple’s Shortcuts app.

- **Personal link.** Each member gets a private link for this household. The **iPhone shortcut** page under Household shows the link, a copyable prompt and four setup steps. When an iCloud link is configured, **Add to Shortcuts** installs **Bon an Speis**. On Apple devices, **Speis Intelligence** also links to the setup page.
- **Photo privacy.** Speis receives only the extracted receipt data. Choose **On-Device** in the **Use Model** action to keep the photo on your phone. Choosing **Cloud** allows Apple to process it remotely.
- **Replacing a link.** **New link** gives you five seconds to undo the change. Only your previous link stops working. Other members’ links and the household receipt email address stay the same. Leaving the household revokes your link.
- **Same review flow.** Accepted receipts land on Home as waiting receipts for review, send a push notification to household members, and return a localized confirmation message that the shortcut can show as an iOS notification.

### Freezer age

A date in the freezer is a rough guess, and frozen food rarely goes bad overnight. What matters is how long it has been in there. Every lot in a freezer therefore remembers the day it went in: when it was added to a freezer, or frozen or moved into one. Nobody has to enter it.

- In a freezer, a card shows the age first, "Frozen 4 months ago", and the estimated date second.
- Inventory sorts a freezer by that day, the longest frozen first, so what should be eaten next is on top. Every other place stays in name order.
- Moving a lot out of the freezer forgets the day. Thawed food follows its normal date.
- Moving between two freezers keeps the day.
- `…/inventory?place=<place id>` opens Inventory on one place, so a reminder can point at the freezer.
- **A reminder on your own schedule.** By default, when something has been frozen for over three months, the reminder says so at most once a month on a day with nothing more urgent: "Brot ist seit 4 Monaten eingefroren. Diese Woche essen?", and with more food "Dazu noch 2 Sachen." A tap opens that freezer, the longest frozen on top. It has its own switch under Settings › Reminders, along with how many months it waits (1–24, default 3) and how often it repeats in days (1–365, default 30), while still leaving a week's buffer after a fridge check.

Food that was in a freezer before Speis remembered the day counts from the day it was added.

### Shopping trips

"I'm at the store, do we need anything?" is a phone call that happens in every household. Speis can do it without the call.

- **Two ways to start a trip.** **Ich bin einkaufen** on the Shopping tab starts one. So does putting something in the basket: the app asks once, "Bist du gerade einkaufen? Wir sagen den anderen Bescheid.", with **Ja** and **Nein**. After **Nein** this phone does not ask again for two hours. A household of one sees neither, since there is nobody to tell.
- **Choose a list view.** Open items start grouped by aisle, with unmatched entries last. Each shopper can switch to a flat list. The device remembers the view per shopper and household and the aisle order per household. Checked items share one basket in either view.
- **The others learn it once.** Every other member gets one notification, "Anna ist einkaufen. Noch was dazu?", which opens the list. While a trip is active, the visible Shopping tab refreshes every 10 seconds and when the app returns to the foreground.
- **Everyone sees the trip.** While a trip runs, the Shopping tab of every member shows "Anna ist einkaufen, seit 17:40", and Anna gets **Fertig**. Items Anna puts in her basket show as checked for everyone, so Ben does not buy milk on his way home too.
- **Split who buys what.** While any trip runs, each open entry offers **Ich hole das**. A claimed entry says "Ben holt das" in Ben's colour for everyone, and Ben can let it go with **Doch nicht**. Two people at two stores split the list this way. An entry in a basket needs nobody to get it, so its claim goes.
- **Two trips are fine.** If Ben starts a trip while Anna's runs, the line names both, and nobody gets a second notification.
- **A trip ends on its own.** It ends when Anna taps **Fertig**, when she finishes unpacking, or after two hours. What she said she would get and did not is free again.
- **It needs the network.** Starting a trip is news for the others now, so offline the button says it needs a connection.
- **The notification respects the person.** It goes only to members who allowed notifications, at most once per household in 30 minutes, and a person can turn trip notifications off for a household on the Household screen without losing the daily reminder.

## Scope by phase

### Phase 0: risk prototype

- Deploy a minimal Litestar app with Google sign-in to Coolify.
- Install it on an iPhone and on an Android phone.
- Confirm that sign-in works inside the installed app and that the camera scans a barcode.

### Phase 1: the core loop

- Google sign-in, automatic main household, invite links, and the household switcher.
- Locations, the built-in food catalog, custom foods, and lots.
- Barcode scanning with aliases, the add grid with search, and estimated dates with an optional real date.
- Use up, throw away, freeze, open, set the level, and move to another location.
- Shopping list that fills itself from used-up staples. Checking an item off puts it in the basket; unpacking it takes it off the list. The UI draft shows it in phase 1.
- "Use soon" home screen and search.
- German and English UI.
- Installable PWA that reads offline and queues writes offline.

### Phase 2: habits

- Fridge check: one card per lot, oldest confirmation first, with **Still here**, **Less**, and **Gone**. The check keeps the stock true without anybody editing it item by item. **Gone** logs the lot as gone, which counts as unknown, not as waste. **Less** and **Gone** show an undo message; undo puts the card back. At the end, "Fridge is up to date" says how long it took and counts what was confirmed, gone and added; for each lot that was gone, **Eaten** or **Thrown away** can be picked, and skipping that leaves it unknown.
- Check one place: the usual check asks about the fridge, so a freezer or a pantry would never get a look. With a place selected on Inventory, the check button reads "Gefrierfach prüfen" and goes through that place alone: every lot there that nobody saw today, the longest unseen first. Stopping halfway loses nothing, because the next run starts with the rest. Once everything there was seen today, the usual check is back.
- A check that opens with nothing to ask waits for the stock. A phone shows its saved copy of the kitchen first, which can be days old after a tap on a reminder. When the current stock arrives and has something to check, the check starts, so a reminder never leads to "Nothing needs a check" for food it just named.
- Unsure items: a lot nobody confirmed for three weeks shows dashed in Inventory, "last confirmed 3 weeks ago", with **Still there?**. A card on top, "3 items we are not sure about", starts a check of just those lots, wherever they are.
- Bought again: adding a food the household still has an older one of asks about that one under the new row, "Still have the open Milch from 3 Dec?", with **Still here**, **Used up** and **Threw it out**, each with undo. It asks only about a lot that is opened, not full or down to its last two pieces, at least two days old, not seen today, and that keeps three weeks at most. A sealed spare is never asked about, and neither is a lot the purchase merged into. Spices and other foods that go by their variety are asked about only for the same variety. One unpack asks at most three times. No answer changes nothing, and the fridge check asks next.
- After a receipt: the add screen closes once a receipt is added, so its questions move to a card on the tab the person lands on, **After your shop**. On Home it stands under the household's name with the other notices, on any other tab above the page. It asks the same "bought again" questions, at most three. Its count, "2 / 3", is the answers given on it that stand and the questions still open, by the table below. When lots the questions do not cover are in real doubt, it adds "2 items may already be gone." with **Check now** and, for a person fridge check pushes can reach, **Remind in 1 hr** and **Pick time**. The first is one tap, with the delay from the settings. The second opens a sheet that offers their next daily reminder, such as **Remind at 08:00**, and a date and time of their own, from five minutes to seven days ahead. A booked reminder shows as "Check reminder at 18:40" with **Cancel**, on the card and afterwards on Home until it goes out. While the card offers the check, or asks about everything a check would, Home leaves its own fridge check notice out. The reminder is sent once and only if something is still in doubt then. A receipt that was added automatically from mail brings the same card the next time the person opens Home, while that receipt still counts as new. Its push asks the card's first question, "REWE · 3 Artikel automatisch hinzugefügt. Noch Milch von vorher da?", so a tap on the push lands on the answer. It is the push that receipt sends anyway, with one more sentence, and only when an older lot was probably replaced. The card is closed with its ×, is gone after a reload or the next day, and never appears for a receipt with nothing to ask about. Nothing on it has to be answered: what is left is asked by the next fridge check.

  The count, from three open questions about milk, butter and cream. With one question open the card shows no count.

  | What happens | What the count does |
  | --- | --- |
  | An answer is tapped | It counts at once, offline too: milk 1 / 3 becomes butter 2 / 3. |
  | The server takes the answer | Nothing changes. |
  | The server refuses the answer | It no longer counts. Milk is asked again at 1 / 3, or, once it is settled elsewhere, butter is at 1 / 2. |
  | Another tab of the same browser sends the answer, and the server refuses it | Only the other tab hears of it. Here milk is asked again at 1 / 3, but once it is settled elsewhere the answer still counts: butter 2 / 3. |
  | Undo is tapped | The answer stops counting at once: milk 1 / 3. |
  | The server takes the undo | Nothing changes. |
  | The server refuses the undo | The answer counts again: butter 2 / 3. |
  | A question is settled outside the card: its food eaten from the row on Home, or answered on another phone | It leaves the total, and the question on screen keeps its number: milk 1 / 3 becomes milk 1 / 2. |
  | Another phone undoes an answer | The question is back and counts as open, not twice: milk 1 / 3. If milk is then settled outside the card, the answer given here counts: butter 2 / 3. |
  | A second open pack of the same food comes up after the first was answered | The total grows: 1 / 2 becomes 2 / 3. |
  | A fourth food could be asked about | Three at most. An answer makes no room for it, a question settled outside the card does. |
  | Another receipt is added, by hand or by mail | A new count starts at 1 with all that is open. What becomes of earlier answers no longer matters. |
  | The app is reloaded | The count is forgotten. A mailed receipt that still counts as new brings back what is open, from 1. |
  | The card is closed, or the next day comes | The count is forgotten with the card. |

- Alexa skill with the intents in [Alexa](#alexa) and the code linking flow.
- At each reminder time, Speis checks which items still need using up and whether a fridge check is due. By default, a lot is named two days before its date ("Milch läuft übermorgen ab."), while a meal can still be planned around it, then on the date, and once more on the day after ("Brot ist seit gestern drüber. Noch gut oder weg?", or for a use-by date "Hack ist seit gestern über dem Verbrauchsdatum. Bitte nicht mehr essen."); members can customize which days around the date warn them (presets 7, 3, 2, 1 days before, on the day, day after, or any custom 1–30 days before) in reminder settings, and older overdue lots only show in the app. Members toggle expiry reminders (`notify_expiry`) and fridge check reminders (`notify_check`) independently per household, sharing their scheduled times with at most one push per slot. When both are enabled, expiring items take priority; when expiry reminders are off and fridge checks are on, Speis still sends fridge checks on schedule, subject to the weekly member and two-day household cooldowns.
- One push for both: when a fridge check is due on a day that also has expiring items, its question rides along in the expiry reminder, "Joghurt läuft heute ab. Und: Ist Milch noch da?", and counts as that week's fridge check. It names a lot the warning does not name already. Before, the question was dropped on such days and tried again at the next reminder.
- One-shot fridge check reminder: a member can ask for a single fridge check push at any time within the next 7 days (or at their next daily reminder time), even when automatic weekly fridge checks (`notify_check`) are muted. It requires a connected push device and respects full reminder pause. If nothing still needs checking by the chosen time it stays quiet, and if an expiry reminder is due in the same run both arrive as one push.
- Live updates when another household member changes the stock.
- A digital PDF receipt opens as a review list on the add screen. A photo of a paper Aldi, REWE or Austrian BILLA receipt, or the screenshots of an EDEKA app receipt, opens the same list. See [Adding things: the unpack flow](#adding-things-the-unpack-flow).

### Phase 3: maybe

- Recipe ideas the household has not written down, through an LLM call with the expiring lots as input. The household's own recipes already answer "what can I cook with what expires soon?".
- Waste statistics from `discarded` events.

### Out of scope

Nutrition tracking, price tracking, and meal planning. Each of these features doubles the data-entry cost and breaks the five-second rule.

## Open decisions

None at the moment.
