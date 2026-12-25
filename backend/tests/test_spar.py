import pytest

from speis.receipts.lines import AmountMissing, NotAReceipt, ParsedReceipt, ReceiptLine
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


# Invented items with every tax letter a SPAR till prints: E for 0 % deposits and K for 4.9 %
# basics among them, a deposit that repeats its price and a count read with `.` for `,`.
LETTERS = """EIGENMARKE SAFT 1L.FL.  1,79 B
  PFAND EINWEG  0,25  0,25 E
DINKELWECKERL
3X  0.40  1,20 K
TOPFENAUFSTRICH  1,99 C
APFELMUS  0,89 D
SUMME:  6,12
"""


def test_spar_reads_every_tax_letter_and_skips_the_deposit() -> None:
    receipt = parse_receipt(LETTERS, PHOTO_PARSERS)

    assert receipt.store == "spar"
    assert receipt.missing is None
    assert receipt.lines == [
        ReceiptLine("EIGENMARKE SAFT 1L.FL.", "EIGENMARKE SAFT 1L.FL.", 1, 179),
        ReceiptLine("DINKELWECKERL", "DINKELWECKERL", 3, 40),
        ReceiptLine("TOPFENAUFSTRICH", "TOPFENAUFSTRICH", 1, 199),
        ReceiptLine("APFELMUS", "APFELMUS", 1, 89),
    ]


@pytest.mark.parametrize("header", ["SPAR", "EUROSPAR", "INTERSPAR"])
def test_a_spar_header_reads_a_receipt_whose_amounts_do_not_add_up(header: str) -> None:
    receipt = parse_spar(f"{header}\nDINKELWECKERL\nAPFELMUS  0,89 D\nSUMME:  2,09")

    assert receipt.lines == [ReceiptLine("APFELMUS", "APFELMUS", 1, 89)]
    assert receipt.missing == AmountMissing(120)


@pytest.mark.parametrize(
    "header", ["SPAR\nHOFER STRASSE 21\n123456", "BILLA-PLATZ 3\n6020 INNSBRUCK"]
)
def test_a_store_word_in_an_address_leaves_a_spar_receipt(header: str) -> None:
    receipt = parse_spar(f"{header}\nBUTTER  2,29 A\nMILCH  1,29 A\nSUMME:  3,58")

    assert receipt.lines == [
        ReceiptLine("BUTTER", "BUTTER", 1, 229),
        ReceiptLine("MILCH", "MILCH", 1, 129),
    ]


def test_a_subtotal_is_never_an_item() -> None:
    rows = "MILCH  1,00 A\nBROT  2,00 B\nZWISCHENSUMME  3,00 A\nSUMME:  3,00"
    items = [ReceiptLine("MILCH", "MILCH", 1, 100), ReceiptLine("BROT", "BROT", 1, 200)]

    assert parse_spar(rows) == ParsedReceipt(items, total_cents=300)
    assert parse_spar(f"SPAR\n{rows}") == ParsedReceipt(items, total_cents=300)


@pytest.mark.parametrize(
    "text",
    [
        "EUROSPARKASSE\nBrot  1,00 A\nSUMME:  2,00",
        # Letters no SPAR till prints, and another store's name over the items.
        "Brot  1,00 X\nMilch  2,00 Z\nSUMME:  3,00",
        "NETTO\nBrot  1,00 A\nMilch  2,00 B\nSUMME:  3,00",
        "BILLA AG\nBrot  1,00 A\nMilch  2,00 B\nSUMME:  3,00",
        "HOFER KG\nBrot  1,00 A\nMilch  2,00 B\nSUMME:  3,00",
        "ALDI SÜD\nBrot  1,00 A\nMilch  2,00 B\nSUMME:  3,00",
        "LIDL\nBrot  1,00 A\nMilch  2,00 B\nSUMME:  3,00",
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
