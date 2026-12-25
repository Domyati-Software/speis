import json
from io import BytesIO
from pathlib import Path

import pytest
from PIL import Image

from speis.receipts.aldi import article_line, parse_aldi, readable_name
from speis.receipts.lines import ItemsMissing, NotAReceipt, ParsedReceipt, ReceiptLine
from speis.receipts.photo import Word, lines, page_lines, text
from speis.receipts.stores import PHOTO_PARSERS, parse_receipt
from tests.stock_helpers import Home

CORPUS = Path(__file__).parent / "receipts" / "corpus"


def test_an_item_that_ocr_missed_is_counted_as_missing() -> None:
    text = "ALDI SÜD\n665935 Schmand LF 24%  0,99 A\n477931 Flammkuchenteig  1,99 A\n3 Artikel"

    assert parse_aldi(text).missing == ItemsMissing(1)


def test_rows_put_a_price_a_few_pixels_off_on_its_name_and_not_on_the_next_line() -> None:
    words = [
        Word("2,49 A", x=900, y=100, height=28),
        Word("317329 Meersalzschinken", x=560, y=104, height=30),
        Word("1,99 A", x=900, y=123, height=28),
        Word("203713 Ital. Salami 100g", x=560, y=126, height=30),
    ]

    assert [text(line) for line in lines(words)] == [
        "317329 Meersalzschinken  2,49 A",
        "203713 Ital. Salami 100g  1,99 A",
    ]


def test_rows_follow_the_slant_of_a_tilted_photo() -> None:
    """The price of the first line sits lower on the photo than the name of the second."""
    words = [
        Word("317329 Meersalzschinken", x=200, y=100, height=30, slope=0.4),
        Word("2,49 A", x=600, y=260, height=30, slope=0.4),
        Word("203713 Ital. Salami 100g", x=200, y=140, height=30, slope=0.4),
        Word("1,99 A", x=600, y=300, height=30, slope=0.4),
    ]

    assert [text(line) for line in lines(words)] == [
        "317329 Meersalzschinken  2,49 A",
        "203713 Ital. Salami 100g  1,99 A",
    ]


# Boxes OCR read off two photos of one curled receipt, whose slant bends within each line.
NAMES_SPLIT_ACROSS_ROWS = [
    Word("1,19 A", x=535, y=312.5, height=35, slope=0.0, width=90),
    Word("Iglo Schlennerf.", x=297, y=336.25, height=37.5, slope=-0.049, width=224),
    Word("5.79 A", x=535.5, y=336.5, height=31, slope=0.0, width=89),
    Word("414874", x=152.75, y=344.25, height=33.5, slope=-0.067, width=104.5),
    Word("ASC Natur", x=374, y=358.5, height=35, slope=0.0, width=130),
    Word("2,99 A", x=536.5, y=362.5, height=35, slope=0.0, width=93),
    Word("Garnelen", x=253.5, y=364.25, height=32.5, slope=-0.065, width=123),
    Word("191940", x=148.25, y=370, height=35, slope=-0.073, width=95.5),
    Word("ger.", x=350, y=386, height=30, slope=0.0, width=78),
    Word("150g", x=406, y=386.5, height=37, slope=0.0, width=68),
    Word("3,39 A", x=537, y=386.5, height=31, slope=0.0, width=88),
    Word("Grana P.", x=255, y=389.25, height=31.5, slope=-0.067, width=134),
    Word("695361", x=149.5, y=396, height=35, slope=-0.051, width=98),
    Word("Fol Epi XXL", x=267.75, y=413, height=34, slope=-0.075, width=159.5),
    Word("654182", x=148.25, y=421.5, height=35, slope=-0.062, width=95.5),
]
WEIGHT_ON_A_ROW_OF_ITS_OWN = [
    Word("1,19 A", x=535, y=312.5, height=35, slope=0.0, width=90),
    Word("Iglo Schlennerf.", x=298, y=336, height=34, slope=-0.055, width=220),
    Word("5.79 A", x=535, y=336.5, height=31, slope=0.0, width=88),
    Word("414874", x=148.75, y=344.5, height=35, slope=-0.062, width=96.5),
    Word("ASC Natur", x=375, y=358.5, height=35, slope=0.0, width=128),
    Word("2,99 A", x=535.75, y=361.75, height=31.5, slope=-0.044, width=90.5),
    Word("Garnelen", x=253, y=364.25, height=32.5, slope=-0.067, width=120),
    Word("191940", x=147.5, y=370.5, height=34, slope=-0.074, width=94),
    Word("ger.", x=345.5, y=386, height=28, slope=0.0, width=67),
    Word("150g", x=406.5, y=386, height=38, slope=0.0, width=67),
    Word("Grana P.", x=255, y=390, height=31, slope=-0.056, width=124),
    Word("695361", x=148.25, y=396, height=33, slope=-0.053, width=95.5),
]


