from collections.abc import Callable
from io import BytesIO
from types import SimpleNamespace
from typing import Any
from unittest.mock import ANY, Mock

import pytest
from PIL import Image, ImageChops, ImageDraw, ImageOps

from speis.receipts import photo
from speis.receipts.generic import parse_generic
from speis.receipts.locate import PhotoBox
from speis.receipts.photo import Frame, PhotoLine, Word, lines, recover_total, reseated, text
from speis.receipts.stores import PHOTO_PARSERS, parse_receipt


def test_opposing_column_slopes_keep_amounts_on_their_own_rows() -> None:
    words = []
    for y, label, amount in [
        (80, "Butter", "1,50"),
        (120, "Apfel", "0,60"),
        (160, "SUMME", "2,10"),
    ]:
        words.extend(
            [
                Word(label, x=50, y=y, height=28, width=76, slope=0.04),
                Word("EUR", x=350, y=y + 12, height=28, width=54, slope=-0.08),
                Word(amount, x=500, y=y, height=28, width=70, slope=-0.08),
            ]
        )
    assert [text(row) for row in lines(words)] == [
        "Butter  EUR  1,50",
        "Apfel  EUR  0,60",
        "SUMME  EUR  2,10",
    ]


def test_nearby_wide_boxes_outweigh_distant_header_slope() -> None:
    words = [
        Word("Store Header One", x=770, y=380, height=34, width=320, slope=0.21),
        Word("Header Address 45", x=770, y=405, height=34, width=260, slope=0.21),
        Word("36041 Fulda", x=770, y=430, height=30, width=160, slope=0.21),
        Word("Tel.: 0661/2500570", x=770, y=455, height=36, width=230, slope=0.21),
        Word("50% Ausverkauf", x=646, y=553, height=34, width=192, slope=0.23),
        Word("Summe", x=546, y=620, height=35, width=80, slope=0.26),
        Word("5,55 EUR", x=967, y=683, height=35, width=110, slope=0.15),
        Word("Visa", x=538, y=650, height=36, width=72, slope=0.24),
        Word("5,55 EUR", x=967, y=710, height=35, width=110, slope=0.13),
    ]
    assert [text(row) for row in lines(words)][-2:] == [
        "Summe  5,55 EUR",
        "Visa  5,55 EUR",
    ]


def test_long_name_boxes_set_the_slant_of_a_row_over_short_price_boxes() -> None:
    """Under a crease the narrow price column tilts the other way than the names. The long
    names measure the slant of their rows better, so each price stays on its name's row."""
    words = [
        Word("0,99 € 7", x=520, y=320, height=30, width=110, slope=-0.03),
        Word("Apfelschorle 0,75", x=210, y=330, height=30, width=340, slope=0.065),
        Word("1,59 € 7", x=520, y=345, height=30, width=110, slope=-0.045),
        Word("Pfand 0,15", x=150, y=356, height=30, width=220, slope=0.065),
        Word("0,15 € 7", x=520, y=370, height=30, width=110, slope=-0.03),
        Word("Vielen Dank", x=190, y=1940, height=34, width=180, slope=-0.08),
        Word("Auf Wiedersehen", x=210, y=1970, height=36, width=220, slope=-0.08),
    ]
    assert [text(row) for row in lines(words)][:3] == [
        "0,99 € 7",
        "Apfelschorle 0,75  1,59 € 7",
        "Pfand 0,15  0,15 € 7",
    ]


def test_stacked_boxes_that_overlap_horizontally_stay_on_separate_lines() -> None:
    """Two tightly spaced rows on a slanted crease can fall within half a box height of each
    other, but their horizontal spans overlap, so they belong on separate lines."""
    words = [
        Word("PASTA CHICK SAL", x=628.0, y=384.2, height=56.5, width=181.0, slope=0.199),
        Word("CAESARSALAT", x=606.5, y=403.2, height=48.5, width=129.0, slope=0.171),
        Word("2,99", x=926.5, y=425.0, height=28.0, width=55.0, slope=0.0),
    ]
    assert [text(row) for row in lines(words)] == [
        "PASTA CHICK SAL  2,99",
        "CAESARSALAT",
    ]


def test_perpendicular_stacked_column_box_is_dropped_from_tilted_lines() -> None:
    """On a tilted photo, OCR can read a vertical column of tax letters (`B B B B B`) as a
    single sideways box (`ggggg`) nearly perpendicular to the receipt's lines."""
    words = [
        Word("RD-HACKFLEISCH", x=480, y=800, height=34, width=180, slope=0.41),
        Word("HA-BRUSTFILET", x=465, y=840, height=34, width=170, slope=0.41),
        Word("ggggg", x=956, y=1034, height=13, width=67, slope=-2.22),
        Word("HAEHNCHENBRUST", x=450, y=880, height=34, width=185, slope=0.41),
    ]
    assert [text(row) for row in lines(words)] == [
        "RD-HACKFLEISCH",
        "HA-BRUSTFILET",
        "HAEHNCHENBRUST",
    ]


def _rows(*rows: tuple[str, ...]) -> list[list[Word]]:
    return [
        [Word(part, x=100 + 300 * i, y=0, height=30) for i, part in enumerate(row)] for row in rows
    ]


