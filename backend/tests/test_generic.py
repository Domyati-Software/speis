"""A receipt from a store without rules of its own reads with the rules for any store, and text
that is no receipt does not. `scripts/generic_receipts.py` prints the same comparison for every
receipt Speis has."""

import json
from pathlib import Path
from time import perf_counter
from typing import Any

import msgspec
import pytest

from speis.receipts.generic import parse_document, parse_generic
from speis.receipts.lines import AmountMissing, NotAReceipt, NotGrocery
from speis.receipts.relevance import grocery_relevance
from speis.receipts.stores import PARSERS, UPLOAD_PARSERS, parse_receipt
from tests.receipt_image import photo
from tests.stock_helpers import Home, lidl_pdf

RECEIPTS = Path(__file__).parent / "receipts"
GENERIC = RECEIPTS / "generic"
OTHER_STORES = sorted(path for path in (GENERIC / "receipts").iterdir() if path.is_dir())
NOT_RECEIPTS = sorted((GENERIC / "not").glob("*.txt"))
# The corpus PDFs whose rows the rules for any store give exactly, alone. EDEKA's counter goods
# print as a category, which only EDEKA's rules know is no product, and Wolt prints `3.19`.
SAME_AS_THEIR_STORE = [
    "kaufland-1",
    "kaufland-2",
    "kaufland-3",
    "kaufland-4",
    "kaufland-5",
    "kaufland-ebon",
    "nahkauf-ebon",
    "rewe-ebon",
    "rewe-paper-ebon",
]


def expected(receipt: Path) -> dict[str, Any]:
    return json.loads((receipt / "expected.json").read_text())


@pytest.mark.parametrize("receipt", OTHER_STORES, ids=lambda receipt: receipt.name)
def test_a_receipt_of_a_store_without_rules_reads_as_another_store(receipt: Path) -> None:
    parsed = parse_receipt((receipt / "receipt.txt").read_text(), UPLOAD_PARSERS)

    assert parsed.store == "other"
    rows = [{"text": row.text, "name": row.name, "units": row.units} for row in parsed.lines]
    assert msgspec.to_builtins({"rows": rows, "missing": parsed.missing}) == expected(receipt)


NOT_GROCERY = {"online-invoice", "wolt-restaurant"}


@pytest.mark.parametrize("text", NOT_RECEIPTS, ids=lambda text: text.stem)
def test_text_with_amounts_that_is_no_receipt_is_not_read(text: Path) -> None:
    raw = text.read_text()
    if text.stem in NOT_GROCERY:
        doc = parse_document(raw, proven_only=True)
        assert not grocery_relevance(doc, raw, channel="pdf").keep
        with pytest.raises(NotGrocery):
            parse_receipt(raw, UPLOAD_PARSERS)
    else:
        with pytest.raises(NotAReceipt):
            parse_generic(raw)


@pytest.mark.parametrize("receipt", SAME_AS_THEIR_STORE)
def test_the_rules_for_any_store_read_a_known_store_as_its_own_rules_do(receipt: str) -> None:
    text = (RECEIPTS / "corpus" / receipt / "receipt.txt").read_text()

    generic = parse_receipt(text, {"other": parse_generic}).lines
    store = parse_receipt(text, PARSERS).lines
    assert [(line.text, line.name, line.units, line.unit_price_cents) for line in generic] == [
        (line.text, line.name, line.units, line.unit_price_cents) for line in store
    ]


def test_a_store_with_rules_keeps_its_own() -> None:
    text = (RECEIPTS / "corpus" / "edeka-b-ebon" / "receipt.txt").read_text()

    assert parse_receipt(text, UPLOAD_PARSERS) == parse_receipt(text, PARSERS)


@pytest.mark.parametrize(
    "text",
    [
        "LIDL\nMilch 1,19 A\nzu zahlen 1,19 EUR",
        "LIDL\nMilch 1,19 A\nButter 2,29 A\nzu zahlen 3,49 EUR",
        "LIDL\nMilch 1,19 A\nButter 2,29 A\nzu zahlen 3,48",
        "LIDL\nPfand 0,25 A\nLeergut -0,25 A\nzu zahlen 0,00 EUR",
    ],
    ids=["one-line", "wrong-sum", "no-currency", "nothing-bought"],
)
def test_amounts_that_do_not_make_a_receipt(text: str) -> None:
    with pytest.raises(NotAReceipt):
        parse_generic(text)


def test_a_count_line_belongs_to_the_item_whose_amount_it_gives() -> None:
    text = "EUR\nMilch 1,19 A\n2 x 0,79\nBananen 1,58 A\nEier 2,49 A\n3 x 0,83\nSUMME 5,26"

    assert [(line.name, line.units) for line in parse_generic(text).lines] == [
        ("MILCH", 1),
        ("BANANEN", 2),
        ("EIER", 3),
    ]


def test_a_net_weight_line_gives_its_amount_to_the_name_above() -> None:
    text = "EUR\nLeberkaese\n0,158 kg(N) × 19,90 EUR/kg  3,14 A\nBrot  1,00 A\nSUMME:  4,14"  # noqa: RUF001

    assert [(line.name, line.units) for line in parse_generic(text).lines] == [
        ("LEBERKAESE", 1),
        ("BROT", 1),
    ]
    with pytest.raises(NotAReceipt):
        parse_generic(text.replace("kg(N)", "kg(X)"))


def test_a_separate_tax_column_can_precede_the_amount() -> None:
    text = (
        "Vitamin C  B  1.65\nNachlass  -1.65\nPfand  D  0.25\n"
        "2x0.95\nKaffee  C  1.90\nSumme EUR 2.15"
    )
    assert [(line.name, line.units) for line in parse_generic(text).lines] == [
        ("VITAMIN C", 1),
        ("KAFFEE", 2),
    ]


def test_a_tax_column_does_not_remove_letters_within_product_names() -> None:
    text = (
        "Milch  B  1.00\nVitamin C  2.00\nBrot  C  3.00\nMineralwasser 1,5L C  0.45\nSumme EUR 6.45"
    )
    assert [line.name for line in parse_generic(text).lines] == [
        "MILCH",
        "VITAMIN C",
        "BROT",
        "MINERALWASSER 1,5L",
    ]