@pytest.mark.parametrize(
    "words",
    [NAMES_SPLIT_ACROSS_ROWS, WEIGHT_ON_A_ROW_OF_ITS_OWN],
    ids=["names-split-across-rows", "weight-on-a-row-of-its-own"],
)
def test_a_name_ocr_split_into_boxes_reads_whole(words: list[Word]) -> None:
    header = Word("ALDI SÜD", x=340, y=250, height=35, width=130)
    page = page_lines([header, *words], 700, cut_top=False, cut_bottom=False)

    names = {line.text: line.name for line in parse_aldi("\n".join(row.text for row in page)).lines}

    assert names["ALDI 191940"] == "GARNELEN ASC NATUR"
    assert names["ALDI 695361"] == "GRANA P. GER. 150G"


@pytest.mark.parametrize(
    ("line", "name"),
    [
        ("695361 Grana P.  ger.  150g  2.99  A", "GRANA P. GER. 150G"),
        ("123456 Cola  0,33L  0,59 A", "COLA 0,33L"),
        ("597349 Bio Hähn.  Brustfil", "BIO HÄHN. BRUSTFIL"),
        ("597349 Bio Hähn.  Brustfil  0A", "BIO HÄHN. BRUSTFIL"),
        ("597349 Bio Hähn.  Brustfil  279 A", "BIO HÄHN. BRUSTFIL"),
        ("695361  Grana P. ger.  150g  339 A", "GRANA P. GER. 150G"),
        ("317329 Meersalzschinken  EUR", "MEERSALZSCHINKEN"),
        ("616398 Bio Kompostbeutel  BB", "BIO KOMPOSTBEUTEL"),
        ("191940  2,99 A", "191940"),
        ("200021 BIO-Kefir  500ml 1,29 A", "BIO-KEFIR 500ML"),
        ("200021 BIO-Kefir 500ml 1,29 A", "BIO-KEFIR 500ML"),
        ("616398 Bio  Kompostbeutel  BB 1,19 B", "BIO KOMPOSTBEUTEL"),
        ("123456 Cola 6x1,25l  8,94 B", "COLA 6X1,25L"),
        ("123456 Cola  6 x 0,33 l  3,98 A", "COLA 6 X 0,33 L"),
        ("123456 0,33  L Cola  0,59 A", "0,33 L COLA"),
        ("734782 Lenor WSP Basis  71  4,45 B", "LENOR WSP BASIS 71"),
        ("123456 Brot  2 x 1,99  3,98 A", "BROT"),
        ("123456 Brot  2  1,99  3,98 A", "BROT"),
        ("123456 Brot  BB  3,98 A", "BROT"),
        ("123456 Brot  80000472  Einweg Pfand  3,98 A", "BROT"),
    ],
    ids=[
        "every-word-apart",
        "volume-is-no-price",
        "price-lost",
        "price-garbled",
        "price-without-comma",
        "size-apart-and-price-garbled",
        "header-of-the-column",
        "tax-letters-of-two-rows",
        "name-lost",
        "price-in-the-last-box",
        "price-in-the-only-box",
        "two-fields-in-one-box",
        "pack-size",
        "pack-size-apart",
        "size-cut-at-its-unit",
        "number-of-the-name-apart",
        "quantity",
        "quantity-without-its-x",
        "tax-letters",
        "deposit",
    ],
)
def test_an_aldi_name_runs_up_to_the_price_column(line: str, name: str) -> None:
    assert [item.name for item in parse_aldi(f"ALDI SÜD\n{line}").lines] == [name]


