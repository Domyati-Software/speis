"""Boxes of one name that a tilt took apart, and the pages where no box may change its row."""

import pytest

from speis.receipts.lines import ReceiptLine
from speis.receipts.photo import Word, page_lines
from speis.receipts.stores import PHOTO_PARSERS, parse_receipt


@pytest.mark.parametrize(
    ("words", "rows"),
    [
        # `SCHOKO` stands nearly level with `LIPTAUER`, but on the line of `W. SUESS`.
        (
            [
                Word("ALDI SÜD", x=306, y=88.5, height=32, width=128, slope=0.12),
                Word("456789", x=210, y=149, height=32, width=96),
                Word("Knoblauchbrot", x=378, y=169.5, height=32, width=208, slope=0.12),
                Word("123456", x=210, y=173, height=32, width=96),
                Word("W. SUESS", x=338, y=188.5, height=32, width=128, slope=0.12),
                Word("SCHOKO", x=466, y=204, height=32, width=96),
                Word("345678", x=210, y=197, height=32, width=96),
                Word("LIPTAUER", x=338, y=212.5, height=32, width=128, slope=0.12),
            ],
            ["ALDI SÜD", "456789 Knoblauchbrot", "123456 W. SUESS SCHOKO", "345678 LIPTAUER"],
        ),
        # OCR squared the numbers. The names beside them show the slant.
        (
            [
                Word("ALDI SÜD", x=250, y=860, height=32, width=128),
                Word("456789", x=98, y=900, height=32, width=96),
                Word("Milch", x=190, y=900, height=32, width=80),
                Word("567890", x=98, y=944, height=32, width=96),
                Word("Brot", x=182, y=944, height=32, width=64),
                Word("123456", x=98, y=996.5, height=32, width=96),
                Word("Butter 250g", x=250, y=1034.5, height=32, width=176, slope=0.25),
                Word("345678", x=98, y=1032.5, height=32, width=96),
                Word("Zwieback", x=226, y=1064.5, height=32, width=128, slope=0.25),
            ],
            ["ALDI SÜD", "456789 Milch", "567890 Brot", "123456 Butter 250g", "345678 Zwieback"],
        ),
        # OCR squared the names. The number of their row shows the slant.
        (
            [
                Word("ALDI SÜD", x=306, y=88.5, height=32, width=128, slope=0.12),
                Word("456789", x=98, y=196, height=32, width=96, slope=0.12),
                Word("Knoblauchbrot", x=266, y=216, height=32, width=208),
                Word("123456", x=98, y=240, height=32, width=96, slope=0.12),
                Word("MEICA", x=202, y=252, height=32, width=80),
                Word("WIENER", x=306, y=264.5, height=32, width=96),
                Word("345678", x=98, y=284, height=32, width=96, slope=0.12),
                Word("MUTTI", x=202, y=296, height=32, width=80),
            ],
            ["ALDI SÜD", "456789 Knoblauchbrot", "123456 MEICA WIENER", "345678 MUTTI"],
        ),
    ],
    ids=[
        "in-the-row-of-another-number",
        "in-a-row-without-a-number",
        "with-a-number-that-shows-the-slant",
    ],
)
def test_names_a_tilt_took_off_their_rows_go_back_to_their_article_numbers(
    words: list[Word], rows: list[str]
) -> None:
    page = page_lines(words, 1400, cut_top=False, cut_bottom=False)

    assert [" ".join(word.text for word in line.words) for line in page] == rows


@pytest.mark.parametrize(
    ("address", "total"),
    [(0.12, 0.0), (0.0, 0.12), (0.0, 0.17)],
    ids=["address", "total", "steeper-total"],
)
def test_a_tilted_address_or_total_leaves_the_names_of_level_items_alone(
    address: float, total: float
) -> None:
    """On the slant of either, `300G` would go on after `Knoblauchbrot`."""
    words = [
        Word("ALDI SÜD", x=306, y=60, height=32, width=128),
        Word("Musterstrasse 21", x=370, y=82.5, height=32, width=256, slope=address),
        Word("456789", x=98, y=127.5, height=32, width=96),
        Word("Knoblauchbrot", x=266, y=127.5, height=32, width=208),
        Word("123456", x=98, y=150, height=32, width=96),
        Word("BIO-BERGKÄSE", x=258, y=150, height=32, width=192),
        Word("300G", x=402, y=150, height=32, width=64),
        Word("Summe 3,98", x=270, y=220, height=32, width=160, slope=total),
    ]

    page = page_lines(words, 1400, cut_top=False, cut_bottom=False)

    assert [" ".join(word.text for word in line.words) for line in page] == [
        "ALDI SÜD",
        "Musterstrasse 21",
        "456789 Knoblauchbrot",
        "123456 BIO-BERGKÄSE 300G",
        "Summe 3,98",
    ]


