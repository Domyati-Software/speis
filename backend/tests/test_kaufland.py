import pytest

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


@pytest.mark.parametrize("name", ["Fritz-Kola 0,33", "Coca-Cola Zero 1,25L"])
def test_a_size_on_a_wrapped_pdf_name_is_not_the_amount(name: str) -> None:
    receipt = parse_kaufland(
        f"Preis EUR\n{name}\n 2 * 1,29  2,58 A\nK Card Rabatt  -0,20\nSumme  2,38"
    )
    assert receipt.lines == [ReceiptLine(name.upper(), name.upper(), 2, 129)]
    assert receipt.total_cents == 238 and receipt.missing is receipt.price_note is None


@pytest.mark.parametrize("name", ["Fritz-Kola 0,33", "Coca-Cola Zero 1,25L"])
def test_a_size_on_a_wrapped_name_is_not_the_amount_on_a_photo(name: str) -> None:
    receipt = parse_receipt(
        f"Kaufland\nPreis EUR\nMilch  1,19\n{name}\n2 * 1,29  2,58 B\nSumme  3,77", PHOTO_PARSERS
    )
    assert receipt.lines == [
        ReceiptLine("MILCH", "MILCH", 1, 119),
        ReceiptLine(name.upper(), name.upper(), 2, 129),
    ]
    assert receipt.missing is receipt.price_note is None


@pytest.mark.parametrize("first", ["", "Milch  1,19 B\n"])
def test_a_lost_kaufland_header_does_not_add_the_address_or_a_notice(first: str) -> None:
    receipt = parse_receipt(
        f"Kaufland - Musterweg 1\n12345 Teststadt\nMo - Sa 7.00 - 22.00\nDE123456789\n{first}"
        "Brot\n2 * 1,29  2,58 A\nBitte Bon aufbewahren\n"
        f"Summe  {'3,77' if first else '2,58'}",
        PHOTO_PARSERS,
    )
    assert receipt.store == "kaufland"
    assert receipt.lines == ([ReceiptLine("MILCH", "MILCH", 1, 119)] if first else []) + [
        ReceiptLine("BROT", "BROT", 2, 129)
    ]
    assert receipt.missing is receipt.price_note is None


@pytest.mark.parametrize("separator", ["  ", "\n"])
def test_a_count_stays_when_ocr_loses_its_line_amount(separator: str) -> None:
    receipt = parse_receipt(
        f"Kaufland\nPreis EUR\nMilch{separator}2 * 1,29\nSumme 2,58", PHOTO_PARSERS
    )
    assert receipt.lines == [ReceiptLine("MILCH", "MILCH", 2)]
    assert receipt.price_note == UnreadPrices(1)