def test_a_price_column_a_crease_lifted_a_row_goes_back_under_its_names() -> None:
    """The count line `0,75 € x  4` lost its amount to the line above, which reads its
    product: every amount from the lone one on goes one line down."""
    slipped = _rows(
        ("Milch", "1,19 A"),
        ("2,49 A",),
        ("Butter", "0,99 A"),
        ("Nudeln", "3,00 A"),
        ("Joghurt 0,75 € x", "4"),
        ("Brot", "2,20 A"),
    )
    assert [text(row) for row in reseated(slipped)] == [
        "Milch  1,19 A",
        "Butter  2,49 A",
        "Nudeln  0,99 A",
        "Joghurt 0,75 € x  4  3,00 A",
        "Brot  2,20 A",
    ]


def test_a_lifted_count_moves_down_with_its_amount() -> None:
    """The count can lift with the prices. Then the slip ends at the first line without one."""
    slipped = _rows(
        ("Milch", "1,19 A"),
        ("2,49 A",),
        ("Butter", "0,99 A"),
        ("Nudeln", "4", "3,00 A"),
        ("Joghurt 0,75 € x", "2,20 A"),
        ("Brot",),
        ("Salz", "0,49 A"),
    )
    assert [text(row) for row in reseated(slipped)] == [
        "Milch  1,19 A",
        "Butter  2,49 A",
        "Nudeln  0,99 A",
        "Joghurt 0,75 € x  4  3,00 A",
        "Brot  2,20 A",
        "Salz  0,49 A",
    ]


def test_a_tax_letter_with_a_stray_digit_stays_in_the_slipped_column() -> None:
    """OCR can read a stray digit before a tax letter (`0,99  7A`): it is still the price
    column, so the slip runs on past it down to the count line that proves it."""
    slipped = _rows(
        ("Milch", "1,19 A"),
        ("2,49 A",),
        ("Butter", "0,99", "7A"),
        ("Nudeln", "3,00 A"),
        ("Joghurt 0,75 € x", "4"),
        ("Brot", "2,20 A"),
    )
    assert [text(row) for row in reseated(slipped)] == [
        "Milch  1,19 A",
        "Butter  2,49 A",
        "Nudeln  0,99  7A",
        "Joghurt 0,75 € x  4  3,00 A",
        "Brot  2,20 A",
    ]


def _placed(*rows: tuple[tuple[str, float], ...]) -> list[list[Word]]:
    """Rows of names at the left and amounts at the right, each word at its height on the
    photo."""
    return [
        [Word(part, x=100 + 300 * i, y=y, height=16) for i, (part, y) in enumerate(row)]
        for row in rows
    ]


def test_a_price_column_a_curl_lifted_a_row_goes_back_where_it_runs_steadily() -> None:
    """Curled paper lifts the price column about 30 pixels against the names, half a row and
    more, so OCR reads each name with the next item's amount. Put back, each amount sits as far
    above its name as those above and below the block, which only a real slip does."""
    slipped = _placed(
        (("Milch", 100), ("1,19 A", 70)),
        (("2,49 A", 91),),
        (("Brot", 120), ("0,99 A", 111)),
        (("Nudeln", 140), ("3,00 A", 131)),
        (("Salz", 160), ("A", 151)),
        (("Tee", 180), ("1,50 A", 152)),
    )

    assert [text(row) for row in reseated(slipped)] == [
        "Milch  1,19 A",
        "Brot  2,49 A",
        "Nudeln  0,99 A",
        "Salz  3,00 A",
        "Tee  1,50 A",
    ]


def test_amounts_that_run_steadily_beside_their_names_stay() -> None:
    """A lone amount whose name OCR lost, above a row whose amount it lost: moving the column
    would put every amount a whole row off its name."""
    rows = _placed(
        (("Milch", 100), ("1,19 A", 70)),
        (("2,49 A", 80),),
        (("Brot", 120), ("0,99 A", 90)),
        (("Nudeln", 140), ("3,00 A", 110)),
        (("Salz", 160),),
        (("Tee", 180), ("1,50 A", 150)),
    )

    assert reseated(rows) == rows


def test_a_weighed_item_whose_amount_the_curl_lifted_gets_it_back_from_its_weight_line() -> None:
    """A weighed item prints its amount beside its name and its weight on a line of its own.
    The curl lifts the column so that the item's amount stands alone above it and the weight
    line holds the next item's amount: both go one line down, and the weight line keeps no
    amount, since only that runs as steadily as the rows above and below."""
    slipped = _placed(
        (("Quark", 100), ("0,85 A", 80)),
        (("0,42 A", 100),),
        (("Pastinaken", 120), ("3,80 €/kg", 128)),
        (("0,110 kg x", 137), ("1,05 AW", 141)),
        (("Lauch", 158),),
        (("Salz", 178), ("0,65 A", 163)),
    )

    assert [text(row) for row in reseated(slipped)] == [
        "Quark  0,85 A",
        "Pastinaken  3,80 €/kg  0,42 A",
        "0,110 kg x",
        "Lauch  1,05 AW",
        "Salz  0,65 A",
    ]


def test_a_count_line_keeps_the_amount_its_count_proves() -> None:
    """Its amount stands level with the name while those around it run higher, but the count
    times the price makes it, so it is no amount lifted from the row below."""
    rows = _placed(
        (("Milch", 100), ("1,19 A", 80)),
        (("Brot 1,25 €2", 120), ("2,50 A", 120)),
        (("Nudeln", 140),),
        (("Salz", 160), ("0,65 A", 140)),
    )

    assert reseated(rows) == rows