def test_a_tilted_address_whose_end_touches_the_first_name_stays_in_the_header() -> None:
    words = [
        Word("ALDI SÜD", x=306, y=100, height=32, width=128),
        Word("Musterstrasse 21", x=370, y=124, height=32, width=256, slope=-0.25),
        Word("345678", x=98, y=172, height=32, width=96),
        Word("StuFu", x=202, y=172, height=32, width=80),
        Word("123456", x=98, y=196, height=32, width=96),
        Word("Vivil", x=202, y=196, height=32, width=80),
    ]

    page = page_lines(words, 1400, cut_top=False, cut_bottom=False)

    assert [line.text for line in page][2:] == ["345678  StuFu", "123456  Vivil"]


def _under_a_lone_number(
    header: list[str], tax: str, total: str, number_slope: float = 0.0
) -> list[Word]:
    """Two unnumbered items under a `header` whose last row is six digits. Only the address, its
    second row, slopes, and the rows after it by `number_slope`: on that slant the number and
    `BUTTER` would be on one line."""
    store, address, *more = header
    return [
        Word(store, x=250, y=60, height=32, width=80),
        Word(address, x=250, y=120, height=32, width=240, slope=0.2),
        *(
            Word(row, x=90, y=200 - 30 * above, height=32, width=90, slope=number_slope)
            for above, row in enumerate(reversed(more))
        ),
        Word("BUTTER", x=190, y=222.5, height=32, width=100),
        Word(f"2,29 {tax}", x=420, y=222.5, height=32, width=80),
        Word("MILCH", x=190, y=247, height=32, width=90),
        Word(f"1,29 {tax}", x=420, y=247, height=32, width=80),
        Word(total, x=250, y=290, height=32, width=198),
    ]


@pytest.mark.parametrize(
    ("words", "store", "prices"),
    [
        (
            _under_a_lone_number(["SPAR", "HOFER STRASSE 21", "123456"], "A", "SUMME: 3,58"),
            "spar",
            (229, 129),
        ),
        (
            _under_a_lone_number(
                ["SPAR", "HOFER STRASSE 21", "102030 KASSA", "430561 BON", "123456"],
                "A",
                "SUMME: 3,58",
                number_slope=0.17,
            ),
            "spar",
            (229, 129),
        ),
        (
            _under_a_lone_number(["REWE", "Hauptstr. 21", "EUR", "241226"], "B", "SUMME EUR 3,58"),
            "rewe",
            (None, None),
        ),
        (
            _under_a_lone_number(["Lidl", "Hauptstr. 21", "EUR", "241226"], "A", "zu zahlen 3,58"),
            "lidl",
            (229, 129),
        ),
    ],
    ids=["spar", "spar-with-numbered-rows-in-the-header", "rewe", "lidl"],
)
def test_a_number_above_the_items_of_another_store_takes_none_of_them(
    words: list[Word], store: str, prices: tuple[int | None, int | None]
) -> None:
    page = page_lines(words, 400, cut_top=False, cut_bottom=False)

    receipt = parse_receipt("\n".join(line.text for line in page), PHOTO_PARSERS)

    assert (receipt.store, receipt.missing) == (store, None)
    assert receipt.lines == [
        ReceiptLine("BUTTER", "BUTTER", 1, prices[0]),
        ReceiptLine("MILCH", "MILCH", 1, prices[1]),
    ]


def test_a_number_above_the_unnumbered_items_of_old_aldi_nord_stays_alone() -> None:
    words = _under_a_lone_number(
        ["ALDI", "Hauptstr. 21", "102030 KASSA", "241226"],
        "A",
        "SUMME 3,58",
        number_slope=0.17,
    )

    page = page_lines(words, 400, cut_top=False, cut_bottom=False)

    assert [line.text for line in page][3:5] == ["241226", "BUTTER  2,29 A"]