def test_one_isolated_letter_does_not_make_a_tax_column() -> None:
    text = "Vitamin  C  1.00\nWasser  1.50\nSumme EUR 2.50"
    assert [line.name for line in parse_generic(text).lines] == ["VITAMIN C", "WASSER"]


def test_prices_with_a_currency_prefix_and_a_signed_void_read() -> None:
    text = "Milch 2 x €1,19 €2,38 A\nButter €2.29 A\nKekse €0,99\nKekse -€0,99\nSUMME €4,67"

    assert [(line.name, line.units) for line in parse_generic(text).lines] == [
        ("MILCH", 2),
        ("BUTTER", 1),
    ]


def test_an_unsigned_coupon_reconciles_the_subtotal_and_total() -> None:
    text = "Milch €1,19\nButter €2,29\nZwischensumme €3,48\n10% Rabatt €0,35\nSumme €3,13"

    assert [line.name for line in parse_generic(text).lines] == ["MILCH", "BUTTER"]

    with pytest.raises(NotAReceipt):
        parse_generic(text.replace("Summe €3,13", "Summe €3,83"))


@pytest.mark.parametrize("total", ["Summe €6,61\n", ""])
def test_a_tax_table_cannot_supply_the_receipt_total(total: str) -> None:
    with pytest.raises(NotAReceipt):
        parse_generic(f"Milch €1,19\nButter €2,29\n{total}B 7%: €1,22\nA 19%: €5,39\nTotal €6,61")


async def test_an_uploaded_receipt_of_any_store_is_read(anna: Home) -> None:
    response = await anna.read_receipt(lidl_pdf())

    assert response.status_code == 200, response.text
    receipt = response.json()
    assert receipt["store"] == "other"
    assert [item["name"] for item in receipt["items"]] == ["MILCH", "BUTTER"]


@pytest.mark.ocr
async def test_a_sharp_photo_of_a_receipt_of_any_store_is_read(anna: Home) -> None:
    penny = GENERIC / "receipts" / "penny"

    response = await anna.read_receipt_photo(photo((penny / "receipt.txt").read_text()))

    assert response.status_code == 200, response.text
    receipt = response.json()
    assert receipt["store"] == "other"
    rows = [{key: item[key] for key in ("text", "name", "units")} for item in receipt["items"]]
    assert rows == expected(penny)["rows"]


@pytest.mark.parametrize("suffix", [".", ",", ":", " |", " ctrl"])
def test_short_trailing_noise_reconciles(suffix: str) -> None:
    text = f"EUR\nMilch 1,15 A{suffix}\nBrot 9,76 EUR{suffix}\nzu zahlen 10,91 *"
    assert [(r.name, r.units) for r in parse_generic(text).lines] == [("MILCH", 1), ("BROT", 1)]
    with pytest.raises(NotAReceipt):
        parse_generic(text.replace("10,91", "10,90"))


@pytest.mark.parametrize(
    "text",
    [
        "EUR\nMilch 1,15 2,30 A.\nBrot 2,00 4,00 A.\nTotal 6,30 *",
        "EUR\nMilch 1,15A 2,30\nBrot 2,00B 4,00\nTotal 6,30",
        "EUR\nMilch 1.15 2.30\nBrot 2.00 4.00\nTotal 6.30",
        "EUR\nMilch 1,15 A 7\nBrot 2,00 B 8\nTotal 3,15 *",
        "EUR\nMilch 1,15 12\nBrot 2,00 13\nTotal 3,15 *",
        "EUR\nMilch 1,15 A.\nBrot 2,00 B.\nTotal 3,15 1",
    ],
)
def test_trailing_noise_cannot_hide_an_extra_column(text: str) -> None:
    with pytest.raises(NotAReceipt):
        parse_generic(text)


def test_percentage_product_names_and_quote_titles() -> None:
    milk = "Frischemarkt\nEUR\n1,5% H-Milch  1,19 B\nButter 250g  2,39 B\nSUMME EUR  3,58\n"
    assert [line.name for line in parse_generic(milk).lines] == ["1,5% H-MILCH", "BUTTER 250G"]

    promo = (
        "Frischemarkt\nEUR\nANGEBOT Butter 250g  1,99 B\nVollmilch 1L  1,09 B\nSUMME EUR  3,08\n"
    )
    assert [line.name for line in parse_generic(promo).lines] == [
        "ANGEBOT BUTTER 250G",
        "VOLLMILCH 1L",
    ]

    with pytest.raises(NotAReceipt):
        parse_generic("Angebot\nVollmilch 1L  1,09 B\nButter 250g  2,39 B\nSUMME EUR  3,48\n")


def test_invoice_table_supports_net_gross_headers_chf_and_rejects_bad_net_tax() -> None:
    net_gross = (
        "Artikel Menge MwSt Netto Brutto\n"
        "Vollmilch 1l 2 7% 2,00 € 2,14 €\n"
        "Butter 250g 1 7% 3,00 € 3,21 €\n"
        "Gesamtbetrag 5,35 €\n"
    )
    assert [
        (line.name, line.units, line.unit_price_cents) for line in parse_generic(net_gross).lines
    ] == [
        ("Vollmilch 1l", 2, 107),
        ("Butter 250g", 1, 321),
    ]

    bad_net = (
        "Pos Bezeichnung Steuersatz Menge Betrag\n"
        "(Netto)\n"
        "1 Kaffeebohnen 1kg 7,0% 1 10,00 € 10,70 €\n"
        "2 Zucker 1kg 7,0% 1 2,00 € 2,14 €\n"
        "Nettogesamt 13,00 €\n"
        "Umsatzsteuer 7,0 % 0,84 €\n"
        "Rechnungsbetrag 12,84 €\n"
    )
    with pytest.raises(NotAReceipt):
        parse_generic(bad_net)

    bad_vat = (
        "Artikel Menge Einzelpreis Gesamt\n"
        "Kaffeebohnen 1kg 1 10,00 € 10,00 €\n"
        "Zucker 1kg 1 2,00 € 2,00 €\n"
        "Nettogesamt 12,00 €\n"
        "zzgl. 7% MwSt 1,84 €\n"
        "Gesamtbetrag 12,84 €\n"
    )
    with pytest.raises(NotAReceipt):
        parse_generic(bad_vat)

    chf = (
        "Artikel Menge Einzelpreis Gesamt\n"
        "Vollmilch 1l 2 CHF 1.80 CHF 3.60\n"
        "Butter 250g 1 CHF 3.40 CHF 3.40\n"
        "Gesamt CHF 7.00\n"
    )
    assert [
        (line.name, line.units, line.unit_price_cents) for line in parse_generic(chf).lines
    ] == [
        ("Vollmilch 1l", 2, 180),
        ("Butter 250g", 1, 340),
    ]


