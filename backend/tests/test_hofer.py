import pytest

from speis.receipts.aldi import parse_hofer
from speis.receipts.lines import ItemsMissing, NotAReceipt, ReceiptLine
from speis.receipts.stores import PHOTO_PARSERS, parse_receipt

# HOFER's layout: the deposit voucher above the items, the deposit under each drink, the card
# slip above the total, and Austria's tax letters, E for 4.9 %.
RECEIPT = """
HOFER KG
Andreas Hofer-Straße 55
6020 Innsbruck
EUR
Pfandrückg Bon EW  -3,00 C
200021 BIO-Kefir 500ml  1,29 A
200021 BIO-Kefir 500ml  1,29 A
112910 BIO-ESL Leichtm.  1,61 E
771899 RedBullWinter250ml  1,59 B
80000472 Einweg Pfand  0,25 C
100781 Laugenstangerl  0,46 E
***Cardholder Receipt***
Purchase  Debit Mastercard
Total-EFT EUR:  3,49
HOFER PREIS  3,49
6 Artikel
"""
ROWS = [
    ReceiptLine("ALDI 200021", "BIO-KEFIR 500ML", 2),
    ReceiptLine("ALDI 112910", "BIO-ESL LEICHTM.", 1),
    ReceiptLine("ALDI 771899", "REDBULLWINTER250ML", 1),
    ReceiptLine("ALDI 100781", "LAUGENSTANGERL", 1),
]


def test_a_hofer_receipt_reads_its_items_by_article_number_without_deposits() -> None:
    receipt = parse_receipt(RECEIPT, PHOTO_PARSERS)

    assert receipt.store == "hofer"
    assert receipt.lines == ROWS
    assert receipt.missing is None


def test_a_hofer_receipt_counts_the_items_no_line_was_read_for() -> None:
    receipt = parse_receipt(RECEIPT.replace("6 Artikel", "8 Artikel"), PHOTO_PARSERS)

    assert receipt.missing == ItemsMissing(2)


def test_a_hofer_receipt_with_only_its_total_reads_as_hofer() -> None:
    text = "200021 BIO-Kefir 500ml  1,29 A\n100781 Laugenstangerl  0,46 E\nHOFER PREIS  1,75"

    receipt = parse_receipt(text, PHOTO_PARSERS)

    assert receipt.store == "hofer"
    assert [line.text for line in receipt.lines] == ["ALDI 200021", "ALDI 100781"]


def test_a_hofer_receipt_of_reduced_rate_items_alone_reads_with_its_header() -> None:
    text = "HOFER KG\n112910 BIO-ESL Leichtm.  1,61 E\n110875 BIO-Naturjog. 400g  0,90 E"

    assert [line.name for line in parse_hofer(text).lines] == [
        "BIO-ESL LEICHTM.",
        "BIO-NATURJOG. 400G",
    ]


def test_without_its_name_a_hofer_receipt_reads_as_aldi_whose_till_prints_it() -> None:
    headerless = RECEIPT.split("EUR\n", 1)[1].replace("HOFER PREIS", "")

    receipt = parse_receipt(headerless, PHOTO_PARSERS)

    assert receipt.store == "aldi"
    assert receipt.lines == ROWS
    assert receipt.missing is None


@pytest.mark.parametrize(
    "text",
    [
        "ALDI SÜD\n665935 Schmand LF 24%  0,99 A\nSumme  0,99",
        "Andreas Hofer-Straße 44\nSPAR\nMAYONNAISE  0,20 A\nSUMME:  0,20",
        "HOFER KG\nRechnungsnummer 1\n200021 BIO-Kefir 500ml  1,29 A",
    ],
    ids=["aldi", "street-name", "invoice"],
)
def test_text_that_is_not_a_hofer_receipt(text: str) -> None:
    with pytest.raises(NotAReceipt):
        parse_hofer(text)
