import json
import time
from io import BytesIO
from pathlib import Path

import anyio
import pytest
from PIL import Image

from speis.receipts import routes
from speis.receipts.aldi import article_line, parse_aldi, readable_name
from speis.receipts.lines import ItemsMissing, NotAReceipt, ParsedReceipt, ReceiptLine
from speis.receipts.photo import Word, lines, text
from speis.receipts.stores import PHOTO_PARSERS, parse_receipt
from tests.conftest import MakeUser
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


def png(width: int, height: int) -> bytes:
    """A blank black and white PNG: small as a file however many pixels it has."""
    out = BytesIO()
    Image.new("1", (width, height), 1).save(out, "PNG")
    return out.getvalue()


@pytest.fixture
async def anna(make_user: MakeUser) -> Home:
    return await Home.of(await make_user("Anna"))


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


@pytest.mark.parametrize(
    ("content", "detail"),
    [(b"%PDF-1.4 not a photo", "not_an_image"), (png(200, 100), "unsupported_receipt")],
    ids=["pdf", "blank"],
)
async def test_an_upload_that_is_not_a_receipt_photo(
    anna: Home, content: bytes, detail: str
) -> None:
    response = await anna.read_receipt_photo(content)

    assert response.status_code == 422
    assert response.json()["detail"] == detail


@pytest.mark.parametrize(
    "content",
    [b"0" * (routes.MAX_PHOTO_BYTES + 1), png(8000, 7000), png(15000, 15000)],
    ids=["bytes", "pixels", "decompression-bomb"],
)
async def test_a_photo_too_large_for_a_receipt(anna: Home, content: bytes) -> None:
    response = await anna.read_receipt_photo(content)

    assert response.status_code == 413
    if len(content) <= routes.MAX_PHOTO_BYTES:
        assert response.json()["detail"] == "receipt_too_large"


@pytest.mark.parametrize(
    ("content", "status", "detail"),
    [
        (b"not a photo", 422, "not_an_image"),
        (png(8000, 7000), 413, "receipt_too_large"),
    ],
    ids=["not-an-image", "pixels"],
)
async def test_an_upload_that_ocr_cannot_read_does_not_wait_for_ocr(
    anna: Home, content: bytes, status: int, detail: str
) -> None:
    async with routes.OCR_LIMITER:
        with anyio.fail_after(2):
            response = await anna.read_receipt_photo(content)

    assert response.status_code == status
    assert response.json()["detail"] == detail


@pytest.mark.worker_process
async def test_a_photo_that_takes_too_long_to_read_is_too_large(
    anna: Home, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(routes, "OCR_SECONDS", 0.2)

    started = time.monotonic()
    response = await anna.read_receipt_photo((CORPUS / "aldi-sued" / "1.jpg").read_bytes())

    assert response.status_code == 413
    assert response.json()["detail"] == "receipt_too_large"
    assert time.monotonic() - started < 2
