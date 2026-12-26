from pathlib import Path

import pytest

from speis.foods.catalog import built_in_food_id
from speis.receipts import routes
from speis.receipts.edeka import parse_edeka, parse_edeka_kassenbon, parse_edeka_print
from speis.receipts.lines import (
    AmountMissing,
    NotAReceipt,
    PriceMismatch,
    ReceiptLine,
    UnreadPrices,
)
from speis.receipts.photo import PhotoLine, Word, page_lines, stitch
from speis.receipts.stores import PARSERS, PHOTO_PARSERS, parse_receipt
from tests.stock_helpers import MILK, Home, command, text_pdf

CORPUS = Path(__file__).parent / "receipts" / "corpus"


def word(text: str, y: float) -> Word:
    return Word(text, x=100, y=y, height=40)


def test_lines_cut_where_screenshots_meet_are_dropped() -> None:
    """The name stays clear of the top edge, but its price touches it, so the whole line goes."""
    words = [
        word("GUTER HAEHN BRUST", y=26),
        Word("2,99€", x=900, y=20, height=40),
        word("AEPFEL  2,99€", y=500),
        word("MINI ROMANASALAT", y=985),
    ]

    assert [line.text for line in page_lines(words, 1000, cut_top=True, cut_bottom=True)] == [
        "AEPFEL  2,99€"
    ]
    assert [line.text for line in page_lines(words, 1000, cut_top=False, cut_bottom=False)] == [
        "GUTER HAEHN BRUST  2,99€",
        "AEPFEL  2,99€",
        "MINI ROMANASALAT",
    ]


def test_screenshots_stitch_at_the_lines_they_share() -> None:
    first = [
        PhotoLine(s, []) for s in ("Einkauf vom 08.10.2026", "AEPFEL  2,99€", "HERZ.MANGOS  2,99€")
    ]
    second = [PhotoLine(s, []) for s in ("HERZ.MANGOS  2,99€", "MINI ROMANASALAT  0,66€")]

    assert [line.text for line in stitch([first, second, [PhotoLine("Summe  6,64 €", [])]])] == [
        "Einkauf vom 08.10.2026",
        "AEPFEL  2,99€",
        "HERZ.MANGOS  2,99€",
        "MINI ROMANASALAT  0,66€",
        "Summe  6,64 €",
    ]


def test_an_item_bought_twice_across_a_seam_keeps_both_lines() -> None:
    first = [PhotoLine(s, []) for s in ("AEPFEL  2,99€", "MINUSL SAHNE Z.K.  1,59€")]
    second = [
        PhotoLine(s, [])
        for s in ("MINUSL SAHNE Z.K.  1,59€", "MINUSL SAHNE Z.K.  1,59€", "BUND-ZWIEBELN  0,99€")
    ]

    assert [line.text for line in stitch([first, second])] == [
        "AEPFEL  2,99€",
        "MINUSL SAHNE Z.K.  1,59€",
        "MINUSL SAHNE Z.K.  1,59€",
        "BUND-ZWIEBELN  0,99€",
    ]


def test_a_negative_line_cancels_the_weighed_goods_it_names() -> None:
    text = """
    Einkauf vom 08.10.2026, 19:05 Uhr
    EDEKA
    Eschollbrücker Straße 44, 64295 Darmstadt
    HOHES C MULTI 1L  2,89€
    Pfand  0,25€
    DE CEC.CAPELLINI  1,29€
    App Preis / Rabatt  -0,18€
    FRISCHFLEISCH ERM.  8,43€
    DE CEC.CAPELLINI  1,29€
    FRISCHFLEISCH ERM.  -8,43€
    HACK RIND ZU GAREN  8,43€
    LEERGUT EINW.ALLG.  -0,25€
    Summe  13,72 €
    SALAKIS LEICHT  3,99€
    """

    receipt = parse_receipt(text, PHOTO_PARSERS)

    assert receipt.lines == [
        ReceiptLine("HOHES C MULTI 1L", "HOHES C MULTI 1L", 1, 289),
        ReceiptLine("DE CEC.CAPELLINI", "DE CEC.CAPELLINI", 2, 129),
        ReceiptLine("HACK RIND ZU GAREN", "HACK RIND ZU GAREN", 1, 843),
    ]
    assert receipt.missing is None


