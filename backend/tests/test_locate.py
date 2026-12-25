"""Tests for finding a receipt's items among the printed words of its photo."""

from speis.receipts.lines import ReceiptLine
from speis.receipts.locate import PhotoBox, locate_items
from speis.receipts.photo import Word


def word(text: str, line: int, left: float = 0.1, *, height: float = 0.02, page: int = 0) -> Word:
    top = 0.1 + line * 0.03
    right = left + 0.02 * len(text)
    corners = ((left, top), (right, top), (right, top + height), (left, top + height))
    return Word(text, 0, 0, 0, boxes=(PhotoBox(page, corners),))


def item(name: str, units: int = 1, price: int | None = None) -> ReceiptLine:
    return ReceiptLine(text=name, name=name, units=units, unit_price_cents=price)


def marked(items: list[ReceiptLine], rows: list[list[Word]]) -> list[list[str]]:
    """The texts of the words that each item is marked with."""
    texts = {box: word.text for row in rows for word in row for box in word.boxes}
    return [[texts[box] for box in boxes] for boxes in locate_items(items, rows)]


def test_each_item_is_marked_on_its_own_line_and_an_unread_line_stays_unmarked() -> None:
    rows = [
        [word("REWE Markt", 0)],
        [word("H-MILCH", 1), word("1,89 B", 1, 0.7)],
        [word("BR0TCH", 2), word("0,?9 B", 2, 0.7)],
        [word("SCHLAGSAHNE", 3), word("0,99 B", 3, 0.7)],
        [word("SUMME", 4), word("4,77", 4, 0.7)],
    ]
    items = [item("H-MILCH", price=189), item("SCHLAGSAHNE", price=99)]

    assert marked(items, rows) == [["H-MILCH", "1,89 B"], ["SCHLAGSAHNE", "0,99 B"]]


def test_a_name_a_model_read_better_than_ocr_is_found_by_its_price() -> None:
    rows = [
        [word("8UTTERM1LCHOROT", 0), word("2,49", 0, 0.7)],
        [word("GOUDA JUNG", 1), word("1,99", 1, 0.7)],
    ]

    assert marked([item("Buttermilchbrot", price=249), item("Gouda jung", price=199)], rows) == [
        ["8UTTERM1LCHOROT", "2,49"],
        ["GOUDA JUNG", "1,99"],
    ]
    assert marked([item("Schokolade", price=249)], rows) == [[]]


def test_the_same_item_twice_keeps_the_print_order() -> None:
    rows = [[word("JOGHURT", 0)], [word("BUTTER", 1)], [word("JOGHURT", 2)]]
    boxes = locate_items([item("JOGHURT"), item("BUTTER"), item("JOGHURT")], rows)

    assert [found[0].corners[0][1] for found in boxes] == [
        row[0].boxes[0].corners[0][1] for row in rows
    ]


def test_an_item_counted_from_several_lines_is_marked_on_all_of_them() -> None:
    rows = [[word("KEFIR 500ML", 0)], [word("BUTTER", 1)], [word("KEFIR 500ML", 2)]]

    assert marked([item("KEFIR 500ML", units=2), item("BUTTER")], rows) == [
        ["KEFIR 500ML", "KEFIR 500ML"],
        ["BUTTER"],
    ]


def test_a_count_line_goes_to_the_item_whose_price_it_prints() -> None:
    below = [
        [word("GURKE MINI", 0), word("2,36 B", 0, 0.7)],
        [word("4 Stk x 0,59", 1)],
        [word("BUTTER", 2), word("1,99 B", 2, 0.7)],
    ]
    above = [
        [word("COLA", 0), word("1,65", 0, 0.7)],
        [word("2 x 0,95", 1)],
        [word("EISKAFFEE", 2), word("1,90", 2, 0.7)],
    ]

    assert marked([item("GURKE MINI", 4, 59), item("BUTTER", 1, 199)], below) == [
        ["GURKE MINI", "2,36 B", "4 Stk x 0,59"],
        ["BUTTER", "1,99 B"],
    ]
    assert marked([item("COLA", 1, 165), item("EISKAFFEE", 2, 95)], above) == [
        ["COLA", "1,65"],
        ["2 x 0,95", "EISKAFFEE", "1,90"],
    ]


def test_print_that_is_not_the_items_own_is_left_out_of_its_mark() -> None:
    rows = [
        # The heading of the price column, and the neighbour's price, which creased paper lifts
        # into this row.
        [word("CAESARSALAT", 0), word("EUR", 0, 0.6), word("7,78", 0, 0.7)],
        # A box down the whole price column, and a shard of a price.
        [word("BERGKAESE", 1), word("64122", 1, 0.6, height=0.09), word("1,", 1, 0.7)],
        # A key of the keyboard that the receipt lies on.
        [word("LINSEN", 2), word("1,19 A", 2, 0.7), word("ctrl", 2, 0.9)],
    ]
    items = [item("CAESARSALAT"), item("BERGKAESE"), item("LINSEN", price=119)]

    assert marked(items, rows) == [["CAESARSALAT"], ["BERGKAESE"], ["LINSEN", "1,19 A"]]


def test_a_line_on_two_screenshots_is_marked_on_both() -> None:
    first, second = word("BUTTER", 9), word("BUTTER", 0, page=1)
    both = Word("BUTTER", 0, 0, 0, boxes=first.boxes + second.boxes)

    assert [box.page for box in locate_items([item("BUTTER")], [[both]])[0]] == [0, 1]


def test_words_without_a_place_mark_nothing() -> None:
    assert locate_items([item("BUTTER")], [[Word("BUTTER", 0, 0, 0)]]) == [[]]
    assert locate_items([item("BUTTER")], []) == [[]]