def test_layer_1_modules_do_not_import_food_catalog() -> None:
    import ast

    receipts_dir = Path(__file__).parents[1] / "src" / "speis" / "receipts"
    for module in (
        "amounts.py",
        "generic.py",
        "tables.py",
        "wholesale.py",
        "till.py",
        "till_lines.py",
        "till_items.py",
        "till_repair.py",
        "till_photo.py",
        "verify.py",
    ):
        tree = ast.parse((receipts_dir / module).read_text())
        for node in ast.walk(tree):
            if isinstance(node, ast.ImportFrom) and node.module:
                assert not node.module.startswith("speis.foods"), f"{module} imports {node.module}"
            if isinstance(node, ast.Import):
                for alias in node.names:
                    assert not alias.name.startswith("speis.foods"), (
                        f"{module} imports {alias.name}"
                    )


def test_mixed_decimal_marks_and_starred_digit_tax_codes_reconcile() -> None:
    text = "EUR\nVolvic  8,10  8\n50% Ausverkauf  -4.05\nPfand  1,50*8\nSumme  5,55 EUR"
    assert [(r.name, r.units) for r in parse_generic(text).lines] == [("VOLVIC", 1)]
    assert [(r.name, r.units) for r in parse_generic(text.replace("*8", "-8")).lines] == [
        ("VOLVIC", 1)
    ]
    with pytest.raises(NotAReceipt):
        parse_generic(text.replace("5,55", "5,54"))
    with pytest.raises(NotAReceipt):
        parse_generic(text.replace("1,50*8", "1,508"))


def test_a_digit_tax_code_against_the_euro_sign_and_a_counted_deposit_reconcile() -> None:
    text = (
        "Haferkekse 175G  2,29 € 7\n"
        "Apfelschorle 0,5  1,59€7\n"
        "Pfand MW 1x0,15 E (Pfand)  0,15 € 7\n"
        "Summe  4,03 €"
    )
    assert [line.name for line in parse_generic(text).lines] == [
        "HAFERKEKSE 175G",
        "APFELSCHORLE 0,5",
    ]
    with pytest.raises(NotAReceipt):
        parse_generic(text.replace("4,03", "4,02"))


def test_an_amount_whose_name_ocr_lost_is_missing() -> None:
    parsed = parse_generic(
        "Haferkekse 175G  2,29 € 7\n1,79 € 7\nApfelschorle 0,5  1,59 € 7\nSumme  5,67 €"
    )
    assert [line.name for line in parsed.lines] == ["HAFERKEKSE 175G", "APFELSCHORLE 0,5"]
    assert parsed.missing == AmountMissing(179)
    assert parse_generic("Milch  1,15 A\nBrot  2,00 A\nSumme  3,15 €").missing is None


def test_a_percentage_in_a_product_name_is_not_an_inline_discount() -> None:
    text = "EUR\nPizza 8,00 B\n25% Schokolade 2,00 B\nPfand 1,00 B\nSumme 11,00 EUR"
    assert [line.name for line in parse_generic(text).lines] == ["PIZZA", "25% SCHOKOLADE"]
    with pytest.raises(NotAReceipt):
        parse_generic(text.replace("11,00", "7,00"))


def test_unsigned_inline_discounts_reconcile_without_accepting_mismatched_rates() -> None:
    text = "EUR\nVolvic 8,10 B\n50% Ausverkauf 4,05\nPfand 1.50*8\nSumme 5,55 EUR"
    assert [(line.name, line.units) for line in parse_generic(text).lines] == [("VOLVIC", 1)]

    coupon = "EUR\nMilch 2,00 A\nCoupon 0,50\nSumme 1,50 EUR"
    assert [(line.name, line.units) for line in parse_generic(coupon).lines] == [("MILCH", 1)]

    with pytest.raises(NotAReceipt):
        parse_generic("EUR\nVolvic 8,10 B\n50% Ausverkauf 3,00\nPfand 1,50 B\nSumme 6,60 EUR")
    with pytest.raises(NotAReceipt):
        parse_generic(text.replace("5,55", "5,54"))


def test_a_net_price_table_with_rate_vat_reconciles_and_wraps_names() -> None:
    text = (
        "Pos. GTIN Bezeichnung Menge Inhalt VP Einzelpreis* Warenwert* MwSt\n"
        "1 4000503100500 WIENER WUERST.250G 2 1 GL 4,190 8,38 7,0 %\n"
        "2 5014442014452 CHEDDAR KRAEUT.&KNOB51%\n"
        "ILC150G\n"
        "1 1 PG 3,690 3,69 7,0 %\n"
        "3 4002671157751 HUETTENKAESE 200G 2 1 BE M 1,320 2,64 7,0 %\n"
        "4 90486883 RED BULL 0,25L 1 1 DS 1,190 1,19 19,0 %\n"
        "5 879170 DPG  0,25 EUR FLASCHE / DOSE 1 1 FL 0,250 0,25 19,0 %\n"
        "MwSt-Satz Ware Leergut Wa-Wert MwSt Gesamt\n"
        "19,0 % 1,19 0,25 1,44 0,27 1,71\n"
        "7,0 % 14,71 0,00 14,71 1,03 15,74\n"
        "EUR 17,45\n"
    )
    parsed = parse_generic(text)
    assert [(line.name, line.units, line.unit_price_cents) for line in parsed.lines] == [
        ("WIENER WUERST.250G", 2, 448),
        ("CHEDDAR KRAEUT.&KNOB51% ILC150G", 1, 395),
        ("HUETTENKAESE 200G", 2, 141),
        ("RED BULL 0,25L", 1, 142),
    ]
    with pytest.raises(NotAReceipt):
        parse_generic(text.replace("EUR 17,45", "EUR 17,46"))
    with pytest.raises(NotAReceipt):
        parse_generic(text.replace("14,71 0,00 14,71 1,03 15,74", "14,70 0,00 14,70 1,03 15,73"))