@pytest.mark.parametrize(
    "end",
    ["S u m m e  4,97", "Summe  4,97", "K-U-N-D-E-N-B-E-L-E-G", "K--N-D-E-N", "Bezahlung VISA", ""],
)
def test_aldi_items_end_at_the_total_the_banner_the_payment_or_the_photo(end: str) -> None:
    text = f"""
    ALDI SÜD
    665935 Schmand LF 24%  0,99 A
    {end}
    477931 Flammkuchenteig  1,99 A
    """
    expected = [ReceiptLine("ALDI 665935", "SCHMAND LF 24%", 1)]
    if not end:
        expected.append(ReceiptLine("ALDI 477931", "FLAMMKUCHENTEIG", 1))

    assert parse_aldi(text).lines == expected


def test_an_aldi_name_that_starts_with_a_size_reads_with_and_without_the_header() -> None:
    line = "123456 0,33 L Cola  0,59 A"
    cola = ReceiptLine("ALDI 123456", "0,33 L COLA", 1)

    assert parse_aldi(f"ALDI SÜD\n{line}").lines == [cola]
    assert parse_aldi(f"{line}\n{line}\n2 Artikel").lines == [cola, cola]
    assert article_line("123456 0,33 L Cola") == (cola.text, cola.name)


@pytest.mark.parametrize(
    "refund",
    [
        "Brot  -1,99BB",
        "Cola 6x1,25l  -8,94 B",
        "Cola  6x1,25l  -8,94 B",
        "0,33  L Cola  -0,59 A",
        "BIO-Kefir  500ml -1,29 A",
    ],
    ids=["two-tax-letters", "pack-size", "pack-size-apart", "size-cut-at-its-unit", "in-the-name"],
)
def test_an_aldi_refund_is_no_purchase(refund: str) -> None:
    text = f"ALDI SÜD\n234567 Milch  1,09 A\n123456 {refund}"

    assert parse_aldi(text).lines == [ReceiptLine("ALDI 234567", "MILCH", 1)]


def test_an_aldi_nord_cancellation_takes_back_a_name_that_both_rows_cut_at_the_first_box() -> None:
    """Rows without an article number are named by their first box, so both are `SCHLAUFEN`."""
    text = """
    ALDI
    2 x 1,99
    SCHLAUFEN  TRAGETASCHE  3,98 D
    SCHLAUFEN  TRAGETASCHE MINUS  3,98- D
    BROT  1,00 C
    """

    assert parse_aldi(text).lines == [ReceiptLine("BROT", "BROT", 1)]


def test_an_aldi_line_whose_name_ocr_lost_is_named_by_its_number() -> None:
    text = "ALDI SÜD\n662480\n598226 Brieffach und Müll  2,79 B\nSumme  2,79\n2 Artikel"

    assert parse_aldi(text) == ParsedReceipt(
        [
            ReceiptLine("ALDI 662480", "662480", 1),
            ReceiptLine("ALDI 598226", "BRIEFFACH UND MÜLL", 1),
        ]
    )


def test_an_aldi_line_without_a_readable_price_is_an_item() -> None:
    text = """
    ALDI SÜD
    665935 Schmand LF 24%  0A
    477931 Flammkuchenteig
    123456 Leergut  -0,25 A
    S u m m e  1,98
    3 Artikel
    """

    assert parse_aldi(text).lines == [
        ReceiptLine("ALDI 665935", "SCHMAND LF 24%", 1),
        ReceiptLine("ALDI 477931", "FLAMMKUCHENTEIG", 1),
    ]
    assert parse_aldi(text).missing is None


def test_an_aldi_receipt_without_a_count_has_nothing_missing() -> None:
    assert parse_aldi("ALDI\n665935 Schmand  0,99 A\nSumme 0,99").missing is None


@pytest.mark.parametrize(
    "text",
    [
        "",
        "665935 Schmand  0,99 A\nSumme 0,99",
        "123456 Widget  12,99\n234567 Gadget  24,99\nSumme  37,98",
        "Rechnungsnummer 1\n665935 Schmand  0,99 A\n477931 Teig  1,99 A",
    ],
)
def test_text_that_is_not_an_aldi_receipt(text: str) -> None:
    with pytest.raises(NotAReceipt):
        parse_aldi(text)


def test_an_aldi_receipt_without_its_header_reads_by_article_numbers_and_tax_letters() -> None:
    text = """
    EUR
    700351 Flexi Korb Eimer  5,99 B
    700351 Flexi Korb Eimer  5,99
    702002 Aufbewahrungsbox  19,99
    123456 Leergut  -0.25 A
    **  Zahlung erfolgt
    """

    assert parse_aldi(text).lines == [
        ReceiptLine("ALDI 700351", "FLEXI KORB EIMER", 1),
        ReceiptLine("ALDI 700351", "FLEXI KORB EIMER", 1),
        ReceiptLine("ALDI 702002", "AUFBEWAHRUNGSBOX", 1),
    ]


