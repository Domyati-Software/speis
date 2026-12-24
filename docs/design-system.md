# Speis design system · Draft 01

Speis helps a household decide what to eat, what to buy and what to put away. Let people recognise the food first, read the date or quantity next and reach the most useful action with one hand.

## What we aim for

1. Food first. A row leads with the illustration and the name, then the date or the amount, then one way to act.
2. One way to do each thing. The same control opens the same menu on every page, and a heading looks the same above every group.
3. One main action. A view has one filled button. Everything else is soft, outlined or a text link.
4. One hand on a phone, both columns on a desk. Tabs and the main action stay within thumb reach, and a wide screen gets a second column before a row gets stretched.
5. The app answers. A tap gives under the finger, a row glides to its new place, and nothing makes anyone wait.

## Open the interactive guide

From the repository root, run `cd frontend && pnpm design-system`. Open `dist/Speis-Design-System.html` at the repository root. The file works offline. Toggle light and dark themes, switch the example controls between English and German, copy colours, try a recipe form or filter the stock list. Example changes stay in that page.

With Playwright Chromium installed, run `pnpm design-system --pdf` from `frontend` to generate the HTML and a matching PDF. To print a different theme, open the HTML, choose the theme and print with background graphics enabled.

The [guide](../frontend/scripts/design-system/guide.tsx) imports the app stylesheet, fonts, translations, food art and controls. Its [own stylesheet](../frontend/scripts/design-system/guide.css) handles the documentation layout and printing. The guide stays out of the installed app.

## Where to make changes

| Source | Owns |
| --- | --- |
| [System styles](../frontend/src/ui/system.css) | Theme colours, Tailwind colour names, measurements, type roles, surfaces, actions, navigation and fields |
| [App base](../frontend/src/index.css) | Fonts, category tiles, focus defaults, press feedback, the motion keyframes and reduced motion |
| [Motion](../frontend/src/ui/motion.ts) | The way out of a sheet and rows gliding to a new place |
| [Household layout](../frontend/src/ui/household.css) | Header, tabs, the two page widths, responsive food lists and the unpack area |
| [App header](../frontend/src/ui/AppHeader.tsx) | The household bar and the tabs, on the tab pages and on a food or recipe page |
| [Sheet](../frontend/src/add/FoodSearch.tsx) and [stock sheets](../frontend/src/ui/StockList.tsx) | The sheet itself, and the menu behind the “…” of a food row |
| [Shared controls](../frontend/src/ui/parts.tsx) and [Stepper](../frontend/src/ui/Stepper.tsx) | Buttons, choices, quantities, switches, expiry badges and food tiles |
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

- Use `--line` around a group and `--divider` between its rows. Reserve `surface-feature` for one highlighted suggestion and `surface-report` for a dark summary.
- Pair every status colour with words or a symbol. Use `ExpiryStack` or `Pill` with the shared expiry model. Fill a use-by badge, outline a best-before badge and show the eye and check prompt when a best-before date has passed.
- Use `--amber-ink` on `--amber-soft` for uncertain stock. Reserve the destructive action for discarding food. Keep undo visible when the action supports it.

## Type and layout

Use sentence case. Write the action as a verb and name the object when the surrounding content leaves it unclear. Keep both languages in the app dictionaries. A long German label should wrap before it pushes a control off screen.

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

Use one page heading. Use `section-label` for short uppercase labels. Keep amounts aligned with tabular numerals. Let a recipe name or an illustrated welcome heading take more space when it is the focus of the task.

- Start with a 4 px grid. Use 8 px between related rows, 12 px from tile to name, 16 px at phone edges and 24 px between form sections. Wide layouts can use 32 px insets.
- Use 12 px corners for small controls, 16 px for rows and fields, 18 px for main actions and 24 px for features. Reserve pills for choices and short states. Back and Close use circular targets.
- On phones, stack sections and leave room for the bottom tabs or fixed action and the device safe area. At 768 px, `food-grid` can show two columns. At 1024 px, move tabs into the header and place ingredients beside recipe details. Keep reading and keyboard order coherent.
- Give a page one of two widths. A page of several columns, such as Eat soon, the inventory or the settings hub, fills the frame with `tab-page`. A page of one column, such as the shopping list or one settings section, adds `tab-page-narrow`. Pick by the content, so the width stays the same from one tab to the next.
- A page outside the tabs, such as one food or one recipe, shows `AppHeader` with `wideOnly`. From 1024 px it keeps the household bar and the tabs. A phone shows only Back. Use the extra width for a second column before you stretch a row.

