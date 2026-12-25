from speis.receipts.kaufland import parse_kaufland
from speis.receipts.lines import ReceiptLine, UnreadPrices
from speis.receipts.stores import PHOTO_PARSERS, parse_receipt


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


def test_a_paper_kaufland_receipt_keeps_an_unpriced_name_and_the_weighed_item() -> None:
    receipt = parse_receipt(
        "Kaufland\nPreis EUR\nButter\nKartoffeln DEA kg\n0,952 kg  1,23 B\nSumme  3,52",
        PHOTO_PARSERS,
    )
    assert receipt.store == "kaufland"
    assert receipt.lines == [
        ReceiptLine("BUTTER", "BUTTER", 1),
        ReceiptLine("KARTOFFELN DEA KG", "KARTOFFELN DEA KG", 1, 123),
    ]
    assert receipt.price_note == UnreadPrices(1)
    assert receipt.total_cents == 352
    assert receipt.missing is None
