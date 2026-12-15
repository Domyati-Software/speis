from pathlib import Path

import pytest

from speis.receipts.lidl import parse_lidl
from speis.receipts.lines import AmountMissing, NotAReceipt, ReceiptLine
from speis.receipts.stores import PHOTO_PARSERS, parse_receipt

RECEIPTS = Path(__file__).parent / "receipts"

TILL = """LiDL
Musterstrasse 1
EUR
Kirschen kg  0,95 A
0,216 kg × 4,40  EUR/kg
Geflügelsalami  1,69 ×  6  10,14 A
Geflügel Mortadella  1,29 ×  2,58 A
Krombacher Pils  0,99 B
Pfand 0,25 M  0,25 B
Haselnussschokolade  0,79 ×  6  4,74 A
Rabatt Schokolade  -0,48
zu zahlen  {total}
Kreditkarte  {total}
"""  # noqa: RUF001


def test_lidl_reads_counts_weights_deposits_and_discounts() -> None:
    receipt = parse_receipt(TILL.format(total="19,17"), PHOTO_PARSERS)

    assert receipt.store == "lidl"
    assert receipt.missing is None
    assert receipt.lines == [
        ReceiptLine("KIRSCHEN KG", "KIRSCHEN KG", 1, 95),
        ReceiptLine("GEFLÜGELSALAMI", "GEFLÜGELSALAMI", 6, 169),
        # OCR lost the count: the amount over the unit price gives it.
        ReceiptLine("GEFLÜGEL MORTADELLA", "GEFLÜGEL MORTADELLA", 2, 129),
        ReceiptLine("KROMBACHER PILS", "KROMBACHER PILS", 1, 99),
        ReceiptLine("HASELNUSSSCHOKOLADE", "HASELNUSSSCHOKOLADE", 6, 79),
    ]


def test_lidl_reports_the_amount_no_line_was_read_for() -> None:
    receipt = parse_receipt(TILL.format(total="20,16"), PHOTO_PARSERS)

    assert receipt.missing == AmountMissing(99)


def test_without_the_logo_lidl_needs_its_count_column_and_the_exact_total() -> None:
    headerless = TILL.removeprefix("LiDL\n")

    assert len(parse_lidl(headerless.format(total="19,17")).lines) == 5
    # Painting out the store's name leaves `Lidl Plus Rabatt` without its label.
    unlabelled = headerless.replace("Rabatt Schokolade  -0,48", "-0,48")
    assert parse_lidl(unlabelled.format(total="19,17")).missing is None
    with pytest.raises(NotAReceipt):
        parse_lidl(headerless.format(total="20,16"))
    with pytest.raises(NotAReceipt):
        parse_lidl("Milch  1,15 A\nBrot  2,00 A\nzu zahlen  3,15")


def _rows(text: str) -> list[tuple[str, int]]:
    return [(line.name, line.units) for line in parse_lidl(text).lines]


def test_a_price_whose_x_ocr_lost_stays_out_of_the_name() -> None:
    text = "LIDL\nGeflügelsalami  1,69  6  10,14 A\nzu zahlen  10,14"

    assert _rows(text) == [("GEFLÜGELSALAMI", 6)]


def test_a_count_comes_only_from_a_price_that_divides_the_amount() -> None:
    text = "LIDL\nMortadella  0,29 ×  2,58 A\nzu zahlen  2,58"  # noqa: RUF001

    assert _rows(text) == [("MORTADELLA", 1)]


def test_a_tax_letter_may_touch_the_amount() -> None:
    assert _rows("LIDL\nMilch  1,29A\nzu zahlen  1,29") == [("MILCH", 1)]


def test_a_negative_line_named_like_an_item_takes_it_back() -> None:
    text = "LIDL\nMilch  1,29 A\nButter  2,29 A\nMilch  -1,29 A\nzu zahlen  2,29"

    assert _rows(text) == [("BUTTER", 1)]


def test_a_paper_receipt_prints_the_count_under_the_item() -> None:
    text = (RECEIPTS / "generic" / "receipts" / "lidl" / "receipt.txt").read_text()

    receipt = parse_receipt(text, PHOTO_PARSERS)

    assert receipt.store == "lidl"
    assert receipt.missing is None
    assert [(line.name, line.units) for line in receipt.lines] == [
        ("BIO VOLLMILCH 3,8%", 1),
        ("BANANEN", 2),
        ("GOUDA JUNG SCHEIBEN", 1),
        ("EIER BODENHALTUNG 10ER", 1),
        ("TOILETTENPAPIER 8X150", 1),
    ]


@pytest.mark.parametrize(
    "price",
    ["0,29 ×", "0,00 ×  6", "1,29"],  # noqa: RUF001
    ids=["no-count", "no-price", "no-x"],
)
def test_without_the_logo_a_count_must_follow_a_real_price(price: str) -> None:
    text = f"Milch  1,15 A\nBrot  {price}  2,58 A\nzu zahlen  3,73"

    with pytest.raises(NotAReceipt):
        parse_lidl(text)


def test_the_app_logo_reads_as_lidl_when_ocr_loses_its_i() -> None:
    # The app's logo puts a diamond where the `i` dot goes, and OCR drops the letter.
    text = """LDL
Musterstrasse 1
Bonkopie
EUR
Kohlrabi Stk  1,18 A
2 x 0,59
Rapsöl 1l  1,19 A
Pfand 0,25 M  0,25 B
Pfandrückgabe  -0,25 B
zu zahlen  2,37
"""

    receipt = parse_receipt(text, PHOTO_PARSERS)

    assert receipt.store == "lidl"
    assert receipt.missing is None
    assert [(line.name, line.units) for line in receipt.lines] == [
        ("KOHLRABI STK", 2),
        ("RAPSÖL 1L", 1),
    ]