def test_a_total_above_the_amounts_read_names_what_is_missing() -> None:
    text = "Einkauf vom 10.02.2026\nG&G THUNFISCHFILET  1,29€\nLEGO 11508  12,99€\nSumme  15,57 €"

    assert parse_edeka(text).missing == AmountMissing(129)


def test_an_edeka_pdf_line_with_a_glued_amount_or_any_tax_code_is_an_item() -> None:
    text = """
    EDEKA Center
    EUR
    VOLLMILCH 3,8% LANGE HALTBAR1,19
    HEINZ TOMA.KETCHUP 1,99 AW
    PFAND 0,25*B
    BIO AEPFEL 3,99 A
    KAESE ERM. 3,34 B
    KAESE ERM. -3,34 B
    BIO AEPFEL 3,99 A
    ----------Posten: 7
    Summe 11,41
    """

    receipt = parse_receipt(text, PARSERS)

    assert receipt.lines == [
        ReceiptLine("VOLLMILCH 3,8% LANGE HALTBAR", "VOLLMILCH 3,8% LANGE HALTBAR", 1, 119),
        ReceiptLine("HEINZ TOMA.KETCHUP", "HEINZ TOMA.KETCHUP", 1, 199),
        ReceiptLine("BIO AEPFEL", "BIO AEPFEL", 2, 399),
    ]
    assert receipt.missing is None


def test_a_paper_edeka_receipt_reads_its_counts_even_one_that_ocr_dropped() -> None:
    text = """
    EDEKA
    E-Center Patschull
    EUR
    DALLM.ROESTKA 7,99 € x 10  79,90 AW
    MBK BROETCHEN 0,55 € X  2,20 A
    DALLM.PRODOMO  7,99 AW
    Coupon: 10002078
    Posten: 15
    SUMME  €  90,09
    """

    receipt = parse_receipt(text, PHOTO_PARSERS)

    assert receipt.lines == [
        ReceiptLine("DALLM.ROESTKA", "DALLM.ROESTKA", 10, 799),
        ReceiptLine("MBK BROETCHEN", "MBK BROETCHEN", 4, 55),
        ReceiptLine("DALLM.PRODOMO", "DALLM.PRODOMO", 1, 799),
    ]
    assert receipt.missing is None


@pytest.mark.parametrize(
    ("item", "count"),
    [
        ("MBK BROETCHEN 0,00 € X  2,20 A", 1),
        ("MBK BROETCHEN 0,55 € X  2,21 A", 1),
        ("MBK BROETCHEN 0,55 € X42,20 A", 4),
    ],
)
def test_a_misread_price_gives_no_count_but_a_glued_count_still_reads(
    item: str, count: int
) -> None:
    text = f"EUR\n{item}\nPosten: 1\nSUMME€ 2,20"

    assert parse_receipt(text, PHOTO_PARSERS).lines[0].units == count


@pytest.mark.parametrize(
    ("item", "units", "price"),
    [
        # OCR lost the `x`, and the count times the price makes the amount.
        ("NUDELN 1,35 €2  2,70 A", 2, 135),
        # A bare number that does not make the amount is no count, and the price beside it
        # is no longer to be trusted either.
        ("NUDELN 1,36 €2  2,70 A", 1, 270),
        ("NUDELN 1,35 €3  2,70 A", 1, 270),
        ("NUDELN 0,00 €7  0,00 A", 1, None),
        # Lost with its count, the amount over the price still gives it, read whole.
        ("NUDELN 6,15 € 18,45 A", 3, 615),
    ],
)
def test_a_count_whose_x_ocr_lost_reads_when_the_amount_proves_it(
    item: str, units: int, price: int
) -> None:
    text = f"EUR\n{item}\nPosten: {units}\nSUMME€ {item.split()[-2]}"

    line = parse_receipt(text, PHOTO_PARSERS).lines[0]

    assert (line.name, line.units, line.unit_price_cents) == ("NUDELN", units, price)