def test_rules_that_read_no_product_leave_the_receipt_to_the_next_rules() -> None:
    other = ReceiptLine("BROT", "BROT", 1)
    parsers = {"aldi": parse_aldi, "other": lambda _: ParsedReceipt([other])}

    receipt = parse_receipt("ALDI\nMusterstrasse 1\nSumme  0,00", parsers)

    assert receipt.store == "other"
    assert receipt.lines == [other]


def test_an_aldi_receipt_that_reads_no_product_is_not_a_receipt() -> None:
    with pytest.raises(NotAReceipt):
        parse_receipt("ALDI SÜD\nMusterstrasse 1\nSumme  0,00", {"aldi": parse_aldi})


def test_an_aldi_nord_receipt_without_article_numbers_reads_names_counts_and_weights() -> None:
    """Until 2020 Aldi Nord printed no article numbers and tax letters C and D. A count line
    stands above its item, the weight under a weighed item, which is 1."""
    text = """
    ALDI
    Musterstrasse 1
    UNSERE ÖFFNUNGSZEITEN
    MO.-SA. 8.00 UHR - 20.00 UHR
    12 x  1,09
    MANDEL-/KOKOSNUSSDRINK  13,08  D
    MANDARINEN  1,45  C
    BANANEN LOSE  C
    kg  EURO/kg  EURO
    1,422  0,99  1,41
    0,20  C
    SCHLAUFEN TRAGETASCHE  0,20 D
    DESIGN-DRAHTKÖRBE  39,99 D
    DESIGN-DRAHTKÖRBE  MINUS  39,99- D
    MANDARINEN  1.45 C
    PFANDRÜCKGABE  -0,25 D
    BANANEN LOSE
    kg  C
    FURO/kg  FURO
    WRAPS
    SUMME  20,00
    """

    assert parse_aldi(text) == ParsedReceipt(
        [
            ReceiptLine("MANDEL-/KOKOSNUSSDRINK", "MANDEL-/KOKOSNUSSDRINK", 12),
            ReceiptLine("MANDARINEN", "MANDARINEN", 1),
            ReceiptLine("BANANEN LOSE", "BANANEN LOSE", 1),
            ReceiptLine("SCHLAUFEN TRAGETASCHE", "SCHLAUFEN TRAGETASCHE", 1),
            ReceiptLine("MANDARINEN", "MANDARINEN", 1),
            ReceiptLine("BANANEN LOSE", "BANANEN LOSE", 1),
            ReceiptLine("WRAPS", "WRAPS", 1),
        ]
    )


def test_an_aldi_nord_photo_cut_above_its_header_reads_by_its_layout() -> None:
    """Without `ALDI` the signs are Aldi Nord's own: item lines with tax letters C and D, and
    its weight block. OCR garbled one count, which the amount over the price gives instead."""
    text = """
    UNSERE ÖFFNUNGSZEITEN
    MO.-SA. 8.00 UHR - 20.00 UHR
    12 x  1,09
    13,08  D
    MANDEL-/KOKOSNUSSDRINK
    MANDARINEN  1,45  C
    ee x  0,59
    RADIESCHEN  2,36  C
    BANANEN LOSE  C
    kg  EURO/kg  EURO
    1,422  0,99  1,41
    ZUGBANDSÄCKE  2,59  D
    KG  1,99  C
    """

    receipt = parse_receipt(text, PHOTO_PARSERS)

    assert receipt.store == "aldi"
    assert receipt.lines == [
        ReceiptLine("MANDEL-/KOKOSNUSSDRINK", "MANDEL-/KOKOSNUSSDRINK", 12),
        ReceiptLine("MANDARINEN", "MANDARINEN", 1),
        ReceiptLine("RADIESCHEN", "RADIESCHEN", 4),
        ReceiptLine("BANANEN LOSE", "BANANEN LOSE", 1),
        ReceiptLine("ZUGBANDSÄCKE", "ZUGBANDSÄCKE", 1),
    ]


