# Receipt test data

Each [corpus folder](corpus/README.md) records the rows Speis must read from one receipt. The [matching tests](../test_receipt_matching.py) then check what a household with no saved choices sees for those rows.

For every new receipt, check each product against the original and add any new names to `labels.tsv`. Use the exact `row.name`, a tab and the correct key from `foods.yaml`. Separate equally valid keys with `|` and use `none` only for confirmed non-food purchases.

Run the following from `backend/`, replacing the folder name as needed.

```sh
uv run pytest -q 'tests/test_receipt_matching.py::test_every_receipt_item_matches[billa-ybbs]'
```

The test discovers every corpus folder. Each food needs a correct first suggestion and non-food products must have no food suggestion. A missing label, an ambiguous `?`, or a category hint fails this check.

A department subtotal can cover several foods. Match only the broad type printed on the receipt and keep `text` null. Speis never applies a saved household link to such a row.

## Receipts that are refused

`refused/<name>/` holds a photo of a receipt that is no grocery shopping, such as one from a restaurant. `expected.json` has the rows and the total that the reader for stores without rules of their own must read, and the `reason` why the relevance check in `speis/receipts/relevance.py` then refuses them. `tests/test_refused_photos.py` and the scanner test `receipt-corpus.spec.ts` check every folder. Redact a photo as for the [corpus](corpus/README.md#adding-a-receipt), but keep what tells the receipt apart, such as its table number.

## How to read ambiguous labels

- ALDI uses the same item number for Herta Finesse [ham](https://www.aldi-sued.de/produkt/herta-finesse-100-g-schinken-000000000205207001) and [turkey breast](https://www.aldi-sued.de/produkt/herta-finesse-100-g-putenbrust-000000000205207003). Use `deli_meat` when the receipt omits the variety.
- EDEKA prints `HOFGL.F.STREIFEN` for [Hofglück Speckstreifen](https://de.openfoodfacts.org/produkt/4314124702044/speckstreifen-hofgl%C3%BCck). The shopper identified the product by barcode `4314124702044`. Keep the abbreviation scoped to Hofglück.
- Kaufland's `MA.HELLE SOSSE`, `MA.FIX SPAG.TO.MO.` and `KN.FIX NUD.BRO.AUF` refer to mixes the shopper prepares. See [Maggi Helle Sauce](https://www.maggi.de/produkte/maggi-helle-sauce-3er-pack), [Maggi Fix](https://www.maggi.de/produkte/maggi-fix-spaghetti-tomate-mozzarella) and [Knorr Fix](https://www.knorr.com/de/r/blumenkohl-hirse-auflauf.html/219027).
- Kaufland shortens [Müller Doppel-Decker pudding](https://www.rewe.de/shop/p/mueller-doppeldecker-schoko-vanilla-4x125g/9784179) to `MÜ.DOPPELDECKER` and [K-Classic Delikatess Mayonnaise](https://www.lebensmittelklarheit.de/sites/default/files/2024-08/HA-04498-Kaufland%20Delikatess%20Mayonnaise-original.pdf) to `KLC.DELIK.MAYONN.`.
- The `OETK.V.` rows name Dr. Oetker Vitalis muesli, including [KnusperPlus Multifrucht](https://www.oetker.de/produkte/p/vitalis-knusperplus-multifrucht) and [Joghurt-Erdbeer](https://www.oetker.de/produkte/p/vitalis-knusper-joghurt-erdbeer). [Kölln Blütenzart](https://shop.koelln.de/kolln-blutenzarte-kollnflocken-500g.html) is rolled oats.
- [Milram Buttjer](https://www.milram.de/produkte/kaese-im-kuehlregal/buttjer-kaese/) is sliced Butterkäse. [Rügenwalder Hauchgenuss](https://www.ruegenwalder.de/de/produkte/vegane-produkte/veganer-wurstaufschnitt/veganer-hauchgenuss/schinken) is vegan deli slices.
- [VIVIL](https://www.vivil.de/pages/kraeuter/pfefferminz) sells Kräuter-Mint as cough drops and Limette-Minze as hard candy. [Knoppers NussRiegel](https://www.knoppers.de/riegel/knoppers-nussriegel) is a chocolate-coated wafer bar.
