import pytest

from speis.receipts.dm import parse_dm, parse_dm_photo
from speis.receipts.lines import AmountMissing, NotAReceipt, ReceiptLine
from speis.receipts.stores import PARSERS, PHOTO_PARSERS, parse_receipt

TILL = """16.12.2026  18:24  D1NA/3  000103/26  6609

dmBio Haferflocken zart 500g       0,95  2
3x 0,85 dmBio Dinkel Waffeln       2,55  2
Ivorell Mineralwasser 1,5l         0,29  2
Pfand                              0,25  1
Balea Duschgel Sensitive           1,25  1
  ZEILENSTORNO
  Balea Duschgel Sensitive        -1,25  1
Coupon 10%                        -0,10  2
SUMME EUR                          {total}
MasterCard EUR                    -{total}
"""


def test_dm_reads_counts_deposits_cancellations_and_discounts() -> None:
    receipt = parse_receipt(TILL.format(total="3,94"), PARSERS)

    assert receipt.store == "dm"
    assert receipt.missing is None
    assert receipt.lines == [
        ReceiptLine("DMBIO HAFERFLOCKEN ZART 500G", "DMBIO HAFERFLOCKEN ZART 500G", 1, 95),
        ReceiptLine("DMBIO DINKEL WAFFELN", "DMBIO DINKEL WAFFELN", 3, 85),
        ReceiptLine("IVORELL MINERALWASSER 1,5L", "IVORELL MINERALWASSER 1,5L", 1, 29),
    ]


def test_dm_reports_the_amount_it_could_not_read() -> None:
    assert parse_dm(TILL.format(total="5,00")).missing == AmountMissing(106)


@pytest.mark.parametrize(
    "text",
    [
        # Without the till's line it is another store's receipt.
        "\n".join(TILL.format(total="3,94").splitlines()[1:]),
        # A till line without a total is no receipt.
        TILL.split("SUMME")[0],
        "16.12.2026  18:24  D1NA/3  000103/26  6609\nRechnungsnummer 42\n"
        "Versand  4,95  1\nSUMME EUR  4,95",
    ],
    ids=["no-till-line", "no-total", "invoice"],
)
def test_dm_refuses_text_without_its_layout(text: str) -> None:
    with pytest.raises(NotAReceipt):
        parse_dm(text)


# A photo as OCR reads it: the tax class lost on some rows, and the cancelled row's two names read
# apart, so its amount says which row it takes back.
PHOTO = """Povertrar 40% Prot Pg1 Choco40g  1,75 2
Poverbar 40% Protetin Caram 40g  1,75 2
2x 1,95 AXE Deo Sipr. FF Marsihm  3,90
Ave Deospray Dark Tempt. RG  1,85
ZEILENSTORND
Axe Deospray Dark Tempt. RG  -1,85
SUMME EUR  {total}
MasterCard EUR  -{total}
"""


def test_a_dm_photo_reads_without_its_header() -> None:
    receipt = parse_receipt(PHOTO.format(total="7,40"), PHOTO_PARSERS)

    assert receipt.store == "dm"
    assert receipt.missing is None
    assert [(line.name, line.units) for line in receipt.lines] == [
        ("POVERTRAR 40% PROT PG1 CHOCO40G", 1),
        ("POVERBAR 40% PROTETIN CARAM 40G", 1),
        ("AXE DEO SIPR. FF MARSIHM", 2),
    ]


@pytest.mark.parametrize(
    "text",
    [
        # Without its header a photo must add up exactly.
        PHOTO.format(total="7,90"),
        # Rows that add up, but with no count before a name, which only dm prints.
        "Milch  1,19\nButter  2,29\nSUMME EUR  3,48",
        "ROSSMANN\nISANA Duschgel  0,95  1\nenerBiO Haferflocken  0,79  2\nSUMME EUR  1,74",
    ],
    ids=["short", "no-dm-layout", "tax-digits"],
)
def test_a_photo_without_the_dm_layout_or_its_total_is_not_dm(text: str) -> None:
    with pytest.raises(NotAReceipt):
        parse_dm_photo(text)


@pytest.mark.parametrize(
    ("rows", "total", "kept"),
    [
        # A coupon of an item's price is a discount, not the item taken back.
        (
            ["dmBio Haferflocken  0,95  2", "Balea Duschgel  1,25  1", "Payback Coupon  -0,95  2"],
            "1,25",
            ["DMBIO HAFERFLOCKEN", "BALEA DUSCHGEL"],
        ),
        # OCR read the taken-back name apart: of two rows at its price, the one named like it goes.
        (
            [
                "Balea Shampoo Repair  1,85  1",
                "Axe Deospray Dark  1,85  1",
                "Powerbar Choco  1,75  2",
                "ZEILENSTORNO",
                "Ba1ea Shampo Repalr  -1,85  1",
            ],
            "3,60",
            ["AXE DEOSPRAY DARK", "POWERBAR CHOCO"],
        ),
        # A row of several is taken back by its whole amount.
        (
            [
                "2x 1,95 AXE Deo Spr. FF Marshm  3,90  1",
                "Powerbar Choco  1,75  2",
                "ZEILENSTORNO",
                "2x 1,95 AXE De0 Spr. FF Marsbm  -3,90  1",
            ],
            "1,75",
            ["POWERBAR CHOCO"],
        ),
    ],
    ids=["coupon", "same-price", "several"],
)
def test_dm_takes_back_only_the_row_under_zeilenstorno(
    rows: list[str], total: str, kept: list[str]
) -> None:
    text = "\n".join([TILL.splitlines()[0], *rows, f"SUMME EUR  {total}"])

    assert [line.name for line in parse_dm(text).lines] == kept