def test_a_net_price_table_with_code_vat_and_invoice_number_reconciles() -> None:
    text = (
        "RECHNUNGS-NR. 21.02.2026/029/0/0/0032/004549\n"
        "MM ART.-NR EAN ARTIKEL PACK EINZEL INHALT KOLLI MENGE GESAMT M STÜCK\n"
        "BEZEICHNUNG PREIS KOLLI PREIS PREIS PREIS\n"
        "----------------------------------------------------------------\n"
        "**** Backwaren ****\n"
        "048755.3 4260006380483 LAUGEN-KAESE-STANGE ST 1,690 1 1,69 2 3,38 B 1,690\n"
        "**** Bier / AfG ****\n"
        "067848.2 90486500 0,25l RED BULL SF DS 0,830 1 0,83 4 3,32 A 0,830 W\n"
        "+ 031199.3 DPG LEERGUT EURO 0,25 ST 0,250 1 0,25 4 1,00 A 0,250\n"
        "----------------------------------------------------------------\n"
        "3,32 A=19,00% 0,63 3,95\n"
        "3,38 B= 7,00% 0,24 3,62\n"
        "LEERGUT: 1,00 A=19,00% 0,19 1,19\n"
        "SUMME EUR 8,76\n"
    )
    parsed = parse_generic(text)
    assert [(line.name, line.units, line.unit_price_cents) for line in parsed.lines] == [
        ("LAUGEN-KAESE-STANGE", 2, 181),
        ("0,25L RED BULL SF", 4, 99),
    ]
    with pytest.raises(NotAReceipt):
        parse_generic(text.replace("SUMME EUR 8,76", "SUMME EUR 8,75"))
    with pytest.raises(NotAReceipt):
        parse_generic(text.replace("3,38 B= 7,00% 0,24 3,62", "3,37 B= 7,00% 0,24 3,61"))


def test_invoice_table_with_unbracketed_tax_total_joined_count_and_packaging_fee() -> None:
    # The visual layout prints the count first. Plain text extraction can move it behind the
    # tax rate with no space between ("7.0%6"), and neither may leave a cell in the name.
    layout = (
        "Menge  Bezeichnung  Größe  MwSt.  Preis/Stk.  Gesamt\n"
        "6  Hofgut - Linsensuppe  400g  7.0%  2,49 €  14,94 €\n"
        "3  Wiesenmühle - Dinkelnudeln  500g  7.0%  1,99 €  5,97 €\n"
        "Zwischensumme:  20,91 €\n"
        "Kühlverpackung:  3,50 €\n"
        "enthaltene MwSt. 7.0% (Nettobetrag 22,81 €):  1,60 €\n"
        "Gesamtsumme inkl. MwSt.:  24,41 €\n"
    )
    joined = (
        "Menge Bezeichnung Größe MwSt. Preis/Stk. Gesamt\n"
        "Hofgut - Linsensuppe 400g 7.0%6 2,49 € 14,94 €\n"
        "Wiesenmühle - Dinkelnudeln 500g 7.0%3 1,99 € 5,97 €\n"
        "Zwischensumme: 20,91 €\n"
        "Kühlverpackung: 3,50 €\n"
        "enthaltene MwSt. 7.0% (Nettobetrag 22,81 €): 1,60 €\n"
        "Gesamtsumme inkl. MwSt.: 24,41 €\n"
    )
    for text in (layout, joined):
        doc = parse_document(text, proven_only=True)
        assert doc.tier == "exact"
        # The packaging fee counts toward the total but is no purchase.
        assert [(line.name, line.units, line.unit_price_cents) for line in doc.receipt.lines] == [
            ("Hofgut - Linsensuppe 400g", 6, 249),
            ("Wiesenmühle - Dinkelnudeln 500g", 3, 199),
        ]
        with pytest.raises(NotAReceipt):
            parse_generic(text.replace("24,41 €", "24,42 €"))


def test_a_joined_count_beside_a_position_number_or_of_zero() -> None:
    joined = "1 Milch 7.0%2 4,98 €\n2 Butter 7.0%3 5,97 €\nGesamt 10,95 €\n"
    # The number that starts the row is its position, or is just printed there: the count is joined.
    numbered = f"Pos. Bezeichnung MwSt. Menge Gesamt\n{joined}"
    assert [(line.name, line.units) for line in parse_generic(numbered).lines] == [
        ("Milch", 2),
        ("Butter", 3),
    ]
    # A count of zero for goods that cost something is misread: no row is dropped for it.
    unread = (
        "Bezeichnung MwSt. Menge Gesamt\nMilch {} 4,98 €\nButter 7.0%3 5,97 €\nGesamt 10,95 €\n"
    )
    # Nor does another reader take the joined counts for a part of the names.
    for zero in ("7.0%0", "7.0% 0"):
        with pytest.raises(NotAReceipt):
            parse_generic(unread.format(zero))
    # A name can start with a number while other rows show that the count is joined.
    named = (
        "Menge Bezeichnung MwSt. Preis/Stk. Gesamt\n7 Up 7.0%6 0,99 € 5,94 €\n"
        "Butter 7.0%1 1,99 € 1,99 €\nGesamt 7,93 €\n"
    )
    assert [(line.name, line.units) for line in parse_generic(named).lines] == [
        ("7 Up", 6),
        ("Butter", 1),
    ]


