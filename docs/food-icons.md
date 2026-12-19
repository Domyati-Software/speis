# Speis food icon design system

A shopper should recognise the food in a 34 px tile. The food name and variety carry the details. Speis uses the same illustration in lists, search, receipts, category cards and empty states.

## Design a food

1. **Check for an existing drawing.** Search the [icon studio](#preview-and-export) for the object. Reuse an illustration when foods share a silhouette. Check every use of its name in [foods.yaml](../backend/src/speis/foods/foods.yaml) before editing a shared drawing.
2. **Choose one identifying feature.** A tomato has a pointed crown, an apple has a leaf, and a milk carton has a folded top. Draw the object without a label first.
3. **Fit the silhouette.** Use a transparent 100 × 100 canvas. Aim for 80–90 units along the longest side. Leave about 5 units of clear space around the paint. Centre the visual weight, including any angled stems or handles.
4. **Protect the corners.** The count covers the top right and the homemade mark covers the bottom right. Keep the distinguishing feature clear of both. The tile supplies the background and corner radius.
5. **Add colour and depth.** Use the [current illustration style](#current-illustration-style) below. Check the smallest tile before adding detail.
6. **Keep the name available.** The illustration is decorative and `aria-hidden`. Keep the food name and variety in the surrounding UI. Custom foods, cooked dishes and recipes retain their letters.

### Current illustration style

Use the original `feta`, `ham` and `grape` drawings as references. Match their proportions and warm outlines. For a pack, show the front and one shaded side. For produce, draw a natural silhouette with a small asymmetry.

| Element | Starting point |
| --- | --- |
| Contour | 3 units, round joins and caps. Use brown `#543321` or a darker shade of the object. |
| Light | From the upper left. Add a short cream mark or a lighter face. |
| Shadow | One flat shape on the lower right. Follow the object's curve or fold. |
| Texture | Use a few large marks, such as cheese holes. Keep them optional for recognition. |
| Finish | Solid fills, transparent surroundings. Leave off brand marks, cast shadows, gradients and filters. |

Start with these colours from the catalog. Keep the same paint in light and dark mode. The tile changes with the theme.

| Material | Main colour | Shadow or accent | Outline |
| --- | --- | --- | --- |
| Tomato | `#f65140` | `#ce3027` | `#702b27` |
| Leaf | `#77bd4c` | `#368550` | `#284b29` |
| Bread | `#edaa50` | `#c77934` | `#543321` |
| Cheese | `#ffbf38` | `#ea8b22` | `#543321` |
| Feta | `#ffe5ae` | `#f3cf86` | `#49341e` |
| Carton | `#fffdf6` | `#93d9ef` | `#25495c` |
| Fish | `#a6dae1` | `#447887` | `#274a53` |

For a worked example, open `tomato` in [produce.json](../frontend/scripts/food-icons/produce.json). Its four layers are the red ellipse, a shadow, a green crown and a cream highlight. The shadow has no stroke, so it reads as part of the fruit.

### Size checks

[FoodIcon and Tile](../frontend/src/ui/parts.tsx) size the SVG to 76% of the tile. The drawn silhouette occupies less space than the SVG. Check the drawing at 100% browser zoom.

| Tile | Width | What to check |
| --- | --- | --- |
| `sm`, `md` | 34, 38 px | Recognisable outline without fine marks. The compact landing example can shrink to 28 px. |
| `lg`, `category` | 44, 48 px | Distinct from similar foods in a list. No badge overlap on the main feature. |
| `xl`, `hero`, `card` | 56, 68, 120 px | Clean edges, deliberate overlaps and no clipped strokes. |

## Where to draw

Keep each family together. The loader combines these files in a stable order and rejects duplicate names across files.

| File | Contents |
| --- | --- |
| [produce.json](../frontend/scripts/food-icons/produce.json) | Standalone fruit and vegetables. |
| [foods.json](../frontend/scripts/food-icons/foods.json) | Other standalone drawings, including cheese, feta and sliced cheese. |
| [packages.json](../frontend/scripts/food-icons/packages.json) | Shared containers and their ingredient labels. |
| [varieties.json](../frontend/scripts/food-icons/varieties.json) | Foods with alternate drawings, including numbered packages. |

## Preview and export

From `frontend/`, run `pnpm food-icons:studio`. Open `/scripts/icon-studio/` on the printed local URL if the browser does not open automatically. The studio needs no API or database.

1. Filter by icon name. **Save SVG** exports an editable 100 × 100 drawing without the tile or badges.
2. Add the draft to [its family](#where-to-draw) under a new lowercase, hyphenated key. Keep existing keys stable, including legacy names ending in `-outline`.
3. Store SVG elements in paint order as flat `[tag, attributes]` pairs. Use `path`, `ellipse` or `circle` with string values and React spelling such as `strokeWidth`. Flatten groups and inherit the root defaults of no fill and a rounded brown stroke. Set `stroke` to `"none"` for unoutlined shapes. Use six-digit hex colours. Each finished drawing needs a visible fill.
4. Inspect the draft in the studio. It reads all four source files directly, including unassigned keys. Try the intended tile colour and switch your browser between light and dark mode. Toggle **Badges**. Check the browser console for invalid SVG paths.

## Connect a drawing to the catalog

1. Assign its name to the relevant `icon` field in [foods.yaml](../backend/src/speis/foods/foods.yaml). Check food and category assignments separately.
2. Run `pnpm food-icons` from `frontend/`. The generator uses `uv` and the installed backend environment to run the [catalog reader](../backend/scripts/food_icons.py). It reads food and category assignments from the same decoded YAML as the app and collects the example values from each food. Missing keys, unsupported SVG elements, missing geometry and empty alternate drawings fail generation.
3. Run `mise run check:generated` and `mise run check:frontend` from the repository root. Inspect the changed tile in the app. Keep source drawings and [generated output](../frontend/src/ui/foodIcons.gen.ts) together.

## Shared packaging

Keep the container neutral in the category drawing. For individual foods, give a recognisable part a `data-part` attribute in the source SVG. The can has a `band`, the jar has `contents` and the tub (`cylinder`) has a `body`. Each food can recolour those parts and add a small illustration on the label.

For example, the tuna can uses the can outline, a blue band and two shapes for the fish and its eye.

```json
{
  "tuna-can": {
    "base": "can",
    "paint": { "band": { "fill": "#4184bb" } },
    "mark": [
      ["path", { "d": "M31 55Q47 37 63 52L75 45L73 65L63 59Q46 74 31 55Z", "fill": "#fff6d8", "stroke": "none" }],
      ["ellipse", { "cx": "41", "cy": "54", "rx": "2.7", "ry": "2.7", "fill": "#1c425a", "stroke": "none" }]
    ]
  }
}
```

[The artwork loader](../frontend/scripts/food-icons-art.ts) applies `paint` to every matching part and appends `mark` in paint order. Both are optional. The base must be a flat array. A missing base or unknown part fails generation. For example, all water glasses start with the five shapes in `glass-water:still`. Each other glass adds its own bubbles. The app receives the expanded SVG elements.

## Variety modifiers

Filter the studio by icon name and click a suggested variety under the name. Click it again to reset. You can also enter a variety such as `Rot`, `1050`, `3,5 %` or `Vanilla`. **Save SVG** exports the current card-size drawing, including its modifier.

Pass the same `variant` to `Tile` that identifies the displayed lot. Food-level summaries use the base icon when lots disagree. [foodModifiers.ts](../frontend/src/ui/foodModifiers.ts) interprets the saved variety, including printed receipt descriptions. It leaves the stored text unchanged.

| Icon | Recognised varieties | Visual cue |
| --- | --- | --- |
| `grape` | Green, red | Change the berries and their outline. Preserve the leaf and stem. |
| `flour` | 405, 550, 630, 1050, Tipo 00 | Print the digits on the bag. Preserve both zeros in 00. |
| `milk` | A selected percentage or a dairy fat description, such as 1.5% or 3,5 % | Print on the dairy carton. Volumes, discounts and lactose claims leave it blank. |
| `glass-water` | Still, medium, sparkling | Increase the bubble count with carbonation. |
| `pudding` | Vanilla, chocolate | Change the custard colour and label. |
| `yogurt` | Plain, strawberry, blueberry, cherry, peach, vanilla, chocolate | Pair a coloured lid with the fruit or flavour on the tub. |
| `bell-pepper` | Red, yellow, green, mixed | Use one coloured pepper or three peppers for a mix. |
| `onion` | Red, yellow, white | Change the skin, shadow and highlight together. |
| `pesto` | Green, red | Keep the basil label and change the sauce. |
| `chocolate-bar` | White, milk, dark | Vary the exposed chocolate and keep the wrapper. |

### Add a variety

1. Check every food sharing the icon. Use a separate key when a modifier would give another food the wrong appearance. Raisins and grapes have different keys, as do spring onions and onions.
2. Name each alternate drawing `icon:variety`, such as `grape:red`. Use a shared base and paint for colour changes. Use a complete drawing when the silhouette changes. Keep the unqualified icon key in the catalog.
3. Add a stable value to the food’s `variants` list in the catalog. For translated chips add the same key under `variant.options` in [German](../frontend/src/i18n/de.json) and [English](../frontend/src/i18n/en.json). For instance, the stored value `Rot` has the English caption `Red`. Changing an icon never changes the available choices. Existing household spellings are reused and distinct stored values remain distinct.
4. In [foodModifiers.ts](../frontend/src/ui/foodModifiers.ts), match the saved value, localised names and unambiguous receipt cues. Omit the alternate key if the base already shows the variety. The resolver returns SVG nodes and an optional caption. Keep package-specific positions and colours there.
5. For missing, unknown or conflicting cues, keep the base illustration. Mixed peppers have a dedicated drawing. Keep arbitrary user text out of SVG. Only show validated numbers on tiles at least 56 px wide.
6. Regenerate and run [the modifier tests](../frontend/src/ui/foodModifiers.test.tsx). Assert an independent visual feature, such as the fruit colour, for the selected variety. Test a printed example and a misleading input. Compare all sizes in the studio.

The [public receipt review](food-icon-opportunities.md) records the examples behind these choices.
