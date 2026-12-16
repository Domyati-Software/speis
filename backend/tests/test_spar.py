import pytest

from speis.receipts.lines import AmountMissing, NotAReceipt, ReceiptLine
from speis.receipts.spar import parse_spar
from speis.receipts.stores import PARSERS, PHOTO_PARSERS, parse_receipt

TILL = """SPAR
Supermarkt Innsbruck
Ihr Einkauf am 12.12.2026 um 16:40 Uhr
EUR
ENJOY SANDWICH
2× 2,29  4,58 A
MAYONNAISE  0,20 A
LEBERKAESE
0,158 kg(N) × 19,90 EUR/kg  3,14 A
PFAND  0,29 B
AKTION  -0,50 A
SUMME:  7,71
ZAHLUNG MASTERCARD  7,71
"""  # noqa: RUF001


def test_spar_reads_counts_and_weights_from_the_line_under_the_name() -> None:
    receipt = parse_receipt(TILL, PHOTO_PARSERS)

    assert receipt.store == "spar"
    assert receipt.missing is None
    assert receipt.lines == [
        ReceiptLine("ENJOY SANDWICH", "ENJOY SANDWICH", 2, 229),
        ReceiptLine("MAYONNAISE", "MAYONNAISE", 1, 20),
        ReceiptLine("LEBERKAESE", "LEBERKAESE", 1, 314),
    ]


def test_spar_is_a_photo_store_only() -> None:
    with pytest.raises(NotAReceipt):
        parse_receipt(TILL, PARSERS)


def test_a_name_whose_detail_line_ocr_lost_is_an_amount_missing() -> None:
    receipt = parse_spar("SPAR\nENJOY SANDWICH\nMAYONNAISE  0,20 A\nSUMME:  4,78")

    assert receipt.lines == [ReceiptLine("MAYONNAISE", "MAYONNAISE", 1, 20)]
    assert receipt.missing == AmountMissing(458)


def test_without_its_header_a_spar_receipt_reads_when_the_amounts_add_up() -> None:
    text = TILL.split("EUR\n", 1)[1]

    assert parse_receipt(text, PHOTO_PARSERS).store == "spar"
    with pytest.raises(NotAReceipt):
        parse_spar(text.replace("SUMME:  7,71", "SUMME:  7,72"))


@pytest.mark.parametrize(
    "text",
    [
        "SPAR\nRechnungsnummer 123\nBrot  1,00 A\nSUMME:  1,00",
        "SPAR\nBrot  1,00 A",
        "SPAR\nSUMME:  1,00",
        "Brot  1,00 A\nSUMME:  1,00",
        "Brot  1,00 A\nMilch  2,00 B\nSUMME  3,00",
        "Brot  A  1,00\nMilch  B  2,00\nSUMME:  3,00",
    ],
)
def test_a_store_name_or_a_total_alone_is_no_spar_receipt(text: str) -> None:
    with pytest.raises(NotAReceipt):
        parse_spar(text)