def test_an_amount_ocr_tore_apart_is_left_out_of_the_name() -> None:
    text = """
    EUR
    BUTTERKEKSE  3189 A
    ROTE BETE  3 18 A
    KRAEUTERBUTTER  3,
    TEELICHTER 5278
    COLA 0,5
    MINERALWASSER 1,5  3189 A
    EISTEE 0,5  3 18 A
    SALZSTANGEN  1  37  A
    HAFERDRINK  59 B
    SPUELMITTEL  4, A
    BIRNEN  1,89 A
    Posten: 11
    SUMME  €  13,24
    """

    receipt = parse_receipt(text, PHOTO_PARSERS)

    assert [line.name for line in receipt.lines] == [
        "BUTTERKEKSE",
        "ROTE BETE",
        "KRAEUTERBUTTER",
        "TEELICHTER",
        "COLA 0,5",
        "MINERALWASSER 1,5",
        "EISTEE 0,5",
        "SALZSTANGEN",
        "HAFERDRINK",
        "SPUELMITTEL",
        "BIRNEN",
    ]


def test_app_screenshots_read_a_price_and_count_as_part_of_the_name() -> None:
    text = "Einkauf vom 08.10.2026\nSTICKERPACK 1,99 € X 3  5,97€\nSumme  5,97 €"

    assert parse_edeka(text).lines == [
        ReceiptLine("STICKERPACK 1,99 € X 3", "STICKERPACK 1,99 € X 3", 1, 597)
    ]


@pytest.mark.parametrize(
    "text", ["", "EUR\nBIO AEPFEL 3,99 A\nSumme 3,99", "EUR\nBIO AEPFEL 3,99 A\n----Posten: 1"]
)
def test_text_without_a_count_and_a_total_is_not_a_printed_edeka_receipt(text: str) -> None:
    with pytest.raises(NotAReceipt):
        parse_edeka_print(text)


def test_app_screenshots_without_header_read_as_edeka() -> None:
    text = """
    GUTFR.HAEHN.BRUST  1,86€
    HERZ.MANGOS  2,99€
    Summe  4,85 €
    """

    receipt = parse_receipt(text, PHOTO_PARSERS)

    assert receipt.store == "edeka"
    assert receipt.lines == [
        ReceiptLine("GUTFR.HAEHN.BRUST", "GUTFR.HAEHN.BRUST", 1, 186),
        ReceiptLine("HERZ.MANGOS", "HERZ.MANGOS", 1, 299),
    ]


def test_paper_edeka_photo_without_eur_header_reads_as_edeka() -> None:
    text = """
    BIO KAI.5-KORNBROT  5,05 A
    MBK BROETCHEN 0,55 € X  2,20 A
    Posten: 5
    SUMME  €  7,25
    """

    receipt = parse_receipt(text, PHOTO_PARSERS)

    assert receipt.store == "edeka"
    assert receipt.lines == [
        ReceiptLine("BIO KAI.5-KORNBROT", "BIO KAI.5-KORNBROT", 1, 505),
        ReceiptLine("MBK BROETCHEN", "MBK BROETCHEN", 4, 55),
    ]