## Screens

Every screen is one of five kinds. Pick the kind first, because it decides the frame, the way back and where the main action sits.

| Kind | Screens | Frame |
| --- | --- | --- |
| Tab | Eat soon, Inventory, Recipes, Shopping | `tab-page`. The tabs sit at the bottom on a phone and in the header from 1024 px. Add or scan is the filled action in the middle of the bar and a labelled button in the header. |
| Page behind the header | Settings and its sections, the inventory catalog, Waste, “Speis remembers”, Assistant, Speis Intelligence | `tab-page`, with `tab-page-narrow` for one column. It keeps the header and starts with Back and a `detail-title`. |
| Detail | One food, one recipe | `AppHeader` with `wideOnly`, Back, a `detail-title`, and a wider or two-column layout from 1024 px. |
| Focused task | Add or scan, the fridge check, the guide, a new or edited recipe | No tabs. One centred column, Close or Back at the top and one main action fixed at the bottom. |
| Sheet | The row menu, moving, quantities, pickers, confirmations | Over the page it belongs to. See below. |

A group of rows reads the same on every screen: `SectionTitle` with its count, then one surface that holds the rows. A food row holds the tile, the name with a caption under it, the expiry badge and the “…” button. Tapping the row opens the food. The “…” opens the menu.

### Sheets

Use a sheet for a short decision that needs the page behind it for context. Use a focused task when there are several steps or a keyboard for more than one field.

- Start with a `sheet-title` that names the food or asks the question. A sheet that discards food colours its title with `--danger-ink`.
- Offer three to five actions in one bordered list. Order them by how often they are used and put the destructive one last, in red. An action that asks a follow-up question shows a chevron.
- A sheet closes on Escape, on browser Back, on the backdrop and with a round Close button at the top right. Focus returns to the control that opened it.
- A sheet rises from the bottom edge on a phone and sits in the middle from 640 px. Open a second sheet in place of the first; never stack two.

### Empty lists

Use `EmptyState`: the fanned illustration, a `feature-title`, one sentence, and the first useful action as `action-secondary`. An empty search result is different. Keep the query visible, say that nothing matched and offer to clear it.

## Controls and states

| Need | Use |
| --- | --- |
| Main decision | `PrimaryButton` or `pressable action-primary` on a native button or link. Use a minimum height of 56 px. |
| Alternate action | `action-secondary` for a soft fill or `action-outline` for a quiet alternative. Add `action-compact` for 48 px or `action-inline` for 44 px. |
| Navigation | `nav-button` with an accessible Back or Close label. Use links for destinations and buttons for actions. |
| Text entry | `field` around an input and icon. Use `field-frame` and `field-input` for expanding suggestions. A standard single-line field is 50 px high. |
| Selection | `Choice` for a filter, `Segmented` for one value, `SwitchRow` for an independent setting and `Stepper` for a count. |
| Food | `Tile` with the same food, variety and category colours from search to detail. Keep the name and date readable beside it. |
| Group of rows | `SectionTitle` above the group. Pass `count` to say how many rows follow. The chip sits right after the name on every page. Keep `aside` for a link or a legend. |
| Actions on one lot | The “…” button opens `StockSheets` with the menu, wherever the lot is listed: consume, mark as opened, move, discard. Right-click and long press go straight to moving. |
| Sheet | `Sheet` with a `sheet-title` heading. Keep the display typeface for pages. |
| Empty list | `EmptyState` with the first useful action inside it. |
| Tick | `Checkbox`. Give it visible text, or a `label` when the row already names the food. |