def test_a_packaging_fee_with_its_tax_rate_is_no_purchase() -> None:
    text = (
        "Bezeichnung Menge Stückpreis Gesamt\nMilch 2 2,49 € 4,98 €\nButter 1 1,99 € 1,99 €\n"
        "Kühlverpackung 7% 1,00 €\nGesamt 7,97 €\n"
    )
    assert [line.name for line in parse_generic(text).lines] == ["Milch", "Butter"]


def test_a_dated_offer_is_no_receipt() -> None:
    rows = (
        "Bezeichnung Menge Einzelpreis Gesamt\nMilch 2 1,00 € 2,00 €\nButter 1 1,99 € 1,99 €\n"
        "Gesamt inkl. MwSt. 3,99 €\n"
    )
    assert len(parse_generic(rows).lines) == 2
    with pytest.raises(NotAReceipt):
        parse_generic(f"Angebot vom 20.12.2026\n{rows}")
    for title in (
        "Datum: 20.12.2026\nAngebot",
        "Angebot Nr. A-1234",
        "Angebot Nr.A-1234",
        "*** LIEFERSCHEIN 123***",
        "Quotation #Q-101",
        "Lieferschein Nr. LS-103",
    ):
        with pytest.raises(NotAReceipt):
            parse_generic(f"{title}\n{rows}")
    # A till prints "Angebot" above the item it is for, also one whose price is on the next line.
    # No other document type is a till's.
    for item in ("Milch 1,19 A", "Milch\n1,19 A"):
        till = f"ZQX MARKT\n20.12.2026\nAngebot\n{item}\nButter 1,99 A\nSUMME EUR 3,18\n"
        assert len(parse_generic(till).lines) == 2
        for document in ("Lieferschein", "Kostenvoranschlag"):
            with pytest.raises(NotAReceipt):
                parse_generic(till.replace("Angebot", document))


def test_a_discount_named_at_the_top_of_a_till_is_no_offer_document() -> None:
    till = "20.12.2026 12:45\nAngebot -20%\nMilch 1,19 A\nButter 1,99 A\nSUMME EUR 3,18\n"
    assert len(parse_generic(till).lines) == 2


def test_a_title_with_many_references_is_read_at_once() -> None:
    title = "Gutschrift " + " ".join(f"#{n}" for n in range(24000123, 24000323)) + " (Kopie)"
    start = perf_counter()
    assert len(parse_generic(f"{title}\nMilch 1,19 A\nButter 1,99 A\nSUMME EUR 3,18\n").lines) == 2
    assert perf_counter() - start < 5


def test_a_percent_in_a_name_or_a_packaging_word_in_a_name_stays_in_the_name() -> None:
    # No count column, and a rate column of its own: "70%100" is the name's, not a rate and count.
    rate = (
        "Bezeichnung MwSt. Gesamt\nSchokolade 70%100 7% 2,49 €\nButter 7% 1,99 €\nGesamt 4,48 €\n"
    )
    assert [(line.name, line.units) for line in parse_generic(rate).lines] == [
        ("Schokolade 70%100", 1),
        ("Butter", 1),
    ]
    # A count column without a rate column: the leading count counts, "70%100" stays the name's.
    counted = (
        "Menge Bezeichnung Gesamt\n2 Schokolade 70%100 4,98 €\n1 Butter 1,99 €\nGesamt 6,97 €\n"
    )
    assert [(line.name, line.units) for line in parse_generic(counted).lines] == [
        ("Schokolade 70%100", 2),
        ("Butter", 1),
    ]
    # A count and a rate column, but the row leads with its count or prints a tax code for its
    # rate: "70%100" is the name's.
    for row in (
        "2 Schokolade 70%100 A 4,98 €\n1 Butter B 1,99 €",
        "2 Schokolade 70%100 4,98 €\n1 Butter 1,99 €",
    ):
        coded = f"Menge Bezeichnung MwSt. Gesamt\n{row}\nGesamt 6,97 €\n"
        assert [(line.name, line.units) for line in parse_generic(coded).lines] == [
            ("Schokolade 70%100", 2),
            ("Butter", 1),
        ]
        swapped = coded.replace("Menge Bezeichnung", "Bezeichnung Menge")
        assert [line.units for line in parse_generic(swapped).lines] == [2, 1]
    packaging = (
        "Bezeichnung Menge Stückpreis Gesamt\n"
        "Verpackung beschädigt - Haferflocken 1 2,49 € 2,49 €\n"
        "Butter 1 1,99 € 1,99 €\n"
        "zzgl. Kühlverpackung 1,00 €\n"
        "Gesamt 5,48 €\n"
    )
    assert [line.name for line in parse_generic(packaging).lines] == [
        "Verpackung beschädigt - Haferflocken",
        "Butter",
    ]


