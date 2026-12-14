import pytest

from speis.receipts.billa import parse_billa_photo
from speis.receipts.lines import AmountMissing, NotAReceipt, ReceiptLine
from speis.receipts.pdf import pdf_text
from speis.receipts.stores import PARSERS, PHOTO_PARSERS, UPLOAD_PARSERS, Parsers, parse_receipt
from tests.stock_helpers import text_pdf

TILL = """Billa AG
HEUTE GESPART 1.00 EUR
Datum: 01.01.2026 Zeit: 10:00
Brot B 2.98
2 x 1.49
Billa Milch B 2.98
0.250 kg x 4.00 EUR/kg
@ Tomaten B 1.00
Wasser C 0.90
NIMM MEHR C -0.20
2 x 0.25
PFANDARTIKEL D 0.50
BILLA BON B 0.00
Brot B 2.98
Brot B -2.98
-1 x 0.25
EINWEGPFAND D -0.25
Zwischensumme EUR 7.91
Rabattpickerl -0.80
Summe EUR 7.11
Gegeben Karte 7.11
"""


@pytest.mark.parametrize("parsers", [PARSERS, UPLOAD_PARSERS, PHOTO_PARSERS])
def test_billa_counts_the_following_item_and_checks_the_subtotal(parsers: Parsers) -> None:
    receipt = parse_receipt(TILL, parsers)

    assert receipt.store == "billa"
    assert receipt.missing is None
    assert receipt.lines == [
        ReceiptLine("BROT", "BROT", 1, 298),
        ReceiptLine("BILLA MILCH", "BILLA MILCH", 2, 149),
        ReceiptLine("TOMATEN", "TOMATEN", 1, 100),
        ReceiptLine("WASSER", "WASSER", 1, 90),
    ]


def test_a_billa_photo_without_a_header_reads_tax_letters_before_the_price() -> None:
    text = "Brot  BBB  2.98\nMilch  1 49\n2 × 1.49\nMilch  B  2.98\nSumme EUR 7.45"  # noqa: RUF001
    receipt = parse_receipt(text, PHOTO_PARSERS)

    assert receipt.store == "billa"
    assert receipt.missing is None
    assert receipt.lines == [
        ReceiptLine("BROT", "BROT", 1, 298),
        ReceiptLine("MILCH", "MILCH", 3, 149),
    ]
    with pytest.raises(NotAReceipt):
        parse_receipt(text, PARSERS)


def test_one_missing_price_does_not_send_a_billa_photo_to_the_generic_parser() -> None:
    receipt = parse_receipt("BILLA PLUS\nBrot B 2,98\nSumme EUR 4,47", PHOTO_PARSERS)
    assert receipt.store == "billa"
    assert receipt.missing == AmountMissing(149)


@pytest.mark.parametrize(
    "text",
    [
        "BILLA\nRechnungsnummer 123\nBrot B 1.00\nSumme EUR 1.00",
        "BILLA\nBrot B 1.00",
        "BILLA\nSumme EUR 1.00",
        "Billa Brot 1.00\nMilch 2.00\nSumme EUR 3.00",
        "Brot 1.00 B\nMilch 2.00 C\nSumme EUR 3.00",
    ],
)
def test_a_store_name_or_a_total_alone_is_no_billa_receipt(text: str) -> None:
    with pytest.raises(NotAReceipt):
        parse_billa_photo(text)


def test_a_bundle_discount_keeps_the_drink_even_when_ocr_loses_the_minus() -> None:
    receipt = parse_receipt(
        "BILLA\nCola  C  1.65\nKOMBIPACKNACHLASS  1.65\nPFANDARTIKEL  D  0.25\n"
        "2x0.95\nKaffee  CBBCOCD  1.90\nSumme EUR 2.15",
        PHOTO_PARSERS,
    )
    assert receipt.lines == [
        ReceiptLine("COLA", "COLA", 1, 165),
        ReceiptLine("KAFFEE", "KAFFEE", 2, 95),
    ]
    assert receipt.missing is None


def test_a_text_pdf_uses_the_billa_till_layout() -> None:
    pdf = text_pdf("BILLA AG", "2 x 1.49", "Milch B 2.98", "Brot B 2.50", "Summe EUR 5.48")
    receipt = parse_receipt(pdf_text(pdf), UPLOAD_PARSERS)

    assert receipt.store == "billa"
    assert [(row.name, row.units) for row in receipt.lines] == [("MILCH", 2), ("BROT", 1)]
    assert receipt.missing is None
