"""A receipt from a store without rules of its own reads with the rules for any store, and text
that is no receipt does not. `scripts/generic_receipts.py` prints the same comparison for every
receipt Speis has."""

import json
from pathlib import Path
from typing import Any

import msgspec
import pytest

from speis.receipts.generic import parse_generic
from speis.receipts.lines import AmountMissing, NotAReceipt
from speis.receipts.stores import PARSERS, UPLOAD_PARSERS, parse_receipt
from tests.conftest import MakeUser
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


@pytest.mark.parametrize("text", NOT_RECEIPTS, ids=lambda text: text.stem)
def test_text_with_amounts_that_is_no_receipt_is_not_read(text: Path) -> None:
    with pytest.raises(NotAReceipt):
        parse_generic(text.read_text())


@pytest.mark.parametrize("receipt", SAME_AS_THEIR_STORE)
def test_the_rules_for_any_store_read_a_known_store_as_its_own_rules_do(receipt: str) -> None:
    text = (RECEIPTS / "corpus" / receipt / "receipt.txt").read_text()

    # Only the store-specific parsers supply receipt prices. Compare the shared fields.
    generic = parse_receipt(text, {"other": parse_generic}).lines
    store = parse_receipt(text, PARSERS).lines
    assert generic == [msgspec.structs.replace(line, unit_price_cents=None) for line in store]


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


@pytest.fixture
async def anna(make_user: MakeUser) -> Home:
    return await Home.of(await make_user("Anna"))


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
        "Invoice\nMilch 1,15 A.\nBrot 2,00 A.\nTotal EUR 3,15 *",
        "EUR\nMilch 1,15 2,30 A.\nBrot 2,00 4,00 A.\nTotal 6,30 *",
        "EUR\nMilch 1,15A 2,30\nBrot 2,00B 4,00\nTotal 6,30",
        "EUR\nMilch 1.15 2.30\nBrot 2.00 4.00\nTotal 6.30",
        "EUR\nMilch 1,15 A 7\nBrot 2,00 B 8\nTotal 3,15 *",
        "EUR\nMilch 1,15 12\nBrot 2,00 13\nTotal 3,15 *",
        "EUR\nMilch 1,15 A.\nBrot 2,00 B.\nTotal 3,15 1",
    ],
)
def test_trailing_noise_cannot_hide_an_invoice_or_an_extra_column(text: str) -> None:
    with pytest.raises(NotAReceipt):
        parse_generic(text)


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