def test_amazon_style_invoice_table_with_free_shipping_and_trailing_vat() -> None:
    grocery = (
        "Beschreibung  Menge  Stückpreis  USt. %  Stückpreis  Zwischensumme\n"
        "(ohne USt.)  (inkl. USt.)  (inkl. USt.)\n"
        "\n"
        "Bio Kaffeebohnen 1kg  1  10,00 €  7%  10,70 €  10,70 €\n"
        "Ganze Bohne aus Fairtrade\n"
        "ASIN: B0SYNTH01\n"
        "\n"
        "Hafermilch Barista 1l  2  2,00 €  7%  2,14 €  4,28 €\n"
        "\n"
        "Versandkosten  0,00 €  0,00 €  0,00 €\n"
        "\n"
        "Gesamtpreis  14,98 €\n"
        "\n"
        "USt. %  Zwischensumme  USt.\n"
        "(ohne USt.)\n"
        "7%  14,00 €  0,98 €\n"
        "USt. Gesamt  14,00 €  0,98 €\n"
    )
    doc = parse_document(grocery)
    assert doc.tier == "exact"
    assert [(line.name, line.units, line.unit_price_cents) for line in doc.receipt.lines] == [
        ("Bio Kaffeebohnen 1kg", 1, 1070),
        ("Hafermilch Barista 1l", 2, 214),
    ]

    compact = "\n".join(line for line in grocery.splitlines() if line)
    assert [
        (line.name, line.units, line.unit_price_cents) for line in parse_generic(compact).lines
    ] == [
        ("Bio Kaffeebohnen 1kg", 1, 1070),
        ("Hafermilch Barista 1l", 2, 214),
    ]

    with pytest.raises(NotAReceipt):
        parse_generic(grocery.replace("Gesamtpreis  14,98 €", "Gesamtpreis  14,99 €"))

    single_with_promo = (
        "Beschreibung  Menge  Stückpreis  USt. %  Stückpreis  Zwischensumme\n"
        "(ohne USt.)  (inkl. USt.)  (inkl. USt.)\n"
        "Olivenoel nativ 500ml  1  10,00 €  7%  10,70 €  10,70 €\n"
        "Versandkosten  3,35 €  3,99 €  3,99 €\n"
        "Werbeaktionen  -3,35 €  -3,99 €  -3,99 €\n"
        "Gesamtpreis  10,70 €\n"
        "USt. %  Zwischensumme  USt.\n"
        "7%  10,00 €  0,70 €\n"
    )
    assert [
        (line.name, line.units, line.unit_price_cents)
        for line in parse_generic(single_with_promo).lines
    ] == [("Olivenoel nativ 500ml", 1, 1070)]

    non_grocery = (
        "Beschreibung  Menge  Stückpreis  USt. %  Stückpreis  Zwischensumme\n"
        "(ohne USt.)  (inkl. USt.)  (inkl. USt.)\n"
        "Schutzhuelle fuer Smartphone X - Schwarz  1  13,44 €  19%  15,99 €  15,99 €\n"
        "Stossfest und kompatibel mit Magnetladung\n"
        "ASIN: B0SYNTH99\n"
        "Versandkosten  0,00 €  0,00 €  0,00 €\n"
        "Gesamtpreis  15,99 €\n"
        "USt. %  Zwischensumme  USt.\n"
        "19%  13,44 €  2,55 €\n"
    )
    non_grocery_doc = parse_document(non_grocery)
    assert non_grocery_doc.tier == "exact"
    assert [
        (line.name, line.units, line.unit_price_cents) for line in non_grocery_doc.receipt.lines
    ] == [("Schutzhuelle fuer Smartphone X - Schwarz", 1, 1599)]
    with pytest.raises(NotGrocery):
        parse_receipt(non_grocery, UPLOAD_PARSERS)


def test_multiple_independent_invoice_tables_are_filtered_per_section() -> None:
    def section(name: str, net: str, rate: str, gross: str, vat: str, asin: str) -> str:
        return (
            "Rechnungsdetails\n"
            "Beschreibung  Menge  Stückpreis  USt. %  Stückpreis  Zwischensumme\n"
            "(ohne USt.)  (inkl. USt.)  (inkl. USt.)\n"
            f"{name}  1  {net} €  {rate}  {gross} €  {gross} €\n"
            f"ASIN: {asin}\n"
            "Versandkosten  0,00 €  0,00 €  0,00 €\n"
            f"Gesamtpreis  {gross} €\n"
            "USt. %  Zwischensumme  USt.\n"
            f"{rate}  {net} €  {vat} €\n"
        )

    mouse = section("Gaming-Maus optisch Schwarz", "26,05", "19%", "31,00", "4,95", "B0SYNTH10")
    case = section("Schutzhuelle fuer Smartphone X", "13,44", "19%", "15,99", "2,55", "B0SYNTH11")
    coffee = section("Gemahlener Kaffee 300g", "14,01", "7%", "14,99", "0,98", "B0SYNTH12")
    tea = section("Bio Gruentee 100g", "4,67", "7%", "5,00", "0,33", "B0SYNTH13")

    mixed = f"{mouse}\n{coffee}"
    doc = parse_document(mixed)
    assert doc.tier == "exact"
    assert [(line.name, line.units, line.unit_price_cents) for line in doc.receipt.lines] == [
        ("Gaming-Maus optisch Schwarz", 1, 3100),
        ("Gemahlener Kaffee 300g", 1, 1499),
    ]
    kept = parse_receipt(mixed, UPLOAD_PARSERS, channel="pdf")
    assert kept.store == "other"
    assert [(line.name, line.units, line.unit_price_cents) for line in kept.lines] == [
        ("Gemahlener Kaffee 300g", 1, 1499),
    ]

    both_grocery = parse_receipt(f"{coffee}\n{tea}", UPLOAD_PARSERS, channel="pdf")
    assert both_grocery.store == "other"
    assert [(line.name, line.units, line.unit_price_cents) for line in both_grocery.lines] == [
        ("Gemahlener Kaffee 300g", 1, 1499),
        ("Bio Gruentee 100g", 1, 500),
    ]

    with pytest.raises(NotGrocery):
        parse_receipt(f"{mouse}\n{case}", UPLOAD_PARSERS, channel="pdf")

    multipage_single = (
        "Beschreibung  Menge  Stückpreis  USt. %  Stückpreis  Zwischensumme\n"
        "Gemahlener Kaffee 300g  1  14,01 €  7%  14,99 €  14,99 €\n"
        "Summe  14,99 €\n"
        "Seite 1 von 2\n"
        "Beschreibung  Menge  Stückpreis  USt. %  Stückpreis  Zwischensumme\n"
        "Bio Gruentee 100g  1  4,67 €  7%  5,00 €  5,00 €\n"
        "Gesamtsumme  19,99 €\n"
    )
    assert [
        (line.name, line.units, line.unit_price_cents)
        for line in parse_generic(multipage_single).lines
    ] == [
        ("Gemahlener Kaffee 300g", 1, 1499),
        ("Bio Gruentee 100g", 1, 500),
    ]