def test_the_last_row_of_a_slipped_block_keeps_the_number_of_its_name() -> None:
    slipped = _rows(
        ("Milch", "1,19 A"),
        ("3,00 A",),
        ("Joghurt 0,75 € x  4", "0,99 A"),
        ("Babymilch", "2"),
        ("Salz", "0,65 A"),
    )
    assert [text(row) for row in reseated(slipped)] == [
        "Milch  1,19 A",
        "Joghurt 0,75 € x  4  3,00 A",
        "Babymilch  2  0,99 A",
        "Salz  0,65 A",
    ]


def test_a_named_row_keeps_an_amount_that_runs_steadily_beside_it() -> None:
    """The row under lost its amount, but moving the one above down would put it a whole row
    off its name."""
    rows = _placed(
        (("Milch", 100), ("1,19 A", 80)),
        (("Brot", 120), ("0,99 A", 101)),
        (("Nudeln", 140),),
        (("Salz", 160), ("0,65 A", 141)),
    )

    assert reseated(rows) == rows


def test_amounts_stay_where_the_count_does_not_prove_a_slip() -> None:
    rows = _rows(
        ("Milch", "1,19 A"),
        ("2,49 A",),
        ("Butter", "0,99 A"),
        ("Nudeln", "3,10 A"),
        ("Joghurt 0,75 € x", "4"),
    )
    assert reseated(rows) == rows