@pytest.mark.parametrize(
    "text",
    [
        "BANANE  2,08 B\n1,614 kg x  1,29 EUR/kg\nMILCH  1,19 B\nBROT  2,49 B\nSUMME  EUR  5,76",
        "Bananen  1,14 A\n0,760 kg x  1,50 EUR/kg\nMilch  1,19 A\n2 x 0,79\nBrot  1,58 A\n"
        "zu zahlen  3,91",
        "MBK BROETCHEN 0,55 € x 4  2,20 A\nBIO KAI.5-KORNBROT  5,05 A\nPosten: 2\nSUMME  €  7,25",
        "Joghurt 150g  0,98 B\n2 x 0,49\nBananen  1,14 B\n0,760 kg x  1,50 EUR/kg\n"
        "SUMME [3]  2,12\n-K-U-N-D-E-N-B-E-L-E-G-",
        "MANDARINEN  1,45  C\nBAUMKUCHEN  2,59  C\nZUGBANDSÄCKE  2,59  D\nSumme  6,63",
    ],
    ids=["rewe", "lidl", "edeka", "netto", "tax-letters-alone"],
)
def test_a_photo_without_aldis_header_or_its_signs_is_not_an_aldi_receipt(text: str) -> None:
    with pytest.raises(NotAReceipt):
        parse_aldi(text)


def test_an_aldi_receipt_with_tax_letters_a_and_b_but_no_article_numbers_is_not_read() -> None:
    with pytest.raises(NotAReceipt):
        parse_receipt(
            "ALDI SÜD\nSchmand LF 24%  0,99 A\nFlammkuchenteig  1,99 A\nSumme  2,98",
            {"aldi": parse_aldi},
        )


def test_an_aldi_sued_receipt_with_short_article_numbers_keys_them_as_the_long_ones() -> None:
    text = """
    ALDI SÜD
    Musterstrasse 1
    12345 Musterstadt
    EUR
    46200 Eifeler  0,69 A
    5001 Eier aus Bodenhaltung  1,19 A
    6019  Speisequark Magerstufe  0,69 A
    5001 Eier aus Bodenhaltung  1,19 A
    Summe  3,76
    5 Artikel
    """

    assert parse_aldi(text) == ParsedReceipt(
        [
            ReceiptLine("ALDI 46200", "EIFELER", 1),
            ReceiptLine("ALDI 5001", "EIER AUS BODENHALTUNG", 1),
            ReceiptLine("ALDI 6019", "SPEISEQUARK MAGERSTUFE", 1),
            ReceiptLine("ALDI 5001", "EIER AUS BODENHALTUNG", 1),
        ],
        missing=ItemsMissing(1),
    )


@pytest.mark.parametrize(
    ("printed", "key", "name"),
    [
        ("5001 Eier aus Bodenhaltung", "ALDI 5001", "EIER AUS BODENHALTUNG"),
        ("46200 Eifeler", "ALDI 46200", "EIFELER"),
        ("665935 Schmand LF 24%", "ALDI 665935", "SCHMAND LF 24%"),
        ("BANANEN LOSE", "BANANEN LOSE", "BANANEN LOSE"),
    ],
)
def test_a_model_line_is_keyed_and_named_as_the_parser_keys_it(
    printed: str, key: str, name: str
) -> None:
    assert article_line(printed) == (key, name)
    assert readable_name(key, name) == name


@pytest.mark.parametrize("key", ["ALDI 5001", "ALDI 46200", "ALDI 665935"])
def test_an_aldi_line_named_only_by_its_number_has_no_readable_name(key: str) -> None:
    assert readable_name(key, None) is None
    assert readable_name(key, key.removeprefix("ALDI ")) is None


@pytest.mark.ocr
async def test_a_photo_of_an_aldi_receipt_upside_down_lists_its_items(anna: Home) -> None:
    """Runs the real OCR twice: upside down, and again turned upright, which reads better."""
    out = BytesIO()
    Image.open(CORPUS / "aldi-sued" / "1.jpg").rotate(180).save(out, "JPEG", quality=92)
    upright = json.loads((CORPUS / "aldi-sued" / "expected.json").read_text())["rows"]

    response = await anna.read_receipt_photo(out.getvalue())

    assert response.status_code == 200, response.text
    items = response.json()["items"]
    assert [(item["text"], item["units"]) for item in items] == [
        (row["text"], row["units"]) for row in upright
    ]