def test_wholesale_table_with_extra_vat_line_beats_general_table_reader() -> None:
    text = (
        "Pos. GTIN Bezeichnung Menge Inhalt VP Einzelpreis* Warenwert* MwSt\n"
        "1 4000503100500 WIENER WUERST.250G 2 1 GL 4,190 8,38 7,0 %\n"
        "2 5014442014452 CHEDDAR KRAEUT.150G 1 1 PG 3,690 3,69 7,0 %\n"
        "3 879170 DPG  0,25 EUR FLASCHE / DOSE 1 1 FL 0,250 0,25 19,0 %\n"
        "MwSt-Satz Ware Leergut Wa-Wert MwSt Gesamt\n"
        "19,0 % 0,00 0,25 0,25 0,05 0,30\n"
        "7,0 % 12,07 0,00 12,07 0,84 12,91\n"
        "MwSt 0,89\n"
        "SUMME EUR 13,21\n"
    )
    parsed = parse_generic(text)
    assert [(line.name, line.units, line.unit_price_cents) for line in parsed.lines] == [
        ("WIENER WUERST.250G", 2, 448),
        ("CHEDDAR KRAEUT.150G", 1, 395),
    ]


def test_unreconciled_middle_section_does_not_drop_later_valid_sections() -> None:
    from speis.receipts.generic import parse_sections

    def invoice(name: str, net: str, rate: str, gross: str, total: str) -> str:
        return (
            "Beschreibung  Menge  Stückpreis  USt. %  Stückpreis  Zwischensumme\n"
            f"{name}  1  {net} €  {rate}  {gross} €  {gross} €\n"
            f"Gesamtpreis  {total} €\n"
        )

    text = "\n".join(
        [
            invoice("Gemahlener Kaffee 300g", "14,01", "7%", "14,99", "14,99"),
            invoice("Defektes Paket", "10,00", "19%", "11,90", "99,99"),
            invoice("Bio Gruentee 100g", "4,67", "7%", "5,00", "5,00"),
        ]
    )
    sections = parse_sections(text)
    assert len(sections) == 2
    assert all(sec.document.tier == "repaired" for sec in sections)
    assert [sec.document.receipt.lines[0].name for sec in sections] == [
        "Gemahlener Kaffee 300g",
        "Bio Gruentee 100g",
    ]


def test_inline_offer_line_is_not_treated_as_a_quote_title() -> None:
    text = (
        "Frischemarkt\nEUR\nVollmilch 1L  1,09 B\nAngebot\nButter 250g  2,39 B\nSUMME EUR  3,48\n"
    )
    assert [line.name for line in parse_generic(text).lines] == ["VOLLMILCH 1L", "BUTTER 250G"]


def test_gate_ignores_parser_mapping_identity() -> None:
    non_grocery = "Elektro\nEUR\nRouter AX3000  109,00 A\nAdapter USB  19,00 A\nzu zahlen  128,00\n"
    with pytest.raises(NotGrocery):
        parse_receipt(non_grocery, dict(UPLOAD_PARSERS))


def _bought(text: str) -> list[tuple[str, int, int | None]]:
    return [(line.name, line.units, line.amount_cents) for line in parse_generic(text).lines]


def test_a_count_before_every_name_is_the_count() -> None:
    text = (
        "1 x Wasser  7.60 EUR 1\n5 x Brunch  220.00 EUR 2\n5 x inklusive Getränke\n20.00 EUR 1\n"
        "3 x 100g Oliven  5.00 EUR 1\nENDBETRAG  252.60 EUR\n"
    )

    assert _bought(text) == [
        ("WASSER", 1, 760),
        ("BRUNCH", 5, 22000),
        ("INKLUSIVE GETRÄNKE", 5, 2000),
        ("100G OLIVEN", 3, 500),
    ]


def test_a_count_before_a_name_whose_price_ocr_lost_is_the_count() -> None:
    text = (
        "EUR\n1 x Milch  1,99 A\n2 x Butter  3,98 A\n3 x Brot  ###\nSUMME EUR  11,94\nBar  11,94\n"
    )

    lines = parse_document(text).receipt.lines

    assert [(line.name, line.units) for line in lines][:2] == [("MILCH", 1), ("BUTTER", 2)]
    assert lines[2].units == 3 and lines[2].name.startswith("BROT")


def test_a_count_before_one_name_of_several_is_a_pack() -> None:
    text = "EUR\nMilch  1,19 A\n10 x Eier Bodenhaltung  1,90 A\nSUMME EUR  3,09\n"

    assert _bought(text) == [("MILCH", 1, 119), ("10 X EIER BODENHALTUNG", 1, 190)]


@pytest.mark.parametrize(
    ("items", "total"),
    [
        ("1 x Milch  1,99 A\n2 x Butter  3,98 A\n1 x Butter  -1,99 A", "3,98"),
        ("Milch  1,99 A\nButter 2 x 1,99  3,98 A\nButter  -1,99 A", "3,98"),
    ],
    ids=["a count before the name", "a count after the name"],
)
def test_voiding_one_of_several_keeps_the_others(items: str, total: str) -> None:
    text = f"EUR\n{items}\nSUMME EUR  {total}\n"

    assert _bought(text) == [("MILCH", 1, 199), ("BUTTER", 1, 199)]


def test_a_misread_litre_ends_a_name_and_a_weight_does_not() -> None:
    text = (
        "EUR\nWasser Medium 0,751  1,00 A\nBananen 0,751  kg x 2,00/kg  1,50 A\nSUMME EUR  2,50\n"
    )

    assert next(name for name, *_ in _bought(text)) == "WASSER MEDIUM 0,75L"
    assert not [name for name, *_ in _bought(text) if "BANANEN 0,75L" in name]


