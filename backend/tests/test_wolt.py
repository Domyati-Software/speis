import pytest

from speis.receipts.lines import AmountMissing, NotAReceipt, ReceiptLine
from speis.receipts.wolt import parse_wolt

# A real restaurant order, without the customer.
KABUL = """Order confirmation #30591848
Order details
Venue Kabul Restaurant
Order type Delivery
Item VAT % Quantity Gross unit price Price
201. Kabuli Palau 7% 1  9.90  9.90
Extra Lubia 7% 1  3.50  3.50
Delivery 7% 1  0.00  0.00
Service fee 7% 1  1.34  1.34
Total in EUR (incl. VAT)  14.74
"""

# A real restaurant order in German, shortened, without the customer.
COBAMI = """Bestellungsannahme / Rechnung #300812786
Bestelldetails
Geschäft Cobami
Bestellart Lieferung
Gericht MwSt. % Menge Bruttostückpreis Preis
11. Pho Thit Suppe  18,95
11. Pho Thit Suppe 7% 1  18,50  18,50
Deine Zutat: b. Roastbeef 7% 1  0,45  0,45
Lieferung 7% 1  0,00  0,00
Servicegebühr  1,61
Servicegebühr 7% 1  2,68  2,68
Wolt+ Servicegebühr-Rabatt 7% 1  -1,07  -1,07
Gesamt in EUR (inkl. MwSt.)  20,56
"""


def english(items: str, total: str) -> str:
    return f"""Acceptance of order / Invoice #1
Venue Wolt Market Darmstadt
Item VAT % Quantity Gross unit price Price
{items}
Service fee  0.38
Service fee 19% 1  0.38  0.38
Total in EUR (incl. VAT)  {total}
"""


@pytest.mark.parametrize("text", [KABUL, COBAMI], ids=["english", "german"])
def test_a_restaurant_order_is_not_a_receipt(text: str) -> None:
    """Wolt delivers restaurants too, and their dishes are no pantry stock."""
    with pytest.raises(NotAReceipt):
        parse_wolt(text)


def test_a_german_wolt_market_receipt_reads_like_an_english_one() -> None:
    """Wolt prints the receipt in the language of the app."""
    text = COBAMI.replace("Geschäft Cobami", "Geschäft Wolt Market Darmstadt")

    parsed = parse_wolt(text)

    assert parsed.lines == [
        ReceiptLine("11. PHO THIT SUPPE", "11. Pho Thit Suppe", 1, 1850),
        ReceiptLine("DEINE ZUTAT: B. ROASTBEEF", "Deine Zutat: b. Roastbeef", 1, 45),
    ]
    assert parsed.missing is None


def test_a_name_wrapped_onto_the_next_line_is_one_item_and_fees_are_not_bought() -> None:
    text = english("Rewe Beste Wahl High Protein Pudding\nVanille 200g 7% 2  0.99  1.98", "2.36")

    assert parse_wolt(text).lines == [
        ReceiptLine(
            "REWE BESTE WAHL HIGH PROTEIN PUDDING VANILLE 200G",
            "Rewe Beste Wahl High Protein Pudding Vanille 200g",
            2,
            99,
        )
    ]


def test_a_product_with_options_does_not_end_the_products() -> None:
    """Its sum line looks like a fee's, `Service fee  2.08`."""
    text = english("Bagels  3.50\nBagels 7% 1  3.50  3.50\nMilch 7% 1  1.09  1.09", "4.97")

    assert [line.name for line in parse_wolt(text).lines] == ["Bagels", "Milch"]


def test_a_weighed_item_is_one_unit_and_a_deposit_is_not_bought() -> None:
    text = english("Bananen lose 7% 0.85  1.99  1.69\nPfand 0,25 19% 1  0.25  0.25", "2.32")

    assert parse_wolt(text).lines == [ReceiptLine("BANANEN LOSE", "Bananen lose", 1, 169)]


def test_a_total_above_the_amounts_read_says_how_much_is_missing() -> None:
    parsed = parse_wolt(english("Milch 7% 1  1.09  1.09", "2.47"))

    assert parsed.missing == AmountMissing(100)