def test_tilted_paper_edeka_photo_pairs_downward_shifted_amounts_and_decimal_dots() -> None:
    text = """
    EDEKA
    EUR
    VOLLMILCH 1.15 € x  3,45 A
    BUTTERKEKSE  3
    ROTE ZWIEBELN  2,19 A
    KRAEUTERBUTTER  1,49 A
    1,25€x  2  2,50 AW
    BIRNEN  1.89 A
    Posten: 8
    SUMME  €  11,52
    """

    receipt = parse_receipt(text, PHOTO_PARSERS)

    assert receipt.store == "edeka"
    assert receipt.missing is None
    assert receipt.lines == [
        ReceiptLine("VOLLMILCH", "VOLLMILCH", 3, 115),
        ReceiptLine("BUTTERKEKSE", "BUTTERKEKSE", 1, 219),
        ReceiptLine("ROTE ZWIEBELN", "ROTE ZWIEBELN", 1, 149),
        ReceiptLine("KRAEUTERBUTTER", "KRAEUTERBUTTER", 2, 125),
        ReceiptLine("BIRNEN", "BIRNEN", 1, 189),
    ]


def test_tilted_paper_edeka_photo_without_posten_pairs_upward_shifted_amounts() -> None:
    text = """
    EDEKA
    EUR
    0,35 B
    PAPIERTUETE  1,98 8
    APFELSCHORLE  0,99 € X  2  0,50*8
    Pfand  0,25 € x  2  1,79 A
    ORANGEN
    0,500 kg \u00d7  3.58 €/kg  2,49 A
    DINKELMEHL  1.29 A
    HAFERFLOCKEN
    SUMME  €  8,40
    """

    receipt = parse_receipt(text, PHOTO_PARSERS)

    assert receipt.store == "edeka"
    assert receipt.missing is None
    assert receipt.lines == [
        ReceiptLine("PAPIERTUETE", "PAPIERTUETE", 1, 35),
        ReceiptLine("APFELSCHORLE", "APFELSCHORLE", 2, 99),
        ReceiptLine("ORANGEN", "ORANGEN", 1, 179),
        ReceiptLine("DINKELMEHL", "DINKELMEHL", 1, 249),
        ReceiptLine("HAFERFLOCKEN", "HAFERFLOCKEN", 1, 129),
    ]


def test_a_count_line_keeps_the_amount_its_count_proves_when_amounts_pair_in_order() -> None:
    text = "EDEKA\nEUR\n1,50 A\nNUDELN 1,35 €2  2,70 A\nBROT\n----------Posten: 3\nSUMME  €  4,20"

    receipt = parse_receipt(text, PHOTO_PARSERS)

    assert [(line.name, line.units, line.unit_price_cents) for line in receipt.lines] == [
        ("NUDELN", 2, 135),
        ("BROT", 1, None),
    ]


@pytest.mark.parametrize(
    "item",
    [
        # A weight at the start of a name is no weight line.
        "0,5 KG XYLIT",
        # A year, a size, a count or a type is no amount OCR tore apart.
        "RIESLING 2018",
        "COLA 0,5",
        "EIER 10",
        "MEHL TYPE 405",
        "KAFFEEPADS 18 ST",
    ],
)
def test_a_name_keeps_its_weight_or_year(item: str) -> None:
    text = f"EDEKA\nEUR\nMILCH  1,19 A\n{item}\n----------Posten: 2\nSUMME  €  4,18"

    assert [line.name for line in parse_receipt(text, PHOTO_PARSERS).lines] == ["MILCH", item]


def test_a_stray_digit_before_the_tax_code_is_no_part_of_the_name() -> None:
    text = "EDEKA\nEUR\nMILCH  1,19 A\nNUDELN  3,15  7A\n----------Posten: 2\nSUMME  €  4,34"

    receipt = parse_receipt(text, PHOTO_PARSERS)

    assert receipt.missing is None
    assert receipt.lines == [
        ReceiptLine("MILCH", "MILCH", 1, 119),
        ReceiptLine("NUDELN", "NUDELN", 1, 315),
    ]


