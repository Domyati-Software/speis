import pytest

from speis.receipts.lines import NotAReceipt, ReceiptLine
from speis.receipts.rewe import parse_rewe_photo
from speis.receipts.stores import PHOTO_PARSERS, parse_receipt


@pytest.mark.parametrize(("head", "foot"), [("N A H K A U F", ""), ("Markt", "www.nahkauf.de")])
def test_nahkauf_uses_rewes_layout_and_skips_weight_calculations(head: str, foot: str) -> None:
    receipt = parse_receipt(
        f"{head}\nSteuernummer 123  EUR\nBANANE  1,29 B\n1,000 kg x  1,29 EUR/kg\n"
        f"APFEL  2,50 B\nSUMME  EUR  3,79\n{foot}",
        PHOTO_PARSERS,
    )

    assert receipt.store == "nahkauf"
    assert receipt.lines == [ReceiptLine("BANANE", "BANANE", 1), ReceiptLine("APFEL", "APFEL", 1)]


def test_a_rewe_photo_ignores_prices_that_ocr_garbled() -> None:
    text = """
    RENE Michael Weisbrod oHG
    EUR
    HA-BRUSTFILET  14,
    UNGAR. SALAMI  BBBBBB
    H-MILCH MINUS L
    2 Stk ×  0,
    PFAND 0,25 EURO  10100012
    2 Stk X
    SPAGHETTI NO.12  米
    2 Stk x2,69
    LEERG. MW V. ST  6,60 A *
    44 Stk X..
    7,99
    EUR  67,86
    SUMME  EUR  67,86
    """  # noqa: RUF001 - OCR reads the x of `2 Stk x` as a multiplication sign

    assert parse_rewe_photo(text).lines == [
        ReceiptLine("HA-BRUSTFILET", "HA-BRUSTFILET", 1),
        ReceiptLine("UNGAR. SALAMI", "UNGAR. SALAMI", 1),
        ReceiptLine("H-MILCH MINUS L", "H-MILCH MINUS L", 2),
        ReceiptLine("SPAGHETTI NO.12", "SPAGHETTI NO.12", 2),
    ]


def test_a_rewe_photo_reads_a_count_line_whose_gap_ocr_took_for_an_underscore() -> None:
    text = """
    REWE Markt GmbH
    EUR
    KIRSCHSAFT  3,00 A *
    2 Stk_x  1,50
    APFELMUS
    PFAND 0,25 EURO
    2 Stk_x  0,25  -0,50 B *
    SUMME  EUR  3,50
    """

    assert parse_rewe_photo(text).lines == [
        ReceiptLine("KIRSCHSAFT", "KIRSCHSAFT", 2),
        ReceiptLine("APFELMUS", "APFELMUS", 1),
    ]


def test_a_rewe_photo_reads_an_eur_header_that_ocr_joined_to_the_store_line_above() -> None:
    text = """
    REWE
    Rheinstr.47
    UID Nr.: DE812706034  EUR
    2,99 B
    FLAMMKUCHENB.
    SUMME
    """

    assert parse_rewe_photo(text).lines == [ReceiptLine("FLAMMKUCHENB.", "FLAMMKUCHENB.", 1)]


def test_a_rewe_photo_reads_an_eur_header_that_ocr_joined_to_the_first_item() -> None:
    text = """
    REWE
    UID Nr.: DE812706034
    FLAMMKUCHENB.  EUR
    2,99 B
    SUMME  EUR  2,99
    """

    assert parse_rewe_photo(text).lines == [ReceiptLine("FLAMMKUCHENB.", "FLAMMKUCHENB.", 1)]


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        (
            "FLAMMKUCHENB.  2,99 D\nSUMME  EUR  2,99\nGeg.  Mastercard  EUR  2,99",
            [ReceiptLine("FLAMMKUCHENB.", "FLAMMKUCHENB.", 1)],
        ),
        (
            "FLAMMKUCHENB.  2,95\nSUMME  EUR  2,99\nGeg  Mastercard  EUR  2,99",
            [ReceiptLine("FLAMMKUCHENB.", "FLAMMKUCHENB.", 1)],
        ),
        (
            "FLAMMKUCHENB.\n2, 95 U\nSUMME  2,99\nEUR\nGeg.  Mastercard  EUR  2,99",
            [ReceiptLine("FLAMMKUCHENB.", "FLAMMKUCHENB.", 1)],
        ),
        (
            "H-MILCH MINUS L\n2 Stk x  1,89\nPFAND 3,30 EUR\nSUMME  EUR  3,78",
            [ReceiptLine("H-MILCH MINUS L", "H-MILCH MINUS L", 2)],
        ),
        (
            "SERRANO SCHINKEN  3,29 B\nGALBANI GER.  2,89 B\nSUMME  EUR  6,18",
            [
                ReceiptLine("SERRANO SCHINKEN", "SERRANO SCHINKEN", 1),
                ReceiptLine("GALBANI GER.", "GALBANI GER.", 1),
            ],
        ),
    ],
    ids=["payment", "payment-no-dot", "split-summe-eur", "stk-and-pfand", "taxed-items"],
)
def test_a_rewe_photo_without_header_or_store_name_reads_by_its_layout(
    text: str, expected: list[ReceiptLine]
) -> None:
    receipt = parse_receipt(text, PHOTO_PARSERS)

    assert receipt.store == "rewe"
    assert receipt.lines == expected


@pytest.mark.parametrize(
    "text",
    [
        (
            "PENNY Markt GmbH\nEUR\nH-MILCH 1,5%  2,18 B\n"
            "2 Stk x 1,09\nSUMME EUR 2,18\nGeg. VISA EUR 2,18"
        ),
        "dm-drogerie markt\nBalea  0,95  1\nAlverde  2,45  1\nSUMME EUR  3,40",
        "BIO KAI.5-KORNBROT  5,05 A\nPosten: 1\nSUMME  €  5,05",
        "FLAMMKUCHENB.  2,99 B\nSUMME  EUR  2,99",
    ],
    ids=["penny", "dm", "edeka-paper", "single-item-without-payment"],
)
def test_other_stores_or_bare_totals_without_rewe_are_not_rewe_photos(text: str) -> None:
    with pytest.raises(NotAReceipt):
        parse_rewe_photo(text)


def test_a_rewe_photo_reads_the_weight_under_a_weighed_item_as_no_item() -> None:
    text = """
    REWE
    EUR
    BANANE  2,08 B
    1,614 kg x  1,29 EUR/kg
    APFEL BRAEBURN  4,25 B
    1.420 KG X 2,99 EUR/KG
    ZUCKER 1KG  1,19 B
    SUMME  EUR  7,52
    """

    assert parse_rewe_photo(text).lines == [
        ReceiptLine("BANANE", "BANANE", 1),
        ReceiptLine("APFEL BRAEBURN", "APFEL BRAEBURN", 1),
        ReceiptLine("ZUCKER 1KG", "ZUCKER 1KG", 1),
    ]


def test_a_crumpled_rewe_photo_reads_a_folded_summe_line() -> None:
    text = """
    REWE Michael Weisbrod oHG
    UID Nr.: DE314000829
    EUR
    PASTA CHICK SAL  4,79 B
    CAESARSALAT  2,99 B
    UMME  EUR  7,78
    Mastercard  EUR  7,78
    """

    assert parse_rewe_photo(text).lines == [
        ReceiptLine("PASTA CHICK SAL", "PASTA CHICK SAL", 1),
        ReceiptLine("CAESARSALAT", "CAESARSALAT", 1),
    ]