def test_a_narrow_block_of_print_is_enlarged_even_when_the_merged_rows_parse(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def box(label: str, x: float, y: float, w: float, h: float) -> tuple[str, list]:
        return (label, [(x, y), (x + w, y), (x + w, y + h), (x, y + h)])

    # The prices read as one tall run, so `BROT` beside the second price is lost, yet the one
    # row left still parses: REWE's photo rules leave prices out.
    merged = photo.Read(
        [
            box("REWE", 600, 50, 200, 40),
            box("EUR", 900, 100, 60, 40),
            box("MILCH", 600, 150, 200, 40),
            box("129199", 960, 150, 30, 90),
            box("SUMME", 600, 250, 200, 40),
        ],
        0.99,
    )

    def closer(crop: Image.Image) -> photo.Read:
        rows = [("REWE", ""), ("", "EUR"), ("MILCH", "1,29 B"), ("BROT", "1,99 B"), ("SUMME", "")]
        price_x = crop.width - 200
        return photo.Read(
            [
                box(label, x, 40 + 100 * i, 160, 80)
                for i, row in enumerate(rows)
                for label, x in zip(row, (40, price_x), strict=True)
                if label
            ],
            0.99,
        )

    monkeypatch.setattr(photo, "ocr", closer)

    recovered = photo.close_read(Image.new("RGB", (1500, 2000)), merged)

    words = [photo.box_word(label, box) for label, box in recovered.boxes]
    parsed = parse_receipt("\n".join(map(text, lines(words))), PHOTO_PARSERS)
    assert [line.name for line in parsed.lines] == ["MILCH", "BROT"]


def _paper_read(
    amounts: tuple[str, str], total: str = "3,28"
) -> Callable[[Image.Image], photo.Read]:
    """OCR of a band of an EDEKA paper receipt, its rows two lines apart and in the band's
    coordinates, with `amounts` beside the two items and `total` under them."""

    def read(crop: Image.Image) -> photo.Read:
        rows = [
            ("EDEKA", ""),
            ("", "EUR"),
            ("Nudeln", amounts[0]),
            ("Milch", amounts[1]),
            ("Posten: 2", ""),
            ("SUMME €", total),
        ]
        boxes = []
        for i, row in enumerate(rows):
            y = 2 * (20 + 50 * i)
            for label, x, width in zip(row, (40, crop.width - 160), (240, 120), strict=True):
                if label:
                    boxes.append(
                        (label, [(x, y), (x + width, y), (x + width, y + 60), (x, y + 60)])
                    )
        return photo.Read(boxes, 0.99)

    return read


def _stacked_letters(*, header: bool = False) -> photo.Read:
    """A first read that lost an amount and merged the tax letters into one tall box, with as
    many boxes as a stretched reread when it also read the `header`."""

    def box(label: str, x: float, y: float, w: float, h: float) -> tuple[str, list]:
        return (label, [(x, y), (x + w, y), (x + w, y + h), (x, y + h)])

    return photo.Read(
        [
            *([box("EDEKA", 50, 50, 150, 30)] if header else []),
            box("EUR", 400, 100, 60, 30),
            box("Nudeln", 50, 150, 120, 30),
            box("AAAA", 470, 140, 20, 120),
            box("Milch", 50, 200, 120, 30),
            box("1,99", 400, 200, 60, 30),
            box("Posten: 2", 50, 250, 150, 30),
            box("SUMME €", 50, 300, 150, 30),
            box("3,28", 400, 300, 60, 30),
        ],
        0.95,
    )


def _parsed(read: photo.Read) -> list[tuple[str, int | None]]:
    words = [photo.box_word(label, box) for label, box in read.boxes]
    parsed = parse_receipt("\n".join(map(text, lines(words))), PHOTO_PARSERS)
    assert parsed.missing is None
    return [(line.name, line.unit_price_cents) for line in parsed.lines]


def test_a_tax_letter_column_read_as_one_box_is_read_again_enlarged(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """On a small photo the tax letters run together (`AAAA`) and the amounts are lost. Rows
    stretched apart can still drop a comma (`1:29 A`); enlarged both ways they read whole."""
    seen: list[int] = []
    stretched = _paper_read(("1:29 A", "1,99 A"))
    enlarged = _paper_read(("1,29 A", "1,99 A"))

    def band(crop: Image.Image) -> photo.Read:
        scale = 2 if crop.width > 800 else 1
        seen.append(scale)
        return (enlarged if scale == 2 else stretched)(crop)

    monkeypatch.setattr(photo, "ocr", band)

    recovered = photo.close_read(Image.new("RGB", (600, 1600)), _stacked_letters())

    assert seen == [1, 2]
    assert _parsed(recovered) == [("NUDELN", 129), ("MILCH", 199)]


def test_stretched_rows_that_add_up_are_not_read_again(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[int] = []
    stretched = _paper_read(("1,29 A", "1,99 A"))

    def band(crop: Image.Image) -> photo.Read:
        seen.append(crop.width)
        return stretched(crop)

    monkeypatch.setattr(photo, "ocr", band)

    recovered = photo.close_read(Image.new("RGB", (600, 1600)), _stacked_letters())

    assert len(seen) == 1
    assert _parsed(recovered) == [("NUDELN", 129), ("MILCH", 199)]


@pytest.mark.parametrize(
    ("amounts", "total"),
    [
        # It lost every amount.
        (("", ""), "3,28"),
        # It overshoots the total.
        (("11,29 A", "1,99 A"), "3,28"),
        # It misread the total so that what it kept nearly adds up.
        (("", "1,99 A"), "2,28"),
    ],
)
def test_an_enlarged_read_no_closer_to_the_printed_total_is_not_kept(
    monkeypatch: pytest.MonkeyPatch, amounts: tuple[str, str], total: str
) -> None:
    seen: list[int] = []
    stretched = _paper_read(("1:29 A", "1,99 A"))
    enlarged = _paper_read(amounts, total)

    def band(crop: Image.Image) -> photo.Read:
        scale = 2 if crop.width > 800 else 1
        seen.append(scale)
        return (enlarged if scale == 2 else stretched)(crop)

    monkeypatch.setattr(photo, "ocr", band)

    recovered = photo.close_read(Image.new("RGB", (600, 1600)), _stacked_letters())

    assert seen == [1, 2]
    assert "1:29 A" in [label for label, _ in recovered.boxes]


def test_a_reread_with_more_boxes_but_no_amount_is_not_kept(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The stretched rows read every tax letter apart but lost the amounts the first read had."""
    monkeypatch.setattr(photo, "ocr", _paper_read(("A", "A")))

    recovered = photo.close_read(Image.new("RGB", (600, 1600)), _stacked_letters())

    assert "1,99" in [label for label, _ in recovered.boxes]


def test_stretched_rows_that_add_up_are_kept_with_as_many_boxes_as_the_first_read(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen: list[int] = []
    stretched = _paper_read(("1,29 A", "1,99 A"))

    def band(crop: Image.Image) -> photo.Read:
        seen.append(crop.width)
        return stretched(crop)

    monkeypatch.setattr(photo, "ocr", band)
    first = _stacked_letters(header=True)

    recovered = photo.close_read(Image.new("RGB", (600, 1600)), first)

    assert len(stretched(Image.new("RGB", (600, 1)))[0]) == len(first.boxes)
    assert len(seen) == 1
    assert _parsed(recovered) == [("NUDELN", 129), ("MILCH", 199)]


def test_sparse_close_read_pads_horizontally_without_upscaling_large_print(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen_sizes: list[tuple[int, int]] = []

    def fake_ocr(crop: Image.Image) -> photo.Read:
        seen_sizes.append(crop.size)
        return photo.Read(
            [
                ("Volvic", [(50, 100), (150, 100), (150, 136), (50, 136)]),
                ("Summe", [(50, 150), (150, 150), (150, 186), (50, 186)]),
                ("5,55 EUR", [(400, 150), (500, 150), (500, 186), (400, 186)]),
            ],
            0.99,
        )

    monkeypatch.setattr(photo, "ocr", fake_ocr)
    image = Image.new("RGB", (1500, 2000))
    initial = photo.Read(
        [
            ("50% Ausverkauf", [(540, 500), (740, 500), (740, 536), (540, 536)]),
            ("5,55 EUR", [(940, 650), (1055, 650), (1055, 686), (940, 686)]),
        ],
        0.95,
    )
    recovered = photo.close_read(image, initial)
    assert len(recovered.boxes) == 3
    assert seen_sizes == [(731, 402)]
    xs = [x for _, box in recovered.boxes for x, _ in box]
    assert min(xs) < 540


def test_a_photo_no_parser_reads_is_detected_again_on_its_text_alone(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Detection weighs the whole photo: beside a large blank area it can lose a faint price
    column that it finds on the print alone."""
    names = [
        Word(label, x=600, y=y, height=40, width=200)
        for label, y in [("MILCH", 500), ("BROT", 550), ("SUMME", 600)]
    ]
    seen: list[tuple[int, int]] = []

    def on_the_print(crop: Image.Image) -> photo.Read:
        seen.append(crop.size)
        rows = [("MILCH", "1,29 B"), ("BROT", "1,99 B"), ("SUMME EUR", "3,28")]
        boxes = []
        for y, (name, amount) in zip((120, 170, 220), rows, strict=True):
            boxes.append((name, [(120, y), (320, y), (320, y + 40), (120, y + 40)]))
            boxes.append((amount, [(340, y), (400, y), (400, y + 40), (340, y + 40)]))
        return photo.Read(boxes, 0.99)

    monkeypatch.setattr(photo, "ocr", on_the_print)
    image = Image.new("RGB", (1500, 2000), "white")
    frame = Frame.whole(image, page=0, turn=0)
    page = [photo.PhotoLine(text(row), row) for row in lines(names)]

    retry = photo.retry_photo(image, names, page, frame)

    assert seen == [(440, 380)]
    parsed = parse_receipt("\n".join(entry.text for entry in retry), PHOTO_PARSERS)
    assert [line.name for line in parsed.lines] == ["MILCH", "BROT"]
    # The crop starts at 380, 360 of the photo.
    assert retry[0].words[0].boxes == (
        PhotoBox(0, ((0.3333, 0.24), (0.4667, 0.24), (0.4667, 0.26), (0.3333, 0.26))),
    )

    found = [word for line in retry for word in line.words]
    monkeypatch.setattr(photo, "upright", lambda *_: (found, image, frame))
    assert photo.photo_read([b""]) == photo.PhotoRead(
        "\n".join(line.text for line in retry), [line.words for line in retry]
    )
    assert seen == [(440, 380)], "a photo that a parser reads is not detected again"


def test_touching_decimal_boxes_on_a_slanted_row_form_one_amount() -> None:
    words = [
        Word("Nudeln", x=60, y=54, height=22, slope=0.4, width=72),
        Word("5,", x=200, y=110, height=22, slope=0.4, width=22),
        Word("38", x=226, y=120, height=22, slope=0.4, width=24),
    ]
    assert [text(row) for row in lines(words)] == ["Nudeln  5,38"]


def test_separate_numeric_columns_keep_their_boundary() -> None:
    row = [
        Word("5,", x=75, y=80, height=24, width=20),
        Word("38", x=130, y=80, height=24, width=22),
        Word("2,49", x=190, y=80, height=24, width=42),
    ]
    assert text(row) == "5,  38  2,49"


def test_close_word_boxes_join_with_one_space_but_keep_column_boundaries() -> None:
    row = [
        Word("VANILLEPUDD.", x=120, y=80, height=24, width=140),
        Word(".KARAM", x=228, y=80, height=24, width=64),
        Word("1,49 B", x=420, y=80, height=24, width=70),
    ]
    assert text(row) == "VANILLEPUDD. .KARAM  1,49 B"

    overlapping = [
        Word("SCHOKOPUDD.", x=120, y=80, height=24, width=140),
        Word("KARAM", x=216, y=80, height=24, width=64),
        Word("EUR", x=275, y=80, height=24, width=44),
    ]
    assert text(overlapping) == "SCHOKOPUDD. KARAM  EUR"


def item_rows() -> list[list[Word]]:
    return [
        [Word("EUR", 30, 20, 20)],
        [Word("Butter", 45, 50, 20), Word("1,50", 180, 50, 20)],
        [Word("Apfel", 45, 80, 20), Word("0,60", 180, 80, 20)],
    ]


@pytest.mark.parametrize(
    ("amount", "last_x", "previous_total"),
    [("99,99", 95, False), ("2,10", 135, False), ("2,10", 95, True)],
    ids=["non-reconciling", "wide-gap", "earlier-total"],
)
def test_unqualified_totals_skip_the_retry(
    monkeypatch: pytest.MonkeyPatch, amount: str, last_x: int, previous_total: bool
) -> None:
    reread = Mock(return_value=True)
    monkeypatch.setattr(photo, "read_total_label", reread)
    rows = item_rows()
    if previous_total:
        rows.append([Word("Summe", 45, 103, 20), Word("99,99", 180, 103, 20)])
    rows.append(
        [
            Word("Su", 45, 130, 20, width=35),
            Word("me", last_x, 130, 20, width=35),
            Word(amount, 180, 130, 20),
        ]
    )
    page = [PhotoLine(text(row), row) for row in rows]
    assert [entry.text for entry in recover_total(Image.new("RGB", (240, 200)), page)] == [
        entry.text for entry in page
    ]
    reread.assert_not_called()


@pytest.mark.parametrize(("label", "score"), [("Suma", 0.99), ("Summe", 0.89)])
def test_reread_requires_the_exact_label_with_high_confidence(
    monkeypatch: pytest.MonkeyPatch, label: str, score: float
) -> None:
    engine = Mock(return_value=SimpleNamespace(txts=(label,), scores=(score,)))
    monkeypatch.setattr(photo, "_engine", engine)
    rows = [
        *item_rows(),
        [
            Word("Su", 45, 130, 20, width=35),
            Word("me", 95, 130, 20, width=35),
            Word("2,10", 180, 130, 20),
        ],
    ]
    page = [PhotoLine(text(row), row) for row in rows]
    assert [entry.text for entry in recover_total(Image.new("RGB", (240, 200)), page)] == [
        entry.text for entry in page
    ]
    engine.assert_called_once()


def test_reread_uses_the_label_centers_and_initializes_the_engine(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    engine = Mock(return_value=SimpleNamespace(txts=("Summe",), scores=(0.99,)))
    load = Mock(return_value=engine)
    monkeypatch.setattr(photo, "_engine", None)
    monkeypatch.setattr(photo, "load_engine", load)
    image = Image.new("RGB", (240, 200))
    transform = Mock(wraps=image.transform)
    monkeypatch.setattr(image, "transform", transform)
    label = [
        Word("S", 35, 115, 20, slope=0.6, width=10),
        Word("ume", 105, 129, 20, width=50),
    ]
    assert photo.read_total_label(image, label, 20)
    load.assert_called_once()
    engine.assert_called_once_with(ANY, use_det=False, use_cls=False)
    affine = transform.call_args.args[2]
    assert affine[3] / affine[0] == pytest.approx(0.2)


def test_tilted_total_uses_the_row_center_and_keeps_a_separate_currency() -> None:
    rows = [
        *item_rows(),
        [
            Word("Sum", 40, 100, 20, width=40),
            Word("me", 95, 126, 20, width=40),
            Word("2,10", 180, 160, 20),
            Word("€", 205, 169, 20),
        ],
        [Word("Bon", 40, 205, 20)],
    ]
    page = [PhotoLine(text(row), row) for row in rows]
    recovered = recover_total(Image.new("RGB", (240, 230)), page)
    assert recovered[-2].text == "Summe  2,10  €"


def test_one_box_with_a_missing_letter_can_be_reread(monkeypatch: pytest.MonkeyPatch) -> None:
    engine = Mock(return_value=SimpleNamespace(txts=("SUMME",), scores=(0.99,)))
    monkeypatch.setattr(photo, "_engine", engine)
    rows = [
        *item_rows(),
        [Word("Sume", 60, 130, 20, width=90), Word("2,10", 180, 130, 20)],
    ]
    page = [PhotoLine(text(row), row) for row in rows]
    recovered = recover_total(Image.new("RGB", (240, 200)), page)
    assert recovered[-1].text == "Summe  2,10"
    engine.assert_called_once()


@pytest.mark.ocr
def test_a_letter_spaced_total_is_reread_without_disabling_detection() -> None:
    image = Image.new("RGB", (240, 160), "white")
    label = Word("Sume", 70, 130, 20, width=120)
    ImageDraw.Draw(image).text(
        (label.x, label.y), "S u m m e", fill="black", font_size=28, anchor="mm"
    )
    rows = [*item_rows(), [label, Word("2,10", 180, label.y, 20)]]
    page = [PhotoLine(text(row), row) for row in rows]
    recovered = recover_total(image, page)
    assert recovered[-1].text == "Summe  2,10"
    assert len(parse_generic("\n".join(entry.text for entry in recovered)).lines) == 2

    # The label retry turns detection off on the cached engine. The next scan needs it back.
    assert photo.ocr(image).boxes


def test_medium_wide_boxes_track_local_slope_on_curved_paper() -> None:
    words = [
        Word("Header line one", x=400, y=195, height=21, width=150, slope=0.20),
        Word("Header line two", x=400, y=215, height=21, width=120, slope=0.20),
        Word("Volvic", x=287, y=259, height=19, width=49, slope=0.22),
        Word("8,10", x=482, y=297, height=20, width=35, slope=0.06),
        Word("Pfand", x=281, y=287, height=19, width=46, slope=0.28),
        Word("1,50*8", x=491, y=322, height=18, width=50, slope=0.14),
        Word("Summe", x=279, y=317, height=21, width=45, slope=0.27),
        Word("5,55 EUR", x=495, y=349, height=18, width=57, slope=0.14),
        Word("Visa", x=275, y=331, height=20, width=39, slope=0.31),
        Word("5,55 EUR", x=494, y=362, height=22, width=59, slope=0.09),
    ]
    assert [text(row) for row in lines(words)][-2:] == [
        "Summe  5,55 EUR",
        "Visa  5,55 EUR",
    ]


# A photo flattened from a receipt torn askew at the top: its rows slant 0.056 on the left and
# 0.02 on the right, so the amounts sit lower on the right than the names they belong to.
TORN = [
    Word("SPAR", x=436.0, y=245.5, height=76.0, width=263.0, slope=0.019),
    Word("Supermarkt Innsbruck", x=427.75, y=348.0, height=46.0, width=349.5, slope=0.0114),
    Word("Andreas-Hofer-Strasse 44", x=419.75, y=384.25, height=42.5, width=395.5, slope=0.0152),
    Word("6020 Innsbruck", x=428.0, y=420.25, height=42.5, width=245.0, slope=0.0245),
    Word("Ihr Einkauf am 12.12.2026", x=422.0, y=491.0, height=45.0, width=651.0, slope=0.02),
    Word("EUR", x=701.0, y=566.0, height=42.0, width=62.0, slope=0.0),
    Word("ENJOY SANDWICH", x=169.5, y=587.0, height=46.0, width=266.0, slope=0.0376),
    Word("2×2,29", x=186.25, y=624.0, height=47.0, width=231.5, slope=0.0563),  # noqa: RUF001
    Word("MAYONNAISE", x=132.0, y=651.5, height=44.0, width=196.0, slope=0.0561),
    Word("4,58 A", x=708.0, y=636.5, height=43.0, width=108.0, slope=0.0),
    Word("0,20 A", x=706.75, y=669.75, height=44.5, width=110.5, slope=0.027),
    Word("KETCHUP POR.", x=145.75, y=685.5, height=46.0, width=225.5, slope=0.0575),
    Word("SPAR BIO-KAISERSEMM.", x=211.5, y=722.0, height=46.0, width=363.0, slope=0.0496),
    Word("0,20 A", x=706.75, y=705.25, height=43.5, width=110.5, slope=0.027),
    Word("LEBERKAESE", x=129.0, y=752.5, height=46.0, width=199.0, slope=0.0553),
    Word("0,44 A", x=707.0, y=739.0, height=40.0, width=106.0, slope=0.0),
    Word("0,158 kg(N)", x=171.25, y=790.0, height=46.0, width=212.5, slope=0.0563),
    Word("19,90 EUR/kg", x=454.0, y=800.5, height=43.0, width=223.0, slope=0.0269),
    Word("3,14 A", x=705.5, y=806.75, height=42.5, width=110.0, slope=0.0273),
    Word("SUMME:", x=86.5, y=848.0, height=44.0, width=122.0, slope=0.0656),
    Word("8,56", x=690.0, y=873.0, height=42.0, width=80.0, slope=0.0),
]


def test_a_slant_that_changes_across_the_page_keeps_amounts_on_their_rows() -> None:
    assert [text(row) for row in lines(TORN)][6:12] == [
        "ENJOY SANDWICH",
        "2×2,29  4,58 A",  # noqa: RUF001
        "MAYONNAISE  0,20 A",
        "KETCHUP POR.  0,20 A",
        "SPAR BIO-KAISERSEMM.  0,44 A",
        "LEBERKAESE",
    ]


def test_curved_paper_whose_slant_differs_by_column_keeps_its_rows() -> None:
    words = [
        Word("-K-U-N-D-E-N-B-E-L-E-G-", x=359.0, y=386.0, height=20.0, width=159.0, slope=0.1258),
        Word("Kartenzahlung", x=357.5, y=475.0, height=21.0, width=101.0, slope=0.1089),
        Word("kontaktlos", x=362.5, y=491.5, height=20.0, width=80.0, slope=0.0625),
        Word("Mit besten", x=651.5, y=506.0, height=27.0, width=104.0, slope=0.3365),
        Word("VISA", x=362.5, y=506.0, height=22.0, width=40.0, slope=0.05),
        Word("Rohstoffen", x=649.5, y=531.0, height=28.0, width=116.0, slope=0.3276),
        Word("EUR 5,55", x=358.0, y=536.5, height=24.0, width=122.0, slope=0.0738),
    ]
    assert [text(row) for row in lines(words)] == [
        "-K-U-N-D-E-N-B-E-L-E-G-",
        "Kartenzahlung  Mit besten",
        "kontaktlos  Rohstoffen",
        "VISA",
        "EUR 5,55",
    ]


def test_an_enlarged_reread_marks_the_words_where_the_photo_shows_them(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    rows = [("MILCH", "1,29 B"), ("BROT", "1,99 B"), ("SUMME EUR", "3,28")]
    boxes = []
    for y, (name, amount) in zip((300, 360, 420), rows, strict=True):
        boxes.append((name, [(150, y), (450, y), (450, y + 30), (150, y + 30)]))
        boxes.append((amount, [(600, y), (690, y), (690, y + 30), (600, y + 30)]))
    monkeypatch.setattr(photo, "ocr", lambda _: photo.Read(boxes, 0.99))
    image = Image.new("RGB", (600, 800), "white")

    names = [Word("MILCH", x=200, y=210, height=20, width=200)]
    page = [PhotoLine("MILCH", names)]
    retry = photo.retry_photo(image, names, page, Frame.whole(image, page=2, turn=0))

    # Read at 900 x 1200, half as large again as the photo.
    assert retry[0].words[0].boxes == (
        PhotoBox(2, ((0.1667, 0.25), (0.5, 0.25), (0.5, 0.275), (0.1667, 0.275))),
    )


DARK = [255] * 128 + [0] * 128
BRIGHT = DARK[::-1]


def _marks(image: Image.Image, channel: int) -> tuple[int, int, int, int]:
    """Where the image is red (0), green (1) or blue (2)."""
    other = [image.getchannel(c).point(DARK) for c in range(3) if c != channel]
    own = image.getchannel(channel).point(BRIGHT)
    box = ImageChops.multiply(ImageChops.multiply(*other), own).getbbox()
    assert box is not None
    return box


def _ocr_of_the_red_line(image: Image.Image) -> photo.Read:
    """Reads the red line, and surely only when the blue header is above it."""
    left, top, right, bottom = _marks(image, 0)
    corners = [(left, top), (right, top), (right, bottom), (left, bottom)]
    header = image.getchannel(2).point(BRIGHT)
    above = header.crop((0, 0, image.width, top)).resize((1, 1), Image.Resampling.BOX)
    upright = above.getpixel((0, 0)) or header.getbbox() is None
    return photo.Read([("MILCH", corners)], 0.99 if upright else 0.5)


@pytest.mark.parametrize("line_width", [900, 300], ids=["read once", "reread in enlarged bands"])
@pytest.mark.parametrize("clockwise", [0, 90, 180, 270])
def test_a_word_is_marked_where_the_browser_shows_it_however_the_photo_is_turned(
    clockwise: int, line_width: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(photo, "ocr", _ocr_of_the_red_line)
    receipt = Image.new("RGB", (1200, 1600))
    draw = ImageDraw.Draw(receipt)
    draw.rectangle((200, 100, 1000, 180), fill="blue")
    draw.rectangle((100, 600, 100 + line_width, 660), fill="red")
    upload = receipt.rotate(-clockwise, expand=True)
    # A camera stores the turn as metadata, which the browser applies.
    exif = Image.Exif()
    exif[0x0112] = 6
    stored = upload.rotate(90, expand=True)
    content = BytesIO()
    stored.save(content, "JPEG", quality=100, exif=exif)
    shown = ImageOps.exif_transpose(Image.open(content))
    assert shown.size == upload.size

    words, _, _ = photo.upright(content.getvalue(), 3)

    assert [word.text for word in words] == ["MILCH"]
    (box,) = words[0].boxes
    assert box.page == 3
    left, top, right, bottom = _marks(upload, 0)
    edges = (left / upload.width, top / upload.height, right / upload.width, bottom / upload.height)
    xs, ys = zip(*box.corners, strict=True)
    assert (min(xs), min(ys), max(xs), max(ys)) == pytest.approx(edges, abs=0.004)
    # The first corner is where the text starts, in reading order.
    first = {0: (0, 1), 90: (2, 1), 180: (2, 3), 270: (0, 3)}[clockwise]
    assert box.corners[0] == pytest.approx([edges[i] for i in first], abs=0.004)


def test_a_line_on_two_screenshots_keeps_its_place_on_both() -> None:
    def page(number: int, *names: str) -> list[PhotoLine]:
        frame = Frame(number, 0, 0.001, 0.001)
        corners = [(100, 100), (300, 100), (300, 140), (100, 140)]
        return [PhotoLine(name, [photo.box_word(name, corners, frame)]) for name in names]

    receipt = photo.stitch([page(0, "MILCH", "BROT"), page(1, "BROT", "SALZ")])

    assert [[box.page for box in line.words[0].boxes] for line in receipt] == [[0], [0, 1], [1]]


def _jpeg(size: tuple[int, int], **options: Any) -> bytes:
    out = BytesIO()
    Image.new("RGB", size, "white").save(out, "JPEG", **options)
    return out.getvalue()


def test_a_photo_that_waits_carries_no_metadata() -> None:
    exif = Image.Exif()
    exif[0x0112] = 6
    exif[0x010F] = "Phone"
    exif.get_ifd(0x8825)[1] = "N"
    tagged = _jpeg((3000, 1000), exif=exif, comment=b"home")

    with Image.open(BytesIO(photo.to_keep(photo.Photo(tagged, "image/jpeg", "jpg")))) as kept:
        # Turned as the browser showed the upload, which its boxes were measured on.
        assert kept.size == (667, 2000)
        assert not kept.getexif()
        assert "comment" not in kept.info


def test_a_photo_the_app_already_stripped_waits_as_it_is() -> None:
    plain = _jpeg((900, 2000))
    assert photo.to_keep(photo.Photo(plain, "image/jpeg", "jpg")) == plain


def test_a_quiet_price_note_still_allows_a_better_read_of_counts_and_names(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    first = _stacked_letters()
    first.boxes[3] = ("Milch 0,35 € x 2510", first.boxes[3][1])
    first.boxes[4] = ("1,75 A", first.boxes[4][1])
    first.boxes[-1] = ("5,25", first.boxes[-1][1])
    stretch = _paper_read(("3,50 A", "1,75 A"), "5,25")

    def read(crop: Image.Image) -> photo.Read:
        result = stretch(crop)
        result.boxes[2] = ("Testnudeln 0,35 € x 10", result.boxes[2][1])
        result.boxes[4] = ("Milch 0,35 € x 5", result.boxes[4][1])
        return result

    monkeypatch.setattr(photo, "ocr", read)
    scan = photo.close_read(Image.new("RGB", (600, 1600)), first)
    assert _parsed(scan) == [("TESTNUDELN", 35), ("MILCH", 35)]


@pytest.mark.parametrize("total", ["3,28", "2,28"])
def test_a_balanced_reread_can_fix_a_name_only_with_the_same_total(
    monkeypatch: pytest.MonkeyPatch, total: str
) -> None:
    stretch = _paper_read(("1,29 A", "1,99 A" if total == "3,28" else "0,99 A"), total)

    def read(crop: Image.Image) -> photo.Read:
        result = stretch(crop)
        result.boxes[2] = ("Testnudeln", result.boxes[2][1])
        return result

    monkeypatch.setattr(photo, "ocr", read)
    scan = photo.close_read(Image.new("RGB", (600, 1600)), _stacked_letters())
    if total == "3,28":
        assert _parsed(scan) == [("TESTNUDELN", 129), ("MILCH", 199)]
    else:
        assert _parsed(scan) == [("NUDELN", None), ("MILCH", 199)]


@pytest.mark.parametrize(
    ("name", "amount", "posten"),
    [("Testnudeln", "1,09 A", True), ("Nudeln", "1,18 A", False)],
    ids=["a new name with no better counts", "a claim that something is missing"],
)
def test_an_incomplete_reread_without_better_evidence_keeps_the_first_rows(
    monkeypatch: pytest.MonkeyPatch, name: str, amount: str, posten: bool
) -> None:
    stretch = _paper_read((amount, "1,99 A"))

    def printed(read: photo.Read) -> photo.Read:
        boxes = [box for box in read.boxes if posten or not box[0].startswith("Posten")]
        return photo.Read(boxes, read.score)

    def read(crop: Image.Image) -> photo.Read:
        result = stretch(crop)
        result.boxes[2] = (name, result.boxes[2][1])
        return printed(result)

    monkeypatch.setattr(photo, "ocr", read)
    scan = photo.close_read(
        Image.new("RGB", (600, 1600)), printed(_stacked_letters(header=not posten))
    )
    assert _parsed(scan) == [("NUDELN", None), ("MILCH", 199)]
