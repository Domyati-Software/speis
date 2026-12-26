import pytest

from speis.receipts.lines import (
    AmountMissing,
    NotAReceipt,
    PriceMismatch,
    ReceiptLine,
    UnreadPrices,
)
from speis.receipts.rewe import parse_rewe, parse_rewe_photo
from speis.receipts.stores import PARSERS, PHOTO_PARSERS, parse_receipt


@pytest.mark.parametrize(
    ("head", "foot"),
    [("N A H K A U F", ""), ("NAHKAUE", ""), ("HAHKAUF", ""), ("Markt", "www.nahkauf.de")],
)
def test_nahkauf_uses_rewes_layout_and_skips_weight_calculations(head: str, foot: str) -> None:
    receipt = parse_receipt(
        f"{head}\nSteuernummer 123  EUR\nBANANE  1,29 B\n1,000 kg x  1,29 EUR/kg\n"
        f"APFEL  2,50 B\nSUMME  EUR  3,79\n{foot}",
        PHOTO_PARSERS,
    )

    assert receipt.store == "nahkauf"
    assert receipt.lines == [
        ReceiptLine("BANANE", "BANANE", 1, 129),
        ReceiptLine("APFEL", "APFEL", 1, 250),
    ]


@pytest.mark.parametrize(
    "bonkopie",
    ["BONKOPIE*  EUR", "*** B O N K O P I E ***"],
    ids=["joined-eur", "without-eur"],
)
def test_nahkauf_bonkopie_header_is_never_emitted_as_an_item(bonkopie: str) -> None:
    receipt = parse_receipt(
        f"NAHKAUF\nSteuernummer 04033460088\n{bonkopie}\n"
        "ZUCCHINI GRUEN  0,90 B\nSUMME  EUR  0,90\n",
        PHOTO_PARSERS,
    )

    assert receipt.store == "nahkauf"
    assert receipt.lines == [ReceiptLine("ZUCCHINI GRUEN", "ZUCCHINI GRUEN", 1, 90)]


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