@pytest.mark.parametrize(
    "items",
    [
        # OCR put the price per kilo on the name line and left the weight alone.
        "QUARK  0,85 A\nPASTINAKEN  3,80 €/kg  0,42 A\n0,110 kg x\nLAUCH  1,05 AW",
        # The amount column slipped a line up as well: the weight line holds the next amount.
        "QUARK  0,85 A\n0,42 A\nPASTINAKEN  3,80 €/kg\n0,110 kg x  1,05 AW\nLAUCH",
    ],
)
def test_a_weight_line_without_its_price_per_kilo_is_no_item(items: str) -> None:
    text = f"EDEKA\nEUR\n{items}\n----------Posten: 3\nSUMME  €  2,32"

    receipt = parse_receipt(text, PHOTO_PARSERS)

    assert receipt.store == "edeka"
    assert receipt.missing is None
    assert receipt.lines == [
        ReceiptLine("QUARK", "QUARK", 1, 85),
        ReceiptLine("PASTINAKEN", "PASTINAKEN", 1, 42),
        ReceiptLine("LAUCH", "LAUCH", 1, 105),
    ]


@pytest.mark.parametrize(
    "text",
    [
        "Online-Ticket\nFlexpreis  16,90 €\nSumme  16,90 €",
        "Speisekarte\nSchnitzel  14,50 €\nSalat  8,90 €",
        "Rechnungsnummer DE-1\nKabel  9,99€\nHülle  14,99€\nSumme  24,98 €",
        "MwSt.  19,00€\nKabel  9,99€\nSumme  28,99 €",
    ],
)
def test_non_edeka_text_without_header_is_not_an_edeka_photo(text: str) -> None:
    with pytest.raises(NotAReceipt):
        parse_receipt(text, {"edeka": PHOTO_PARSERS["edeka"]})


def test_a_paper_kassenbon_reads_its_items_against_the_subtotal_not_the_deposit_return() -> None:
    text = """
    EDEKA MUSTERMANN
    MUSTERSTRASSE 1, 12345 MUSTERSTADT
    ***  KASSENBON  ***
    KASSE 2 14/02/2016 - 11:57
    K-BIO Basis-Müsli  4,99
    JACOBS Kaffeepads  9.99
    BEBE Reinigungstücher  1,99
    ZWISCHENSUME  16,97
    PFANDRUECK.  1,37
    ZU ZAHLEN  15,60
    BAR  20,00
    RUECKGELD  4,40
    """

    receipt = parse_receipt(text, PHOTO_PARSERS)

    assert receipt.store == "edeka"
    assert receipt.lines == [
        ReceiptLine("K-BIO BASIS-MÜSLI", "K-BIO BASIS-MÜSLI", 1, 499),
        ReceiptLine("JACOBS KAFFEEPADS", "JACOBS KAFFEEPADS", 1, 999),
        ReceiptLine("BEBE REINIGUNGSTÜCHER", "BEBE REINIGUNGSTÜCHER", 1, 199),
    ]
    assert receipt.missing is None
    assert receipt.total_cents == 1560


def test_a_kassenbon_whose_amounts_slid_down_pairs_them_in_order() -> None:
    """OCR reads the amount column apart from the names: the amounts land a line or two
    below their names, and the subtotal's above `ZWISCHENSUME`. The brand alone on a line is
    the start of the name under it."""
    text = """
    EDEKA MUSTERMANN
    MUSTERSTRASSE 1, 12345 MUSTERSTADT
    ***
    KASSENBON
    SENSODYNE
    Mundspülung Cool & Fresh  3,99
    1,29
    SILIT Wok-Pfanne  1.49
    MOVENPICK Eis
    6,77
    ZWISCHENSUME  0.44
    PFANDRUECK.
    6,33
    ZU ZAHLEN  7,00
    """

    receipt = parse_receipt(text, PHOTO_PARSERS)

    assert receipt.lines == [
        ReceiptLine(
            "SENSODYNE MUNDSPÜLUNG COOL & FRESH", "SENSODYNE MUNDSPÜLUNG COOL & FRESH", 1, 399
        ),
        ReceiptLine("SILIT WOK-PFANNE", "SILIT WOK-PFANNE", 1, 129),
        ReceiptLine("MOVENPICK EIS", "MOVENPICK EIS", 1, 149),
    ]
    assert receipt.missing is None
    assert receipt.total_cents == 633


