# Speis design system · Draft 01

Speis helps a household decide what to eat, what to buy and what to put away. Let people recognise the food first, read the date or quantity next and reach the most useful action with one hand.

## What we aim for

1. Food first. A row leads with the illustration and the name, then the date or the amount, then one way to act.
2. One way to do each thing. The same control opens the same menu on every page, and a heading looks the same above every group.
3. One main action. A view has one filled button. Everything else is soft, outlined or a text link.
4. One hand on a phone, both columns on a desk. Tabs and the main action stay within thumb reach, and a wide screen gets a second column before a row gets stretched.
5. The app answers. A tap gives under the finger, a row glides to its new place, and nothing makes anyone wait.
6. What waits for you comes first. A notice or a to-do stands above everything else on its page. See [Notices and to-dos](#notices-and-to-dos).

## Open the interactive guide

From the repository root, run `cd frontend && pnpm design-system`. Open `dist/Speis-Design-System.html` at the repository root. The file works offline. Toggle light and dark themes, switch the example controls between English and German, copy colours, try a recipe form or filter the stock list. Example changes stay in that page.

With Playwright Chromium installed, run `pnpm design-system --pdf` from `frontend` to generate the HTML and a matching PDF. To print a different theme, open the HTML, choose the theme and print with background graphics enabled.

The [guide](../frontend/scripts/design-system/guide.tsx) imports the app stylesheet, fonts, translations, food art and controls. Its [own stylesheet](../frontend/scripts/design-system/guide.css) handles the documentation layout and printing. The guide stays out of the installed app.

## Where to make changes

| Source | Owns |
| --- | --- |
| [System styles](../frontend/src/ui/system.css) | Theme colours, Tailwind colour names, measurements, the type steps and roles, surfaces, actions, navigation and fields |
| [App base](../frontend/src/index.css) | Fonts, category tiles, focus defaults, press feedback, the motion keyframes and reduced motion |
| [Motion](../frontend/src/ui/motion.ts) and [Replay](../frontend/src/ui/Replay.tsx) | Rows and blocks gliding to a new place, and a value that pops when it changes |
| [Pages](../frontend/src/ui/Page.tsx) | `TabPage`, `DetailPage` and `Back`: the frame, the width and the entrance of every page |
| [Household layout](../frontend/src/ui/household.css) | Header, tabs, the page frames, responsive food lists and the unpack area |
| [App header](../frontend/src/ui/AppHeader.tsx) | The household bar and the tabs, on the tab pages and on a food or recipe page |
| [Sheet](../frontend/src/ui/Sheet.tsx) and [stock sheets](../frontend/src/ui/StockList.tsx) | The sheet with its heading, Close button and way out, and the menu behind the “…” of a food row |
| [Toast](../frontend/src/ui/toast.tsx) and [its card](../frontend/src/ui/ToastCard.tsx) | The message after an action, with its undo |
| [Shared controls](../frontend/src/ui/parts.tsx) and [Stepper](../frontend/src/ui/Stepper.tsx) | Buttons, choices, quantities, switches, expiry badges, level labels and food tiles |
| [Action icons](../frontend/src/ui/Icon.tsx) and [food illustration guide](food-icons.md) | Recognisable controls and ingredients |
| [App shell](../frontend/src/routes/__root.tsx) and [manifest](../frontend/src/pwa/manifest.ts) | Browser chrome, startup background and install colours |

Use the same roles from sign-in through household settings. The public website and legal pages keep their own editorial styling. Camera controls stay readable over dark video. Receipt illustrations keep a light paper colour in either theme.

## Colour and meaning

Set the theme on the document with `data-app-theme`. Pick the role by its meaning. A component using `bg-card text-ink` gets both themes from one declaration.

| Role | Light | Dark | Use |
| --- | --- | --- | --- |
| `--canvas` | `#f8f8f3` | `#151a17` | Page behind the content |
| `--card` | `#ffffff` | `#212823` | Fields, grouped rows and panels |
| `--ink` | `#192e24` | `#f2f4ee` | Names, values and instructions |
| `--ink-2` | `#526459` | `#b6c4ba` | Captions and supporting text |
| `--brand` | `#2e6a4c` | `#2e6a4c` | Main action with white text |
| `--brand-ink` | `#185335` | `#a7dfb9` | Titles, text links and text on `--brand-soft` |
| `--focus` | `#26734d` | `#9fd3b4` | Keyboard outline and active field border |

Aim for a contrast ratio of at least 4.5:1 for regular text. Check the actual foreground and background together in both themes. The guide measures eight common combinations. A new combination needs its own check.

- Use `--line` around a group and `--divider` between its rows. Reserve `surface-feature` for one highlighted suggestion and `surface-report` for a dark summary. A `stat-tile` is one figure about the household that links to the page behind it.
- Pair every status colour with words or a symbol. Use `ExpiryStack` or `Pill` with the shared expiry model. In the inventory the date is coloured text (`ExpiryText`). With no fill or outline to tell the kinds apart, its words always name the kind: “MHD” or “Verbrauchsdatum” for a date ahead, “mind. haltbar bis” or “verbrauchen bis” for one that has passed. A date that Speis worked out, as after opening or freezing, also carries “~” and “geschätzt”, so nobody takes it for the one on the pack. A folded place says how much in it is due, and names the use-by date when one of those foods has it: “1 fällig, Verbrauchsdatum”. Fill a use-by badge, outline a best-before badge and show the eye and check prompt when a best-before date has passed.
- Use `--amber-ink` on `--amber-soft` for uncertain stock. Reserve the destructive action for discarding food. Keep undo visible when the action supports it.

## Type and layout

Use sentence case. Write the action as a verb and name the object when the surrounding content leaves it unclear. Keep both languages in the app dictionaries. A long German label should wrap before it pushes a control off screen, also at twice the browser's text size.

A name that someone typed can be one word as long as its field allows. The app breaks such a word inside its box. A flex or grid child that holds a name also needs `min-w-0`, or it grows past its card. A name in a list row may end in one ellipsis when a tap opens the full name. Other words wrap.

The smallest phone is 20 rem wide at the ordinary text size. Larger browser text leaves less than that, and then the room goes to the words:

- Tiles, gaps and buttons keep their ordinary size. `index.css` holds `--spacing` at 4 px below 20 rem, so use Tailwind's spacing steps and not a size in `rem`.
- What stands beside a name in a row goes under it. Put `max-[20rem]:flex-wrap` on the row and `max-[20rem]:basis-40` on the text. No phone is that narrow in `rem` at the ordinary text size.

A field shows the whole number, amount, unit or date at any text size. Give a number field `minWidth: roomFor(value)` and let its row wrap. Only a name may end in an ellipsis. Leaving a field moves nothing on the page, or the button that a finger is already on slips away and the press is lost. So a typed number counts at once, as in the editable `Stepper`.

| Role | Typeface | Phone | From 640 px |
| --- | --- | --- | --- |
| `page-title` | Fraunces 650 | 28 px | 38 px |
| `detail-title` | Fraunces 650 | 26 px | 34 px |
| `feature-title` | Fraunces 650 | 24 px | 30 px |
| `form-title` | Fraunces 650 | 22 px | 22 px |
| `sheet-title` | Nunito 800 | 21 px | 21 px |
| `section-title` | Nunito 800 | 16 px | 18 px |
| Body and standard inputs | Nunito 600 | 16 px | 16 px |
| Short labels and secondary details | Nunito 600–800 | 13 px | 13 px |

Every size is a named step. Tailwind's own steps cover most text (`text-xs` 12, `text-sm` 14, `text-base` 16, `text-lg` 18, `text-xl` 20, `text-2xl` 24). The system styles add the steps between them:

| Step | Size | For |
| --- | --- | --- |
| `text-micro` | 11 px | A count on a tile, a tag |
| `text-note` | 13 px | A caption under a name, a short label |
| `text-control` | 15 px | The words on a compact action |
| `text-lead` | 17 px | The words on a main action, a name that leads a card |
| `text-title` | 22 px | A heading inside a card or a form |
| `text-display`, `-lg`, `-xl` | 26, 34, 40 px | A display heading or a large figure |

Do not write a size in square brackets on a screen. A [test](../frontend/src/ui/system.test.ts) fails when one appears. If a size is missing, add a step or a type role to the system styles.

Use one page heading. Use `section-label` for short uppercase labels. Keep amounts aligned with tabular numerals. Let a recipe name or an illustrated welcome heading take more space when it is the focus of the task.

- Start with a 4 px grid. Use 8 px between related rows, 12 px from tile to name, 16 px at phone edges and 24 px between form sections. Wide layouts can use 32 px insets.
- Take every corner from the [radius scale](#corners). Reserve pills for choices and short states. Back and Close use circular targets.
- On phones, stack sections and leave room for the bottom tabs or fixed action and the device safe area. At 768 px, `food-grid` can show two columns. At 1024 px, move tabs into the header and place ingredients beside recipe details. Keep reading and keyboard order coherent.
- Give a page one of two widths, `--frame-wide` or `--frame-narrow`. A page of several columns, such as Home, the inventory or the settings hub, is `<TabPage width="wide">`. A page of one column, such as the shopping list or one settings section, is `<TabPage width="narrow">`. The width is a required prop, so every page states it. Pick by the content, so the width stays the same from one tab to the next.
- A focused task is one centred column of `--frame-task` at every width. That is deliberate: a task that is done step by step reads better as a column than spread across a desktop. Add or scan is the exception, with the receipt beside the food search from 1024 px.
- A page outside the tabs, such as one food or one recipe, is a `DetailPage`. From 1024 px it keeps the household bar and the tabs. A phone shows only Back. A `wide` detail page lays its two children out as two columns from 1024 px: use the extra width for a second column before you stretch a row. A `narrow` one stays one column, for a page that is read from top to bottom, such as a recipe.

### Corners

Every corner in the app is one of six steps, defined in the [app base](../frontend/src/index.css). Tailwind's other steps, such as `rounded-md`, are switched off. Pick the step by what the element is, not by the nearest number.

| Step | Size | For |
| --- | --- | --- |
| `rounded-sm` | 4 px | A mark: a thin bar, a skeleton line, a 16 px tick, a store logo, the tail of a speech bubble |
| `rounded-lg` | 8 px | A part inside a card: a tile up to 36 px, a tag, a checkbox |
| `rounded-xl` | 12 px | A compact control under 48 px, such as `action-inline` and `field-compact`, and a tile of 38 to 44 px, or of 48 px inside a card |
| `rounded-2xl` | 16 px | A card or a row, a control as tall as a row (`field`, `action-primary`, anything from 48 px), a tile from 56 px, and one of 48 px at the head of a sheet |
| `rounded-3xl` | 24 px | A sheet, a dialog, a large panel that holds other parts, the card tile, and a pill whose label can wrap |
| `rounded-full` | full | A pill, an avatar, a round button |

Where a pill's label can wrap, as in `Choice`, use `rounded-3xl` instead of `rounded-full`. At the ordinary text size one line looks the same, and the corner of a taller one does not cut into the words.

A corner inside another one takes a smaller step, so the two run side by side: a 24 px sheet holds 16 px cards, a 16 px card holds 12 px tiles, rows and controls, also a button of 48 px, and a 12 px box holds 8 px buttons and tags. For a 12 px box with buttons in it, use `surface-inset`: it gives its `action-inline` buttons the 8 px. This is about a part that sits a few pixels inside its box. A row that runs from edge to edge, or a part far from the corners, keeps its own step. In a stylesheet, write `var(--radius-2xl)`. Side and corner classes use the same steps (`rounded-t-3xl`, `rounded-br-sm`).

`pnpm check-radius`, part of `mise run lint:frontend`, fails on any other radius in a class, a stylesheet or an inline style. It also fails on a `--radius-…` that is set or cleared anywhere but in the scale, or set twice, and on a radius it cannot read, such as `rounded-[${n}px]`. It reads every string in the code as classes, so a text with the word "rounded" belongs in the i18n files; only a plain `alt`, `title`, `placeholder` or `aria-…` may hold it. The public website and the legal pages keep their own corners. Their files are listed in [radii.ts](../frontend/scripts/radii.ts), and the check skips them.

## Screens

Every screen is one of five kinds. Pick the kind first, because it decides the frame, the way back and where the main action sits.

| Kind | Screens | Frame |
| --- | --- | --- |
| Tab | Home, Inventory, Recipes, Shopping | `TabPage`. The tabs sit at the bottom on a phone and in the header from 1024 px. Add or scan is the filled action in the middle of the bar and a labelled button in the header. |
| Page behind the header | Settings and its sections, the inventory catalog, Waste, “Speis remembers”, Assistant, Speis Intelligence | `TabPage` too. It keeps the header and starts with `Back` and its heading. |
| Detail | One food, one recipe | `DetailPage` with `Back`. It renders the page's `main`, so the food or recipe heading inside it is not a second banner. Two columns from 1024 px when `wide`. |
| Focused task | Add or scan, the fridge check, the guide, a new or edited recipe | No tabs. One centred column, Close or Back at the top and one main action fixed at the bottom. |
| Sheet | The row menu, moving, quantities, pickers, confirmations | Over the page it belongs to. See below. |

A group of rows reads the same on every screen: `SectionTitle` with its count, then one surface that holds the rows. The shopping list is the exception. It is read in the shop, where seeing more of it at once matters most, so its aisles share one surface and each starts with a small heading inside it. While your own shopping trip runs, `ShoppingMode` takes the list's place: the whole row ticks, the amount is only shown, and what is in the basket folds away. The household row at the top makes room on a phone, and the tabs stay. A food row holds the tile, the name with a caption under it, the expiry badge and the “…” button. Tapping the row opens the food. The “…” opens the menu.

A lot is drawn the same way wherever it is listed:

- More than one of it is a count on the tile (`Tile` with `count`), never “×4” after the name. In the head of its sheet the amount is in the `subtitle`. On the shopping list the stepper says it, and an entry in the basket, which has no stepper, says “×4” after the name. The shopping mode shows it as a chip at the end of the row.
- How full it is reads as the bars and the word, `LevelLabel`. A counted lot says “10 pieces” in the same place. An inventory row has the date under the name, so it ends with the amount, and there the bars stand alone, named for assistive technology.
- Use `ExpiryStack` for the date badge under its caption. Inventory uses `ExpiryText`, a line of text without a pill, and the compact Home row uses `HomeExpiry`, the caption beside the badge.

### Notices and to-dos

A notice tells the household that something came in: a receipt by mail, an automatic import, a basket to unpack. A to-do waits for someone to act: a receipt to review, a fridge check that is due, the questions after a shop. Both have the highest priority on a page.

- Put them directly under the page heading, above the lists, tiles and statistics. They may push that content off the first screen. Nothing else may push them down.
- Keep that place at every width. On a wide screen they lead the first column. The order in the document is the same as on a phone, so the keyboard and a screen reader reach them first too.
- Order them by what they change. What came in goes first, because it changes the stock: receipts to review, then the questions after a shop, then automatic imports. What went stale follows: a fridge check that is due. A notice of one row, such as the basket, comes after both.
- Show one only while it applies. Never show an empty one or one that counts zero. It leaves once it is dealt with or dismissed.
- Keep each to one row with one way to act. A list, such as several receipts, gets a heading with its count and can be collapsed.
- Say a thing once. While a to-do stands at the top, the content below does not offer the same action again.
- An offer is not a notice. An invitation, the assistant or the offer of reminders asks for nothing that waits, so it goes last on the page.

### Home

Home is the household's page. Use the household's name as the `page-title` and put `AvatarStack` beside it as the link to the members. The date and `WeekStreak` sit on the line above the name on a phone and at the far end of its line from 768 px.

Keep three answers on the first screen of a 390 x 844 phone: the **Eat soon** card, two `stat-tile` links for the stock and the month, and the shopping list as a tile across both columns. Without a notice or a to-do, all three fit. [Notices and to-dos](#notices-and-to-dos) go above the card: receipts to look at, the questions after a shop and automatic imports first, then a fridge check that is due, then the first receipt recap and the basket. The offer goes last.

**Eat soon** is one `surface-group`. Its head is a `section-label` heading with the count chip, and under it one `text-lead` line that counts what is due. Its rows are compact:

- The food is on the first line. The date badge, the place and the amount are on the second. A full lot does not state its amount.
- The tile, the name and the date badge belong to the food link. The rest of the second line describes the link and both buttons.
- The filled 44 px action and the menu sit beside both lines.
- A narrow row spells out the kind of date only once the date has passed. It always keeps "MHD".
- Show three rows before the reveal control and six from 768 px, or one more when that would leave just one hidden. Fold with classes, so the first paint is right at either width.

A `stat-tile` holds one figure about the household. It has a `section-label` heading with a chevron, the figure in `app-display` with its unit beside it, one bar split by share, and a written legend with the count for every colour. The whole tile is the link, so its text is the link's name. `data-tone="report"` makes the dark tile, which belongs to the month alone. Colour a place by its kind: `bar-on` for a fridge, `chart-frozen` for a freezer, `amber-fill` for a pantry and `bar-off` for anything else. Never show a zero that stands for missing data. Leave the figure out, or say what will count. Below 360 px the tile tightens its padding and the legend drops to `text-micro`, so a place and its count stay on one line.

Below the tiles, preview the report under a `section-title` with a text link to it. Each preview is a `surface-group` whose `section-label` heading is the link and stretches over the card. The period goes under the heading, inside the same link. The rows of a preview are text, so use `FoodRow` with `linked={false}`. Draw the trend as pairs of bars on one baseline, `bar-on` for saved and `chart-discarded` for wasted. Write the sums in one sentence above it and one line for each month for screen readers. Mark an estimate with the tilde as the report does. While the report loads, hold its place with one skeleton card that outlines the trend, so the place reads as waiting where nothing pulses. If it fails, say so in one quiet line with **Try again**.

From 768 px use two columns: the receipts and notices, the card and the offer on the left, the tiles and the previews on the right. The order in the document is the same in both layouts. The tiles become three in a row, and the two lists sit side by side, once their column is wide enough. Both use a container query, so they follow the column and not the window.

Home, Recipes and the shopping list share the compact assistant offer (`AssistantPromo`). Dismissing it hides it on all three tabs. On Home the reminder and first check take priority, then the invitation, then the assistant. In the first three days of a month, last month's recap (`MonthRecap`) comes before them all. It is a `surface-report` card: a `section-label` heading, the saving as the link to the report, and the share action (`ShareLastMonth`) under it. It is an offer, so it keeps the offer's place and never stands above the food. Keep the slot empty after dismissal until the next visit.

### Sheets

Use a sheet for a short decision that needs the page behind it for context. Use a focused task when there are several steps or a keyboard for more than one field.

- Every sheet has the same head, and `Sheet` draws it: pass `title`, which names the food or asks the question. It becomes the `sheet-title` heading, names the dialog and gets the round Close button beside it. Add `subtitle` for one quiet line under it, `lead` for the tile of the food the sheet is about, and `eyebrow` for a short label or tag above the heading. A sheet that discards food passes `tone="danger"`. Do not write a heading inside a sheet. Pass `label` only where the heading changes while the sheet is open and the dialog should keep one name.
- With large text on a phone the heading goes under the tile and the whole sheet scrolls, so no heading, however long, takes the room from the actions. `sheet-panel` does this for every sheet.
- The Close button is the way out. Do not add “Cancel” or “Done” under the main action. A sheet keeps a second, worded way out only when leaving is itself a choice with a consequence, such as “Keep the estimate” or “Keep unpacking” before something is thrown away.
- A question asked before something is lost is a sheet too, `ConfirmSheet`: the question as `title`, what happens as `subtitle`, then the safe choice as the main action and the destructive one under it.
- Offer a few destinations or follow-up steps as `option-row` buttons: an icon, what it does and a chevron where it leads on.
- Offer three to five actions in one bordered list: `menu-list` with `pressable menu-row` buttons. Order them by how often they are used and put the destructive one last, with `data-tone="danger"`. An action that asks a follow-up question shows a chevron.
- A sheet closes on Escape, on browser Back, on the backdrop and with the round Close button at the top right. Focus returns to the control that opened it.
- On a phone a sheet also closes when a finger pulls it down by the bar at its top or by its heading, outside the buttons and links there. It goes with the finger. Let go a quarter of its height down, or with a flick, it closes through the same `onClose`. Otherwise it goes back up. The bar takes the finger at least 44 px high across the whole width, though it looks as thin as ever. A drag in the content only scrolls the content. A mouse selects the text of the heading and pulls by the bar. Where the text is so large that the whole sheet scrolls, the heading scrolls with it and only the bar pulls. From the small-screen breakpoint on there is no bar and no pull. `useSheetPull` does this for every sheet. The pull is a shortcut: the bar stays hidden from screen readers, and nobody needs it to close a sheet.
- Focus starts on the first control of a sheet. Pass `focus="title"` where that control is a search field on a phone, so the keyboard does not cover the list before anyone has read it. Pass `focus="close"` where every other control is disabled until something has loaded.
- A question asked while the router holds a navigation, such as the one before leaving the Add screen or an unsaved recipe, passes `history={false}`: Back has just been pressed and belongs to the router, so the sheet must not take it for itself. Escape still closes it.
- A sheet in which someone has chosen something passes `guarded`, so a stray tap beside it does not throw the choice away. Pulled down, it gives a little and goes back up. Its Close button, Escape and Back still close it.
- A sheet rises from the bottom edge on a phone and sits in the middle from 640 px. Open a second sheet in place of the first; never stack two. Focus moves into the second sheet, and closing it returns focus to the control that opened the first.
- A sheet opened inside a modal `<dialog>` has to render inside that dialog. The dialog provides itself through `SheetHost`.

### Toasts

A toast says what an action did and offers to undo it. `useToast` shows one. `useUndoable` sends a stock action and shows one that undoes it.

- A toast stands near the bottom of the screen, 104 px above the edge, so just above the tab bar. The owner decided that on 25 December 2026, after trying it at the top: “The top is unusual move it back down.” Where something higher is there that people need next, it stands 8 px above that: a sheet, the answers of a check, the buttons of a recipe, the basket on the shopping list, the ways to add on the add screen. Such a part has `data-toasts-above`. A toast also stands above the keyboard, as high as that is when the toast takes its place. A keyboard that opens or closes later does not move it.
- `useToastPlace` finds that place when the toast appears. After that only the person moves it: with a sheet or another overlay that they open or close, with a page that they go to, also with the Back of the phone, and with an action whose toast takes its place. A page that the action of the toast itself leads to and that comes late does not, unless the person went somewhere else before it came. `toastPlace.test.ts` lists what can happen in which order. Then it stands clear of the buttons there, so that a tap meant for a sheet does not undo. Nothing else brings it down, because a finger can be on its way to undo: not the server's answer, not a refusal, which stands where the toast before it stood, not a part below it, and not a sheet that closes by itself. A tap elsewhere does not change that. Only something that opens by itself could still push it up, which is why a sheet that does so waits (next point). While a finger is on the toast it does not move at all. While a finger pulls a sheet down, the toast above it stays where it is, and it comes down once the lift has closed the sheet. A sheet that opens in that moment has the toast over its buttons until the toast goes.
- A sheet that nobody opened with a tap waits until no toast is there, because its buttons would come to lie where undo was. It asks `useOpensItself`, beside the toasts. The question about expired food, the celebration and the question about a trip do that. It opens once the toast is gone, also when a finger, a mouse or the focus kept the toast longer. When the person has left the page by then, it opens as soon as they are back. Only the first opening waits: a sheet that is open stays open, and its next question comes at once, with the toast of the last answer above it.
- When an action leads to another page, give its toast `forNextPage` and show it before you navigate. It comes on the screen with that page, so it need not move. After a second it comes anyway, because a page can be slow or never come, and undo must not be lost. If the page comes after that, the toast keeps its place. Until it is on the screen its five seconds do not run, and it is the current toast already: a refusal, the next action or signing out takes its place.
- Do not put a toast into the layout of a page or a sheet. An overlay that is not a `Sheet` calls `useOverlay` and marks its own part.
- The actions are the last row, undo on the right with its arrow. Close stands above undo in the right corner. A longer message makes a toast grow upwards, so all of them keep their place. The server's answer may change the message, the second action and the colours.
- Every toast has the close button, also one without undo and an error. It is an × of 44 px with the name “Meldung schließen” or “Close message”, and it stands in the same spot in every toast. One tap, click, key or switch press sends the toast away and keeps the change, as when the time runs out. It is the way for everyone who cannot swipe, so never make a swipe the only one.
- A button acts only on a press that began on it and stayed a tap. A press that went further than 16 px runs nothing, also when it comes back. The toast follows each press on the window and not on the button, because a pointer can leave a button in one move. Each finger on the toast keeps it there until that finger lifts, and so does the focus of a keyboard or a screen reader. A press on a button does not move focus, so focus on one is always there on purpose. When the toast goes, focus returns to where it was before.
- With a finger or a pen, a swipe down or to either side sends the toast away too. The card goes with the finger, so no button moves under it. A shorter pull or one upwards lets the card go back and runs nothing. A mouse has the close button instead, and dragging it across the message selects the text.
- Tab goes from an open sheet on to the buttons of the toast and back: first the actions, then close. Escape closes only the sheet.
- A change that waits until nobody can undo it any more is the toast's `change`: `what` names it and `save` sends it. Only the toast sends it, and it goes in the same step, so undo never stands there for a change that is on its way. The request needs `OUTLIVES_PAGE` in `data/api.ts`, or a reload drops it. Make it with `unsavedChanges` in `data/unsaved.ts`, which shows it at once, sends it with `outcomeOf` and takes it back when it has to.
- A change without undo is sent at once by `useServerChange`: `change(what, request)`. It has a name as well, ends in the same ways with the same words, and answers with its `State`. Never turn that into yes or no. A form keeps what was typed until its change is saved, because an edit can be sent again without harm. Only where a second try would do something else, such as make a second place, move a receipt again or switch a role back, does the form ask `mayBeSaved` and close once the server may have the change. What was typed is gone then, also when nothing arrived. A new key for an assistant is lost with its answer as well, so its message adds that the key cannot be shown again (`lost`, the fourth argument). Known limit: someone who creates that key again can end with two connections of one name, one of them never used and without a key that anyone saw. The app cannot tell a repeated request from a second key. Only the server could. What the page showed before the server's yes is taken back by the third argument, `undo`.
- Both kinds of change end in one of four ways, the `Outcome` in `data/outcome.ts`, and a message says no more than that. *Saved*: nothing to say. *Not sent*, because the phone was offline: “Nicht gespeichert”, and it is back on the screen. *Refused*: “Ging nicht”, with the server's reason, and it is back. A step on this phone that fails before anything is sent, such as asking the browser for a push address, throws `NotStarted` and counts as refused. *Unknown*, because it left and is over without an answer that says how: “Nicht bestätigt … Sobald der Server antwortet, zeigt die App, was gilt”. It stays as it was shown until the server has been read again. Never call a change lost because its answer is, and never say that something can still happen to a request that is over.
- A message can also name a change that has not ended that way, with the other values of `State` in `ui/changes.ts`. *Running*: “Nicht bestätigt … Das kann noch gespeichert werden”. *Too late*, because the server was already ending the session: “Nicht gespeichert … Das Abmelden lief schon”, and it is back on the screen. *Undone too late*, for the same reason: “Nicht rückgängig gemacht … Das Abmelden lief schon, die Änderung bleibt”. The last three words are left out while the server has not confirmed every stock command, because nobody knows then whether it stays. Each line stays tied to its change while the message stands: a change that is saved takes its line away, and any other end changes it. Changes that stand the same way share a sentence, and `toastWords` writes all of them.
- Sign out only with `useSignOut`. Signing out belongs to the session, so it happens once, and every screen shows that it is under way. It ends the toast and waits for three kinds of change: those behind a toast, those of `useServerChange`, and stock commands. One of these that starts meanwhile joins, and the app stays usable. When a change was not saved or the server cannot be reached, the person stays signed in, and one message says why and how each change stands. Signing out is not tried again later. After 10 seconds without an answer signing out is given up. The change is not: it is on its way, and its line says how it ends. Stock commands are the exception: when only those are unconfirmed after the wait, the app asks whether to sign out all the same. While the server ends the session, a new change of any of them is turned down, at once and with its own message. The table under [Signing out](technical-design.md#signing-out) says what happens to each kind in each phase.
- The words of a toast and the space around them are in px (`[--spacing:4px]`), so a toast has one size at every text size of the browser and both actions fit at 320 px. If its space grew with the text and its words did not, “Nicht nachkaufen” would leave the card.
- Beside undo a message has three lines, because undo must not move. Without undo it has the room it needs. A name someone chose has at most one line and ends with “…”, so the words that say what happened are always there. Pass every name of a food, a place, a person or a home through `nameIn`, and keep the rest of a message beside undo to two lines at 320 px.
- A toast stays for five seconds, and starts them again when the server changes it or a finger leaves it. One that appears while someone signs out stands until signing out has ended, and has its five seconds after that, so a refusal can still be read on the sign-in page. For that time it covers about 100 px of the page, up to 130 px with three lines beside undo. An error without undo can cover more, about 230 px on a phone 320 px wide when it names two changes with long names. Anything someone needs right after an action belongs into a part with `data-toasts-above`.
- A sheet leaves 130 px free above itself when a toast is there as it opens, so the toast fits there and never covers its heading or its Close button. A sheet that is open while a toast appears passes `toasts` for the same room. On a short screen that is the sheet's to give: it gets shorter and scrolls, because the toast is there for seconds and holds the only undo.

### Empty lists

Use `EmptyState`: the fanned illustration, a `feature-title`, one sentence, and the first useful action as `action-secondary action-compact`. An empty search result is different. Keep the query visible, say that nothing matched and offer to clear it.

## Controls and states

| Need | Use |
| --- | --- |
| Main decision | `PrimaryButton` or `pressable action-primary` on a native button or link. Use a minimum height of 56 px. |
| Alternate action | `action-secondary` for a soft fill or `action-outline` for a quiet alternative. Add `action-compact` for 48 px or `action-inline` for 44 px. |
| Quiet action | `action-text`: words only, with the 44 px target. It is green by default. Say what else it is with `data-tone`, as on `action-outline`, a menu row and a sheet's heading: `quiet` for a way out that matters less, `danger` for one that removes something. Do not colour an action with a text colour class. |
| One of several steps in a sheet | `option-row`. |
| Navigation | `Back` for the way back: it returns where the person came from and falls back to the page you name. `nav-button` for another round navigation button, `icon-button` for a round 44 px target around one icon. Use links for destinations and buttons for actions. |
| Text entry | `field` around an input and icon. Use `field-frame` and `field-input` for expanding suggestions. A standard single-line field is 50 px high. |
| Selection | `Choice` for a filter or a preset (a long label wraps inside it, clear of the 24 px corner), `Segmented` for one of two or three values, `SwitchRow` for an independent setting and `Stepper` for a count. A `role="switch"` in a toolbar draws `SwitchMark` with `size="sm"`. |
| A topic of settings | `SettingCard`: the `SwitchRow` first and, while it is on, its options below as `SettingOption`. `PresetNumber` offers a few numbers and any other. |
| Food | `Tile` with the same food, variety and category colours from search to detail. Keep the name and date readable beside it. |
| Group of rows | `SectionTitle` above the group. Pass `count` to say how much is in the group. Where food in several batches shares one row, as in the inventory, count the batches. The chip sits right after the name on every page. The inventory, a long page of many groups, passes `plain` and shows the bare number. Where the rows can be filtered, pass `filter` too, so the chip stays still while someone types. Keep `aside` for a link or a legend. Pass `fold` where a group can be folded away: the whole heading becomes the button and the count stays in view. Give it `dueBadge` as `due`, so a folded group still says how much of it is due or past its date, or how much to check when only best-before dates have passed. A long name breaks, and what is due moves under it where the line is full. |
| Actions on one lot | The “…” button opens the menu from `useLotSheets`, wherever the lot is listed: consume, mark as opened, move, discard. A right click goes straight to moving. In Eat soon a long press does too (`useLongPress`). Lifting that finger presses nothing in the sheet that opened, also when a mouse or a pen was used in between; the next tap does. An inventory row is a link, where a held finger is a slow tap, so it takes the right click only (`rightClick`). |
| Sheet | `Sheet` with a `title` that names the food or asks the question, and the food's `Tile` as `lead`. Keep the display typeface for pages. |
| Word after an action | `useUndoable` for a stock action, `useToast` for anything else. Pass `tone="error"` when it failed. See Toasts. |
| Short uppercase label | `section-label`. |
| Empty list | `EmptyState` with the first useful action inside it. |
| Tick | `Checkbox`. Give it visible text, or a `label` when the row already names the food. |

Give each field a label independent of its placeholder. Aim for 44 px touch targets. Keyboard focus must remain visible above fixed controls. Use the wrapper's focus ring for a compound field. Use native disabled states, announce successful saves and keep entered values after a failed request. Respect reduced motion and reserve hover feedback for devices with a fine pointer.

The [recipe editor](../frontend/src/recipes/RecipeForm.tsx) shows how the pieces fit together. A name enables Save, Enter moves from the name to ingredient search, and quantities stay beside each ingredient. The [ingredient picker](../frontend/src/recipes/IngredientEditor.tsx) supports keyboard selection and adding an unfamiliar food.

The [inventory](../frontend/src/routes/h/$householdId/_tabs/inventory.tsx) pairs each [storage illustration](../frontend/src/ui/StorageArt.tsx) with a name, count and pressed state. Underline the active place on phones and tablets. At 1024 px, use wider buttons with a filled selection. Keep the four default choices visible on a 320 px phone. Let additional places scroll horizontally. The line under the places counts what is shown and names the chosen category. A tap on that name opens the categories as rows in a sheet, which closes once one is chosen. “All categories” at the top gives the category up and leaves the place alone. While anything is filtered, the round button after the count gives up the place, the category and the search in one tap. Where nothing matches, the page offers the same in words. The button at the end of that line switches between rows and pictures, and this device remembers which. Pictures are the same food in the same order, three beside each other on a phone and two with large text, with the same places, folding, categories and “…” menu. Food in several batches has a button there that lists them in a sheet, each with its own “…” menu, as an opened row does. Under “All”, with stock in at least two places and no search or category, a tap on a place's heading folds it, and this device remembers that. Otherwise the heading is plain. A folded heading shows how many items are due today or past their date (“2 due”), as coloured text. When all of them are past a best-before date, it asks to check them instead (“2 to check”). A search or a category opens every place, so a match is never folded away. Group food rows within one surface per section, with the date under the name, the amount at the end and a separate action button after it.

## Motion

Motion says what happened: where a sheet came from, that a tap was taken, where a row went. It never makes anyone wait. No single movement runs longer than about a third of a second, the blocks of a page have all started within a fifth of a second, and nothing blocks a tap.

| Moment | What moves |
| --- | --- |
| A page opens | Its blocks rise in one after the other. `TabPage` and `DetailPage` do this by themselves. Once the blocks have arrived the page is settled, and a block that joins later rises at once. |
| A sheet opens or closes | `Sheet` rises from the bottom edge on a phone and grows from the middle from 640 px. It leaves the same way, and one that was pulled down goes on from where the finger let go. One sheet replacing another fades where it stands. |
| A row arrives or leaves | The rows and blocks around it glide to their new place. The new row grows in, and the one that left fades where it stood. Put `data-motion` on each group and row of a list; the page does the rest. Mark a sticky bar `data-motion="still"`. |
| A tap is taken | `pressable` gives under the finger. A tab icon, a tick and a count chip pop with `pop-in`. A stepper's number ticks with `tick-in`. |
| A value changes | `Replay` plays `pop-in` or `tick-in` on a value each time it changes, never when the page opens. `CountChip`, the stepper's number and the quantity badge on a tile use it. A `Checkbox` is the exception: its tick pops whenever a ticked box appears, because on the shopping list a ticked row is a new row. |

Four curves cover everything: `--ease-out` for things that arrive, `--ease-sheet` for a sheet rising, `--ease-in` for a sheet leaving, and `--ease-spring` for the small things that confirm a tap. Do not use the spring on anything larger than the tiles of an empty state. The times that belong together are tokens beside the curves in the system styles: `--rise` and `--stagger` for a page, `--sheet-in` and `--dialog-in` for a sheet, `--pop` for a confirmed tap.

An element must not keep a transform after it has arrived, because a transformed block holds on to the fixed bars inside it. So entrances fill backwards only, and `Sheet` renders on the body. With reduced motion, things fade instead of travel, rows change place at once and a closed sheet is gone at once.

A closing sheet has already been removed by React, so `Sheet` leaves a copy behind for the way out, and so does a row that leaves a list. The copy is inert and hidden from assistive technology, but its text is in the page for a quarter of a second. The end-to-end tests therefore run with reduced motion, and the [motion spec](../frontend/e2e/motion.spec.ts) asks for motion itself. Test a motion change there.

## Speed

A household with a full pantry has a few hundred lots, and most phones are slower than the one on your desk. Check a list with 300 rows and the CPU slowed four times (Chrome's Performance panel). On that setup the inventory opens in about 1.6 s, a key in its search is on screen in about 100 ms, and switching the place takes about 50 ms. A change that makes one of these clearly worse needs a reason.

- A field answers at once; the list follows. Where typing filters a list, filter on `useDeferredValue` of the text, as the [inventory](../frontend/src/routes/h/$householdId/_tabs/inventory.tsx) does.
- A row that did not change is not drawn again. Wrap the row of a long list in `memo` and hand it the same objects and functions from one render to the next: group the data in `useMemo`, not in the JSX.
- A row off screen costs nothing. The rows and pictures of the inventory have `content-visibility: auto` with their usual height as `contain-intrinsic-size`. Such a row paints nothing outside its box, so its focus ring is drawn inside it.
- Motion moves `transform` and `opacity` only, never a size or a position that lays the page out again.
- When more than four rows come or go at once, such as after a filter, nothing glides, grows or fades. Dozens of rows in motion say nothing and cost a slow phone its frames.

## Where the app does not follow this yet

Nothing is listed right now. When you find a screen that breaks a rule above and cannot fix it in the same change, write it down here, and take it off again in the change that fixes it.

## Review a change

1. Check English and German on 320 px and 390 px phones, a tablet and a wide desktop. Try a long food name, a large count and a long translated action. Try a name of one 40-letter word, and the browser's text size doubled: nothing may scroll sideways or leave its card. `long-names.spec.ts` checks this on every page in its list, so add a new page there.
2. Check both themes, visible keyboard focus, touch, reduced motion and the area above the on-screen keyboard. Verify empty, loading, populated, disabled and error states where applicable.
3. Run `mise run check:frontend` and `mise run e2e design-system.spec.ts` from the repository root. Run the affected flow tests as well.
4. Regenerate the guide after changing a shared role. Check its samples against the app and update the documented sizes or colours in the same change.
5. After changing motion, open the guide's Motion section and try the list, the sheet and the four curves, once with reduced motion on. Run `motion.spec.ts`.
6. After changing a long list or how the page moves, try it with 300 rows and a slowed CPU, as described under Speed.
7. After changing a page that can show a notice or a to-do, check that it still stands above everything else there, on a phone and on a wide screen.
