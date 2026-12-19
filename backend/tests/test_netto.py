import pytest

from speis.receipts.lines import AmountMissing, NotAReceipt, ReceiptLine
from speis.receipts.netto import parse_netto
from speis.receipts.stores import PHOTO_PARSERS, parse_receipt

TILL = """Netto
Marken-Discount
Musterstrasse 1, 12345 Musterstadt
EUR
80-Laugenbrezel 85g  0,39 B
Kikkoman Sojasauce 150ml  2.35 B
  2 x  0,89
Gutes Land Milch 1,5% 1l  1,78 B
Bananen  1,14 B
  0,760 kg x  1,50 EUR/kg
Coca-Cola 1,5l  1,29 A
Pfand 0,25  0,25 A
Leergut  -0,25 A
Spuelmittel  0,95 A
Spuelmittel  -0,95 A
{total_line}
Kartenzahlung EUR  {total}
-K-U-N-D-E-N-B-E-L-E-G-
MWST  BRUTTO  NETTO
"""


def _till(total: str, label: str = "SUMME [7]") -> str:
    return TILL.format(total_line=f"{label}  {total}", total=total)


def test_netto_reads_counts_weights_deposits_and_cancelled_items() -> None:
    receipt = parse_receipt(_till("6,95"), PHOTO_PARSERS)

    assert receipt.store == "netto"
    assert receipt.missing is None
    assert receipt.lines == [
        # OCR reads the `BO-` the till prints before some of Netto's own goods as `80-`.
        ReceiptLine("BO-LAUGENBREZEL 85G", "BO-LAUGENBREZEL 85G", 1, 39),
        ReceiptLine("KIKKOMAN SOJASAUCE 150ML", "KIKKOMAN SOJASAUCE 150ML", 1, 235),
        ReceiptLine("GUTES LAND MILCH 1,5% 1L", "GUTES LAND MILCH 1,5% 1L", 2, 89),
        ReceiptLine("BANANEN", "BANANEN", 1, 114),
        ReceiptLine("COCA-COLA 1,5L", "COCA-COLA 1,5L", 1, 129),
    ]


def test_netto_reports_the_amount_no_line_was_read_for() -> None:
    receipt = parse_netto(_till("7,94"))

    assert receipt.missing == AmountMissing(99)


def test_ocr_may_misread_summe_and_lose_the_item_count() -> None:
    assert parse_netto(_till("6,95", "SUNNE [7]")).missing is None
    assert parse_netto(_till("6,95", "SUMME")).missing is None


def test_a_count_line_under_its_item_counts_it_too() -> None:
    text = "Netto\nMarken-Discount\nEUR\nJoghurt 150g  0,98 B\n2 x 0,49\nSUMME [2]  0,98"

    assert [(line.name, line.units) for line in parse_netto(text).lines] == [("JOGHURT 150G", 2)]


@pytest.mark.parametrize("prefix", ["BO-", "B0-", "80-", "0-"])
def test_every_reading_of_the_bakery_prefix_is_one_key(prefix: str) -> None:
    text = f"Netto\nMarken-Discount\nEUR\n{prefix}Donut 55g  0,49 B\nSUMME [1]  0,49"

    assert parse_netto(text).lines[0].text == "BO-DONUT 55G"


def test_o_saft_keeps_its_name() -> None:
    text = "Netto\nMarken-Discount\nEUR\nO-Saft 1l  1,19 B\nSUMME [1]  1,19"

    assert parse_netto(text).lines[0].text == "O-SAFT 1L"


def test_without_the_logo_netto_needs_its_item_count_and_the_exact_total() -> None:
    headerless = _till("6,95").removeprefix("Netto\nMarken-Discount\n")

    assert len(parse_netto(headerless).lines) == 5
    with pytest.raises(NotAReceipt):
        parse_netto(_till("7,94").removeprefix("Netto\nMarken-Discount\n"))
    with pytest.raises(NotAReceipt):
        parse_netto(_till("6,95", "SUMME").removeprefix("Netto\nMarken-Discount\n"))
    with pytest.raises(NotAReceipt):
        parse_netto("EUR\nMilch  1,15 A\nSUMME [1]  1,15")


def test_the_word_netto_in_a_tax_table_is_no_header() -> None:
    text = "EUR\nMilch  1,15 B\nBrot  2,00 B\nSUMME  3,15\nMWST  BRUTTO  NETTO\nNetto"

    with pytest.raises(NotAReceipt):
        parse_netto(text)


def test_an_invoice_is_not_a_netto_receipt() -> None:
    with pytest.raises(NotAReceipt):
        parse_netto("Rechnungsnummer 123\n" + _till("6,95"))