def test_a_kassenbon_name_without_an_amount_is_an_item_without_a_price() -> None:
    text = """
    EDEKA MUSTERMANN
    *** KASSENBON ***
    KASSE 2 16/02/2020 - 16:55
    Sennenkäse  1.39
    MONDAMIN Teig-Mix
    K-TO GO Sushi-Box Tokyo  0,99
    ZWISCHENSUMME  2,38
    PFANDRUECK.  0,66
    ZU ZAHLEN  1,72
    """

    receipt = parse_receipt(text, PHOTO_PARSERS)

    assert receipt.lines == [
        ReceiptLine("SENNENKÄSE", "SENNENKÄSE", 1, 139),
        ReceiptLine("MONDAMIN TEIG-MIX", "MONDAMIN TEIG-MIX", 1, None),
        ReceiptLine("K-TO GO SUSHI-BOX TOKYO", "K-TO GO SUSHI-BOX TOKYO", 1, 99),
    ]
    assert receipt.missing is None


def test_a_kassenbon_with_an_unread_price_does_not_claim_a_missing_item() -> None:
    text = "EDEKA\n*** KASSENBON ***\nSennenkäse  1,39\nSENSODYNE\nZWISCHENSUMME  2,87"

    receipt = parse_receipt(text, PHOTO_PARSERS)

    assert [line.name for line in receipt.lines] == ["SENNENKÄSE", "SENSODYNE"]
    assert receipt.missing is None
    assert receipt.price_note == UnreadPrices(1)


@pytest.mark.parametrize(
    "text",
    [
        "*** KASSENBON ***\nSennenkäse  1,39\nZWISCHENSUMME  1,39",
        "EDEKA\nSennenkäse  1,39\nZWISCHENSUMME  1,39",
        "EDEKA\n*** KASSENBON ***\nSennenkäse  1,39\nSUMME  1,39",
        "EDEKA\n*** KASSENBON ***\nZWISCHENSUMME  1,00",
    ],
)
def test_text_without_edeka_kassenbon_and_subtotal_is_no_kassenbon(text: str) -> None:
    with pytest.raises(NotAReceipt):
        parse_edeka_kassenbon(text)


async def test_more_images_than_a_receipt_has_screenshots(anna: Home) -> None:
    image = (CORPUS / "edeka-b" / "3.jpg").read_bytes()

    response = await anna.read_receipt_photo(*[image] * (routes.MAX_IMAGES + 1))

    assert response.status_code == 413
    assert response.json()["detail"] == "receipt_too_large"


async def test_a_category_line_never_takes_a_food_linked_before(anna: Home) -> None:
    """Even a link stored for its printed text, as an older Speis made, is not used."""
    await anna.send(command("link_receipt_text", text="BELEG WURST/SCHINKEN", food_id=MILK))
    pdf = text_pdf(
        "EDEKA Center",
        "EUR",
        "Beleg Wurst/Schinken BED / PREPACK1,44",
        "Beleg Theke BED / PREPACK2,00",
        "BIO AEPFEL 3,99 A",
        "----------Posten: 3",
        "Summe 7,43",
    )

    receipt = (await anna.read_receipt(pdf)).json()

    assert receipt["items"][0] == {
        "text": None,
        "name": "BELEG WURST/SCHINKEN",
        "units": 1,
        "match": {
            "type": "suggested",
            "food_ids": [str(built_in_food_id("deli_meat"))],
            "product": None,
        },
        "unit_price_cents": 144,
        "line_price_cents": 144,
    }
    assert receipt["items"][1]["text"] is None
    assert receipt["items"][1]["match"] == {"type": "unknown", "product": None}
    assert receipt["missing"] is None