Give each field a label independent of its placeholder. Aim for 44 px touch targets. Keyboard focus must remain visible above fixed controls. Use the wrapper's focus ring for a compound field. Use native disabled states, announce successful saves and keep entered values after a failed request. Respect reduced motion and reserve hover feedback for devices with a fine pointer.

The [recipe editor](../frontend/src/recipes/RecipeForm.tsx) shows how the pieces fit together. A name enables Save, Enter moves from the name to ingredient search, and quantities stay beside each ingredient. The [ingredient picker](../frontend/src/recipes/IngredientEditor.tsx) supports keyboard selection and adding an unfamiliar food.

The [inventory](../frontend/src/routes/h/$householdId/_tabs/inventory.tsx) pairs each [storage illustration](../frontend/src/ui/StorageArt.tsx) with a name, count and pressed state. Underline the active place on phones and tablets. At 1024 px, use wider buttons with a filled selection. Keep the four default choices visible on a 320 px phone. Let additional places scroll horizontally. Group food rows within one surface per section, with the expiry badge and a separate action button at the end of each row.

## Motion

Motion says what happened: where a sheet came from, that a tap was taken, where a row went. It never makes anyone wait, so nothing runs longer than about a third of a second and nothing blocks a tap.

| Moment | What moves |
| --- | --- |
| A page opens | Its blocks rise in one after the other. `tab-page` does this by itself. A page outside the tabs puts `page-enter` on the block that holds its content. |
| A sheet opens or closes | `Sheet` rises from the bottom edge on a phone and grows from the middle from 640 px. It leaves the same way. One sheet replacing another fades where it stands. |
| A row arrives or leaves | The rows and blocks around it glide to their new place, and the new row grows in. Pass `listMotion` as the `ref` of the page and put `data-motion` on each group and row. |
| A tap is taken | `pressable` gives under the finger. A tab icon, a tick and a count chip pop with `pop-in`. A stepper's number ticks with `tick-in`. |
| A count changes | `CountChip` pops only when its number changes, never when the page opens. Use `useChanged` for the same rule elsewhere. |

Three curves cover everything: `--ease-out` for things that arrive, `--ease-sheet` for a sheet, and `--ease-spring` for the small things that confirm a tap. Do not use the spring on anything larger than an icon.

An element must not keep a transform after it has arrived, because a transformed block holds on to the fixed bars inside it. So entrances fill backwards only, and `Sheet` renders on the body (or the open modal dialog). With reduced motion, things fade instead of travel, and rows change place at once.

## Where the app does not follow this yet

These are known gaps. Fix one when you touch the screen, and take it off this list in the same change.

- Some sheets still close with “Cancel” or “Done” at the bottom, or “Cancel” at the top right, where the rule is the round Close button.
- Eat soon and the inventory draw the same food differently: the count, the level bars and the date label.
- Back comes in three shapes, and empty states use three button styles.
- The shopping row builds its own quantity control where `Stepper` belongs.
- The focused tasks stay a phone-width column on a desktop.
- The Speis Intelligence offer repeats on three tabs.
- Many buttons and font sizes are written by hand where an `action-*` class or a type role exists.
- A row that leaves a list disappears at once; only the rows around it move.
- `Sheet` lives in the add screen's `FoodSearch.tsx`, although every screen uses it. It belongs in `ui/`.
- `motion.ts` repeats the `--ease-out` curve of `system.css`, because a scripted animation cannot read a CSS variable by name. Change both together.

## Review a change

1. Check English and German on 320 px and 390 px phones, a tablet and a wide desktop. Try a long food name, a large count and a long translated action.
2. Check both themes, visible keyboard focus, touch, reduced motion and the area above the on-screen keyboard. Verify empty, loading, populated, disabled and error states where applicable.
3. Run `mise run check:frontend` and `mise run e2e design-system.spec.ts` from the repository root. Run the affected flow tests as well.
4. Regenerate the guide after changing a shared role. Check its samples against the app and update the documented sizes or colours in the same change.
5. After changing motion, open the guide's Motion section and try the list, the sheet and the three curves, once with reduced motion on.