def test_till_repair_rungs_and_2d_column_splitter() -> None:
    from speis.receipts.photo import Word
    from speis.receipts.till import read_till
    from speis.receipts.till_photo import split_2d_columns

    # Shifted price column (crease lifted prices up by one row).
    shifted = "EUR\n2,49 A\nButter  1,19 A\nBrot\nSUMME EUR  3,68\n"
    got_shift = read_till(shifted)
    assert got_shift is not None and got_shift[1] == "repaired"
    assert [(line.name, line.units, line.unit_price_cents) for line in got_shift[0].lines] == [
        ("BUTTER", 1, 249),
        ("BROT", 1, 119),
    ]

    # Trailing OCR digit (`1,198` -> `1,19`).
    ocr3 = "EUR\nMilch  1,198 A\nButter  2,29 A\nSUMME EUR  3,48\n"
    got_ocr3 = read_till(ocr3, allow_ocr3=True)
    assert got_ocr3 is not None and got_ocr3[1] == "repaired"
    assert [(line.name, line.unit_price_cents) for line in got_ocr3[0].lines] == [
        ("MILCH", 119),
        ("BUTTER", 229),
    ]

    # One truncated price recovered from payment-confirmed total using trailing cent digits.
    partial = "EUR\nMilch  1,19 A\nBrot  99\nSUMME EUR  3,18\nBar  3,18\n"
    got_partial = read_till(partial)
    assert got_partial is not None and got_partial[1] == "repaired"
    assert [(line.name, line.unit_price_cents) for line in got_partial[0].lines] == [
        ("MILCH", 119),
        ("BROT", 199),
    ]

    # 2D column splitter returns left column only for garbled right-column rows.
    rows = [
        [
            Word("Milch", x=20, y=10, height=10, width=30),
            Word("1,19", x=80, y=10, height=10, width=20),
        ],
        [
            Word("Butter", x=20, y=25, height=10, width=30),
            Word("2,29", x=80, y=25, height=10, width=20),
        ],
        [
            Word("Brot", x=20, y=40, height=10, width=30),
            Word("###", x=80, y=40, height=10, width=20),
        ],
    ]
    assert split_2d_columns(rows) == [None, None, "Brot"]


def test_prices_and_deposits_under_a_crease_reconcile() -> None:
    text = (
        "Kekse  3,38/€\n2 x 1,69 €\nChips  209 €\nPralinen  1 99 €\nNachos  1,997€\n"
        "Cola  1.39 €\nPrand  A× 0,25 €\nPfand  1x/0.25€\nGesamt  11,34 €"  # noqa: RUF001
    )
    assert [
        (line.name, line.units, line.unit_price_cents) for line in parse_generic(text).lines
    ] == [
        ("KEKSE", 2, 169),
        ("CHIPS", 1, 209),
        ("PRALINEN", 1, 199),
        ("NACHOS", 1, 199),
        ("COLA", 1, 139),
    ]
    with pytest.raises(NotAReceipt):
        parse_generic(text.replace("11,34", "11,35"))


def test_net_and_tax_make_up_for_a_total_that_ocr_lost() -> None:
    text = (
        "Kekse  3,38 €\nPfund Mehl  1,25 €\nGesamt\nenthaltene MwSt.  0,30 €\nNettobetrag  4,33 €"
    )
    assert [line.name for line in parse_generic(text).lines] == ["KEKSE", "PFUND MEHL"]
    for wrong in (
        text.replace("4,33", "4,32"),
        text.replace("Gesamt\n", ""),
        text.replace("Nettobetrag", "Betrag"),
    ):
        with pytest.raises(NotAReceipt):
            parse_generic(wrong)


@pytest.mark.parametrize(
    "text",
    [
        # The first of two VAT rates makes no total, or the shampoo is lost.
        "Shampoo  2,99 €\nKekse  3,38 €\nMehl  1,25 €\nGesamt\nMwSt. 7 %  0,30 €\n"
        "Netto 7 %  4,33 €\nMwSt. 19 %  0,48 €\nNetto 19 %  2,51 €\nKartenzahlung  7,62 €",
        # A column of unit prices is no crease.
        "Milch  1,29 €  2,58 €\nBrot  1,99 €  1,99 €\nSumme  4,57 €",
        # A tax line above the total is no item.
        "Milch  1,19 €\nBrot  1,99 €\ndavon 7 %  021 €\nSumme  3,39 €",
    ],
)
def test_a_crease_repair_does_not_reconcile_other_columns(text: str) -> None:
    with pytest.raises(NotAReceipt):
        parse_generic(text)


@pytest.mark.parametrize("gap", [" ", "  "])
def test_a_branch_number_beside_the_currency_heading_is_no_price(gap: str) -> None:
    text = f"Filiale  1234{gap}EUR\nMilch  1,19\nSumme  1,19\nBar  1,19"
    assert [line.name for line in parse_generic(text).lines] == ["MILCH"]


def test_a_voided_item_whose_name_ocr_read_apart_is_taken_back() -> None:
    text = (
        "Shampoo Repair  1,85\nAve Deospray Dark  1,85\nKekse  1,75\n"
        "ZEILENSTORNO\nAxe Deospray Dark  -1,85\nSumme EUR  3,60"
    )
    assert [line.name for line in parse_generic(text).lines] == ["SHAMPOO REPAIR", "KEKSE"]


def test_a_coupon_of_an_items_price_takes_nothing_back() -> None:
    text = "Haferflocken  0,95\nKekse  1,25\nPayback Coupon  -0,95\nSumme EUR  1,25"
    assert [line.name for line in parse_generic(text).lines] == ["HAFERFLOCKEN", "KEKSE"]


@pytest.mark.parametrize(
    "counted",
    ["2x 1,95 Kekse  390 €", "Kekse 2 x 1,95  3 90 €", "Kekse  3,90 €\n2 Stk x  1,95/€"],
)
def test_a_creased_price_keeps_the_count_on_its_row(counted: str) -> None:
    lines = parse_generic(f"Mehl  1,25 €\n{counted}\nSumme  5,15 €").lines
    assert [(line.name, line.units) for line in lines] == [("MEHL", 1), ("KEKSE", 2)]


@pytest.mark.parametrize(
    ("row", "bought"),
    [
        ("Prana  Ax0,25 €", False),
        ("Pfano  0,15 €", False),
        ("Prand  0,50 €", False),
        ("Prana  2,49 €", True),
        ("Panda Keks  0,25 €", True),
    ],
)
def test_a_misread_deposit_is_known_by_its_amount(row: str, bought: bool) -> None:
    cents = int(row.split()[-2][-4:].replace(",", ""))
    text = f"Mehl  1,25 €\nCola  1,00 €\n{row}\nSumme  {(225 + cents) / 100:.2f} €"
    assert len(parse_generic(text).lines) == 2 + bought