def test_an_edeka_paper_photo_with_a_lost_price_still_knows_its_total() -> None:
    receipt = parse_receipt(
        "EDEKA\nEUR\nMilch  1,29 B\nBrot\nPosten: 2\nSUMME  €  3,28", PHOTO_PARSERS
    )
    assert receipt.total_cents == 328
    assert receipt.missing is None
    assert receipt.price_note == UnreadPrices(1)


def test_crushed_counts_are_recovered_only_from_the_amounts() -> None:
    receipt = parse_receipt(
        """EDEKA
        EUR
        TESTKEKS  0,35 € x  2510  1,75 A
        TESTKEKS  0,35 € x  3,50 A
        TESTBROT  1,29 € x  2  2,58 A
        TESTSAFT  0,79 € x  2510  1,45 B
        TESTOBST
        TESTREIS  0,01 € x  2510  25,10 A
        Posten: 20
        SUMME  €  36,57""",
        PHOTO_PARSERS,
    )
    assert [(line.units, line.amount_cents) for line in receipt.lines] == [
        (15, 525),
        (2, 258),
        (1, 145),
        (1, None),
        (1, 2510),
    ]
    assert receipt.price_note == UnreadPrices(1)
    assert receipt.missing is None


KASSENBON = "EDEKA MUSTERMANN\n*** KASSENBON ***\n{}\nZWISCHENSUMME  {}\nZU ZAHLEN  {}"
PAPER = "EDEKA Mustermann\nEUR\n{}\nPosten: 4\nSUMME € {}"


@pytest.mark.parametrize("layout", [KASSENBON, PAPER], ids=["kassenbon", "paper"])
@pytest.mark.parametrize(
    ("rows", "note", "prices"),
    [
        (
            "Sennenkäse\nTeig-Mix  1,39{0}\nSushi-Box  2,49{0}\n0,99{0}\nVollmilch",
            PriceMismatch(),
            [None] * 4,
        ),
        (
            "Sennenkäse  1,39{0}\nTeig-Mix\nSushi-Box  0,99{0}\nVollmilch  1,29{0}",
            UnreadPrices(1),
            [139, None, 99, 129],
        ),
    ],
    ids=["the column shifted", "one price is unread"],
)
def test_an_unread_price_keeps_the_others_unless_a_price_stands_on_no_line(
    layout: str, rows: str, note: PriceMismatch | UnreadPrices, prices: list[int | None]
) -> None:
    tax = " B" if layout is PAPER else ""
    receipt = parse_receipt(layout.format(rows.format(tax), "6,16", "6,16"), PHOTO_PARSERS)
    assert receipt.price_note == note
    assert [receipt.stock_price(line) for line in receipt.lines] == prices


def test_unread_prices_are_compared_with_the_subtotal_before_the_deposit_return() -> None:
    """2,99 is more than the 2,00 to pay but not more than the subtotal."""
    receipt = parse_receipt(
        KASSENBON.format("Sennenkäse  2,99\nTeig-Mix", "4,00", "2,00").replace(
            "ZU ZAHLEN", "LEERGUT  -2,00\nZU ZAHLEN"
        ),
        PHOTO_PARSERS,
    )
    assert receipt.total_cents == 200
    assert receipt.price_note == UnreadPrices(1)


@pytest.mark.parametrize(
    "detail", ["0,512 kg x 3,99 €/kg  2,04 B", "0,51 € x 4  2,04 B"], ids=["weight", "count"]
)
def test_an_amount_on_the_line_under_its_item_is_no_sign_of_a_shift(detail: str) -> None:
    receipt = parse_receipt(
        PAPER.format(f"Sennenkäse  1,39 B\nBananen\n{detail}\nTeig-Mix\nSushi-Box  0,99 B", "6,91"),
        PHOTO_PARSERS,
    )
    prices = {line.name: receipt.stock_price(line) for line in receipt.lines}
    assert (prices["SENNENKÄSE"], prices["SUSHI-BOX"]) == (139, 99)
    assert isinstance(receipt.price_note, UnreadPrices)
