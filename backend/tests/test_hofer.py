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
    ReceiptLine("ALDI 200021", "BIO-KEFIR 500ML", 2, 129),
    ReceiptLine("ALDI 112910", "BIO-ESL LEICHTM.", 1, 161),
    ReceiptLine("ALDI 771899", "REDBULLWINTER250ML", 1, 159),
    ReceiptLine("ALDI 100781", "LAUGENSTANGERL", 1, 46),
]


def test_a_hofer_receipt_reads_its_items_by_article_number_without_deposits() -> None:
    receipt = parse_receipt(RECEIPT, PHOTO_PARSERS)

    assert receipt.store == "hofer"
    assert receipt.lines == ROWS
    assert receipt.missing is None
    assert receipt.total_cents == 349
    assert receipt.price_note is None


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
        "SPAR\nHOFER STRASSE 21\n123456\nBUTTER  2,29 A\nMILCH  1,29 A\nSUMME:  3,58",
        "123456 Brezel  0,49 A\n234567 Semmel  0,29 A\nHOFER KG\nHauptplatz 1",
    ],
    ids=["aldi", "street-name", "invoice", "street-above-items", "name-under-items"],
)
def test_text_that_is_not_a_hofer_receipt(text: str) -> None:
    with pytest.raises(NotAReceipt):
        parse_hofer(text)


def test_a_street_named_after_hofer_leaves_the_receipt_to_its_store() -> None:
    text = "SPAR\nHOFER STRASSE 21\n123456\nBUTTER  2,29 A\nMILCH  1,29 A\nSUMME:  3,58"

    receipt = parse_receipt(text, PHOTO_PARSERS)

    assert receipt.store == "spar"
    assert [line.name for line in receipt.lines] == ["BUTTER", "MILCH"]


def test_nothing_on_the_card_slip_is_an_item() -> None:
    text = RECEIPT.replace("***Cardholder Receipt***\n", "***Cardholder Receipt***\n123123\n")

    receipt = parse_receipt(text, PHOTO_PARSERS)

    assert receipt.lines == ROWS
    assert receipt.missing is None


@pytest.mark.parametrize(
    "deposit",
    [
        "80000999  Einweg  Pfand  0,25 C",
        "80000999 Einweg Pfand 0,25 C",
        "80000999 Einweg Pfand  0,25",
    ],
    ids=["wide-gaps", "single-gaps", "no-tax-letter"],
)
def test_the_deposit_under_a_drink_is_read_but_bought_by_no_one(deposit: str) -> None:
    text = RECEIPT.replace("80000472 Einweg Pfand  0,25 C", deposit)

    receipt = parse_receipt(text, PHOTO_PARSERS)

    assert receipt.lines == ROWS
    assert receipt.missing is None


@pytest.mark.parametrize("header", ["ALDI SÜD", "HOFER KG"])
def test_a_drink_whose_name_mentions_its_deposit_is_still_bought(header: str) -> None:
    text = f"{header}\n123456 Quellwasser zzgl. Pfand  0,89 B\n234567 Butter  1,99 A\n2 Artikel"

    receipt = parse_receipt(text, PHOTO_PARSERS)

    assert [line.text for line in receipt.lines] == ["ALDI 123456", "ALDI 234567"]
    assert receipt.missing is None
