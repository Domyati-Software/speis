# Speis food icon opportunities

The review led to six dedicated food drawings and eight additional groups of varieties alongside grapes and flour. The [design system](food-icons.md#variety-modifiers) lists the available choices. The counts below describe the catalog before those changes.

All 49 foods that used the generic can, tub or jar now have an ingredient label. The 15 tub assignments share 13 drawings because the protein versions of yogurt and pudding use the same illustrations as their regular counterparts.

## Evidence

The [public corpus](../backend/tests/receipts/corpus/) contains 48 receipts. This review matches each `rows[].name` in `expected.json` exactly to [labels.tsv](../backend/tests/receipts/labels.tsv). Each single food key maps to the [catalog](../backend/src/speis/foods/foods.yaml) and [artwork](../frontend/scripts/food-icons/). The counts describe parser test cases. They cannot establish how often households buy these foods.

| Scope | Printed rows | Distinct names |
| --- | ---: | ---: |
| Public corpus | 611 | 503 |
| Non-food | 112 | 101 |
| Multiple accepted food keys | 52 | 39 |
| One food key, used below | 447 | 363 |

The exact matches cover 148 of 442 catalog foods. Each row counts once regardless of pack size or quantity. The review excludes 186 labels absent from the receipts, synthetic examples and private data.

## Check against printed names

Of the 447 rows with one accepted key, 119 map to a food whose icon assignment changed in this update. Passing the full printed name as the variety selects an alternate drawing or a number for 41 rows, including 14 water rows and seven protein pudding rows. These groups overlap. In the app, the saved variety determines the result. For example, a remembered variety can replace the printed name.

## Grapes and flour

Three grape rows across three receipts give one red, one mixed and one unspecified example. The printed names are `TRAUBEN 500G ROT`, `HERZ.TRAUB.KL.MIX` and `HERZ.TRAUBEN`. Keep the base drawing for mixed and unspecified varieties. Raisins now have their own drawing.

Neither of the two flour rows, `AURORA WEIZENMEHL` and `WEIZENMEHL`, identifies a flour type. Use the selected type for the bag. The catalog offers 405, 550, 630, 1050 and Tipo 00. Keep the leading zeros. A package weight cannot establish a type.

## Additional modifiers

Counts refer to the food as a whole. The evidence column distinguishes explicit cues from other rows. Apply a modifier only to a known variety. Keep the plain drawing when the value is absent or ambiguous.

| Food | Rows | Names | Receipts | Evidence and treatment |
| --- | ---: | ---: | ---: | --- |
| Water | 15 | 8 | 10 | Eight rows say MEDIUM or MED. Six say STILL or NATURELLE. Vary the bubble count for confirmed carbonation levels. |
| UHT milk | 11 | 7 | 11 | Six rows include 1.5 or 1,5, only two with a percent sign. Put the confirmed fat percentage on the carton. |
| Protein pudding | 9 | 5 | 6 | Four vanilla cues and three SCH abbreviations. Use cream or cocoa colour when the flavour is confirmed. |
| Chocolate | 9 | 9 | 2 | Three WEISSE names and one HALBBITTER name. Vary the exposed chocolate from ivory to dark brown. |
| Pesto | 6 | 4 | 3 | Three GENO or GENOVESE rows and two ROS. rows. Change the sauce colour on a basil-labelled jar. |
| Bell peppers | 5 | 4 | 5 | Every row says MIX. Offer a multicolour cluster alongside red, yellow and green. |
| Onions | 4 | 2 | 4 | Every row says ROT. Keep the purple skin for red onions and add yellow and white skins for explicit varieties. |

## Other dedicated drawings

| Food | Rows | Names | Receipts | Illustration |
| --- | ---: | ---: | ---: | --- |
| Salami | 23 | 19 | 14 | A sausage link becomes a cut salami with flecks. |
| Chicken breast | 11 | 7 | 8 | Use a boneless fillet. Keep the drumstick for chicken legs. |
| Minced meat | 6 | 5 | 6 | A tray of mince distinguishes it from steak. |
| Muesli | 6 | 5 | 6 | A bowl of oats and fruit distinguishes it from plain wheat. |
| Protein bar | 6 | 4 | 3 | Draw a small wrapped bar to distinguish it from a chocolate slab. |
| Sliced cheese | 5 | 5 | 5 | Use a stack of slices alongside the wedge and feta block. |

## Where packaging can be reused

Each package now has a neutral base and a label selected by food key. The 16 foods sharing the can account for 20 rows across 11 receipts. Tuna accounts for eight rows across seven receipts. Its can now shows a fish. Corn has a kernel label. The 15 foods sharing the berry-labelled tub account for 28 rows across 15 receipts, including five cream cheese rows. The 18 foods sharing the berry-labelled jar account for 12 rows across six receipts. These groups overlap with the food tables above.
