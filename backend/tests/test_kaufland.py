from speis.receipts.kaufland import parse_kaufland
from speis.receipts.lines import ReceiptLine


def test_a_weighed_item_keeps_its_name_without_its_weight() -> None:
    """The weight changes every shop, so it is one unit and no part of the name."""
    text = """
                                Preis EUR
     Zucchini kg       0,370 kg        0,37 B
     Kartoffeln DEA kg
       0,952 kg                        1,23 B
     Summe                             1,60
    """

    assert parse_kaufland(text).lines == [
        ReceiptLine("ZUCCHINI KG", "ZUCCHINI KG", 1, 37),
        ReceiptLine("KARTOFFELN DEA KG", "KARTOFFELN DEA KG", 1, 123),
    ]