def test_a_rewe_photo_skips_lone_vertical_tax_letter_columns() -> None:
    text = """
    REWE
    EUR
    VOLLMILCH  1,29 B
    BBB
    HAFERFLOCKEN  0,89 B
    BBBB
    SUMME  EUR  2,18
    """

    assert parse_rewe_photo(text).lines == [
        ReceiptLine("VOLLMILCH", "VOLLMILCH", 1, 129),
        ReceiptLine("HAFERFLOCKEN", "HAFERFLOCKEN", 1, 89),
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
        ReceiptLine("KIRSCHSAFT", "KIRSCHSAFT", 2, 150),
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

    assert parse_rewe_photo(text).lines == [ReceiptLine("FLAMMKUCHENB.", "FLAMMKUCHENB.", 1, 299)]


def test_a_rewe_photo_reads_an_eur_header_that_ocr_joined_to_the_first_item() -> None:
    text = """
    REWE
    UID Nr.: DE812706034
    FLAMMKUCHENB.  EUR
    2,99 B
    SUMME  EUR  2,99
    """

    assert parse_rewe_photo(text).lines == [ReceiptLine("FLAMMKUCHENB.", "FLAMMKUCHENB.", 1, 299)]


def test_a_rewe_photo_ignores_handeingabe_weight_lines_and_joined_greeting() -> None:
    text = """
    REWE
    UID Nr.: DE812706034
    Michael Buckmeier
    und sein Team
    wünschen einen
    schönen Tag  EUR
    LAMM-FILET  21,39 B
    Handeingabe E-Bon  0,536 kg
    ENTRECOTE
    Handeingabe E-Bon  6,97 B
    CEVAPCICI
    Handeingabe E-Bon  0, 140 kg  3,69 B
    TRAUBE  4,24 B
    0,850 kg
    WH.TIGER GARNELE  8,49 B
    SUMME  EUR  44,78
    """

    assert parse_rewe_photo(text).lines == [
        ReceiptLine("LAMM-FILET", "LAMM-FILET", 1, 2139),
        ReceiptLine("ENTRECOTE", "ENTRECOTE", 1, 697),
        ReceiptLine("CEVAPCICI", "CEVAPCICI", 1, 369),
        ReceiptLine("TRAUBE", "TRAUBE", 1, 424),
        ReceiptLine("WH.TIGER GARNELE", "WH.TIGER GARNELE", 1, 849),
    ]


@pytest.mark.parametrize(
    ("first_line", "expected"),
    [
        ("ja! H-MILCH  EUR", "JA! H-MILCH"),
        ("6x1,5L WASSER  EUR", "6X1,5L WASSER"),
        ("WEIßBROT  EUR", "WEISSBROT"),
    ],
)
def test_a_rewe_photo_keeps_mixed_case_first_item_joined_to_eur(
    first_line: str, expected: str
) -> None:
    text = f"REWE\nUID Nr.: DE812706034\n{first_line}\n1,19 B\nSUMME  EUR  1,19\n"

    assert parse_rewe_photo(text).lines == [ReceiptLine(expected, expected, 1, 119)]


def test_a_rewe_photo_keeps_product_names_starting_with_a_weight() -> None:
    text = "REWE\nEUR\n1,5 KG KARTOFFELN  2,99 B\nSUMME  EUR  2,99\n"

    assert parse_rewe_photo(text).lines == [
        ReceiptLine("1,5 KG KARTOFFELN", "1,5 KG KARTOFFELN", 1, 299)
    ]


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        (
            "FLAMMKUCHENB.  2,99 D\nSUMME  EUR  2,99\nGeg.  Mastercard  EUR  2,99",
            [ReceiptLine("FLAMMKUCHENB.", "FLAMMKUCHENB.", 1, 299)],
        ),
        (
            "FLAMMKUCHENB.  2,95\nSUMME  EUR  2,99\nGeg  Mastercard  EUR  2,99",
            [ReceiptLine("FLAMMKUCHENB.", "FLAMMKUCHENB.", 1, 295)],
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
                ReceiptLine("SERRANO SCHINKEN", "SERRANO SCHINKEN", 1, 329),
                ReceiptLine("GALBANI GER.", "GALBANI GER.", 1, 289),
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
        ReceiptLine("BANANE", "BANANE", 1, 208),
        ReceiptLine("APFEL BRAEBURN", "APFEL BRAEBURN", 1, 425),
        ReceiptLine("ZUCKER 1KG", "ZUCKER 1KG", 1, 119),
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
        ReceiptLine("PASTA CHICK SAL", "PASTA CHICK SAL", 1, 479),
        ReceiptLine("CAESARSALAT", "CAESARSALAT", 1, 299),
    ]


def test_rewe_lieferservice_reads_multipage_invoice_skips_deposits_and_fees() -> None:
    text = """
    Rechnung
    REWE Markt GmbH, Domstr. 20, 50668 Köln
    Produkt Menge MwSt. Einzelpreis Gesamt
    REWE Bio Weizenmehl
    Type 550 1kg 2 B 0,95 € 1,90 €
    Pepsi Cola Zero Zucker 6x1,25l 1 A 8,94 € 8,94 €
    REWE Markt GmbH
    Seite 1 von 2 www.rewe.de
    Rechnung
    Produkt Menge MwSt. Einzelpreis Gesamt
    PFAND 1,50* 1 A 1,50 € 1,50 €
    EW RUECKGABE V-MWST* -4 A 0,25 € -1,00 €
    Pfandtasche* 3 A 0,50 € 1,50 €
    Pfandtasche* -2 A 0,50 € -1,00 €
    Liefergebühr 1 A/B 3,90 € 3,90 €
    Gesamtsumme 15,74 €
    """

    parsed = parse_receipt(text, PARSERS)

    assert parsed.store == "rewe"
    assert parsed.missing is None
    assert parsed.lines == [
        ReceiptLine("REWE BIO WEIZENMEHL TYPE 550 1KG", "REWE Bio Weizenmehl Type 550 1kg", 2, 95),
        ReceiptLine("PEPSI COLA ZERO ZUCKER 6X1,25L", "Pepsi Cola Zero Zucker 6x1,25l", 1, 894),
    ]


def test_rewe_lieferservice_reports_missing_amount_and_rejects_other_stores() -> None:
    text = """
    Rechnung
    REWE Markt GmbH, Domstr. 20, 50668 Köln
    Produkt Menge MwSt. Einzelpreis Gesamt
    ja! Zartbitter-Schokolade 100g 2 B 0,89 € 1,78 €
    Gesamtsumme 5,00 €
    """

    parsed = parse_rewe(text)
    assert parsed.missing == AmountMissing(322)

    other = text.replace("REWE Markt GmbH, Domstr. 20, 50668 Köln", "Andere GmbH")
    with pytest.raises(NotAReceipt):
        parse_rewe(other)


def test_rewe_lieferservice_screenshot_without_header_or_total_reads_tabular_rows() -> None:
    text = """
    Bio Haferflocken zart 500g  2  B  1,15 €  2,30 €
    Mineralwasser Classic 6x1l  1  A  4,20 €  4,20 €
    Bio Haferflocken zart 500g  1  B  1,15 €  1,15 €
    """

    parsed = parse_receipt(text, PHOTO_PARSERS)

    assert parsed.store == "rewe"
    assert parsed.missing is None
    assert parsed.lines == [
        ReceiptLine("BIO HAFERFLOCKEN ZART 500G", "Bio Haferflocken zart 500g", 3, 115),
        ReceiptLine("MINERALWASSER CLASSIC 6X1L", "Mineralwasser Classic 6x1l", 1, 420),
    ]


@pytest.mark.parametrize(
    "text",
    [
        "Bio Haferflocken zart 500g  2  B  1,15 €  2,30 €",
        (
            "EDEKA Markt\n"
            "Bio Haferflocken zart 500g  2  B  1,15 €  2,30 €\n"
            "Apfelsaft 1l  1  A  1,49 €  1,49 €"
        ),
    ],
    ids=["single-row", "other-store"],
)
def test_rewe_lieferservice_screenshot_rejects_single_row_or_other_stores(text: str) -> None:
    with pytest.raises(NotAReceipt):
        parse_rewe_photo(text)


@pytest.mark.parametrize("store", ["REWE", "NAHKAUF"])
def test_a_garbled_price_is_a_quiet_note_and_a_garbled_sum_never_goes_negative(store: str) -> None:
    text = f"{store}\nEUR\nMILCH  1,29 B\nBROT  2,\nBUTTER\nSUMME  EUR  4,29"
    receipt = parse_receipt(text, PHOTO_PARSERS)
    assert receipt.total_cents == 429
    assert receipt.missing is None
    assert receipt.price_note == UnreadPrices(2)
    wrong = parse_receipt(text.replace("2,\nBUTTER", "2,00 B\nBUTTER  7,00 B"), PHOTO_PARSERS)
    assert wrong.price_note == PriceMismatch()
    assert wrong.missing is None


def test_an_inconsistent_price_beside_a_collapsed_tax_column_is_no_proof_of_a_missing_item() -> (
    None
):
    receipt = parse_rewe_photo(
        "REWE\nEUR\nPASTA CHICK SAL  4,19  BB\nCAESARSALAT  2,99\nSUMME  EUR  7,78"
    )
    assert receipt.price_note == PriceMismatch(60)
    assert receipt.missing is None


def test_a_lost_deposit_price_can_explain_the_difference() -> None:
    receipt = parse_rewe_photo("REWE\nEUR\nMILCH  1,99 B\nPFAND\nSUMME EUR 2,24")
    assert receipt.missing is None and receipt.price_note == PriceMismatch()


@pytest.mark.parametrize(
    "rows",
    [
        "BUTTER  1,99 B\nKAESE\n 4,49 B\nMILCH  0,99 B",
        "1,99 B\nBUTTER  4,49 B\nKAESE  0,99 B\nMILCH",
    ],
)
def test_detached_prices_fill_gaps_without_swapping_two_items(rows: str) -> None:
    receipt = parse_rewe_photo(f"REWE\nEUR\n{rows}\nSUMME EUR 7,47")
    assert [line.unit_price_cents for line in receipt.lines] == [199, 449, 99]
    assert receipt.price_note is receipt.missing is None


def test_a_loose_price_past_a_priced_product_is_not_guessed() -> None:
    """It is KAESE's own, or MILCH's with the price column one row low."""
    receipt = parse_rewe_photo(
        "REWE\nEUR\nBUTTER  1,99 B\nKAESE\nMILCH  4,49 B\n 0,99 B\nSUMME EUR 7,47"
    )
    assert receipt.price_note == UnreadPrices(2)
    assert [receipt.stock_price(line) for line in receipt.lines] == [199, None, None]


def test_a_loose_price_above_the_first_item_leaves_the_prices_below_unsure() -> None:
    """The column sits one row high and lost a price, so BUTTER has the price of KAESE."""
    receipt = parse_rewe_photo(
        "REWE\nEUR\n1,99 B\nBUTTER  4,49 B\nKAESE  0,99 B\nMILCH\nBROT\nSUMME EUR 9,96"
    )
    assert receipt.price_note == UnreadPrices(4)
    assert [receipt.stock_price(line) for line in receipt.lines] == [None] * 4


def test_a_price_whose_product_name_is_lost_leaves_the_others_and_is_missing() -> None:
    receipt = parse_rewe_photo(
        "REWE\nEUR\nBUTTER  1,99 B\n1,37 B\nKAESE  4,49 B\nMILCH  0,99 B\nSUMME EUR 8,84"
    )
    assert [receipt.stock_price(line) for line in receipt.lines] == [199, 449, 99]
    assert receipt.missing == AmountMissing(137)


def test_a_loose_price_in_the_middle_leaves_the_rows_above_it_alone() -> None:
    receipt = parse_rewe_photo(
        "REWE\nEUR\nBUTTER  1,99 B\n0,59 B\nKAESE  4,49 B\nMILCH\nBROT\nSUMME EUR 9,96"
    )
    assert [receipt.stock_price(line) for line in receipt.lines] == [199, None, None, None]


def test_a_loose_total_does_not_make_the_prices_above_it_unsure() -> None:
    receipt = parse_rewe_photo(
        "REWE\nEUR\nBUTTER\nKAESE  4,49 B\nMILCH  0,99 B\n7,47\nSUMME EUR 7,47"
    )
    assert [receipt.stock_price(line) for line in receipt.lines] == [None, 449, 99]


def test_a_confirmed_multiplication_shows_that_the_prices_did_not_shift() -> None:
    receipt = parse_rewe_photo(
        "REWE\nEUR\nBUTTER\nKAESE  4,49 B\nMILCH  3,78 B\n2 Stk x  1,89\n0,99 B\nSUMME EUR 10,26"
    )
    assert receipt.price_note == UnreadPrices(1)
    assert [receipt.stock_price(line) for line in receipt.lines] == [None, 449, 189]


def test_a_loose_price_changes_nothing_when_the_rows_already_add_up() -> None:
    receipt = parse_rewe_photo(
        "REWE\nEUR\nBUTTER  1,99 B\nPFAND\nMILCH  4,49 B\n 0,99 B\nSUMME EUR 6,48"
    )
    assert [receipt.stock_price(line) for line in receipt.lines] == [199, 449]
    assert receipt.price_note is receipt.missing is None


def test_a_loose_total_above_summe_is_not_the_amount_of_the_last_item() -> None:
    receipt = parse_rewe_photo(
        "REWE\nEUR\nBUTTER  0,49 B\nKEKSE  2,58 B\nMILCH\n2 Stk x  1,29\n5,26\nSUMME EUR\n5,26"
    )
    assert [(line.units, line.amount_cents) for line in receipt.lines] == [
        (1, None),
        (1, 49),
        (2, 258),
    ]
    assert receipt.price_note == UnreadPrices(1)
