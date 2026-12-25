"""Which lines of a photo the model for Latin letters may respell. The letter rules are in
test_letters."""

from types import SimpleNamespace

import pytest
from PIL import Image

from speis.receipts import photo
from speis.receipts.locate import PhotoBox, locate_items
from speis.receipts.photo import Word
from speis.receipts.stores import read_receipt

RECEIPT = [
    ["NAHKAUF"],
    ["HAUPTSTR. 1"],
    ["EUR"],
    ["SALAME HO", "8,99 B"],
    ["HAHN. BRUST", "4,00 B"],
    ["SUMME", "EUR", "12,99"],
]


CAMERA = Image.effect_noise((400, 300), 40).convert("RGB")


def printed_lines(rows: list[list[str]]) -> str:
    return "\n".join("  ".join(row) for row in rows)


def boxes(rows: list[list[str]]) -> list[list[Word]]:
    return [
        [
            Word(text, x=100 + 200 * x, y=40 * y, height=30, boxes=(place(x, y),))
            for x, text in enumerate(row)
        ]
        for y, row in enumerate(rows)
    ]


def place(column: int, row: int) -> PhotoBox:
    left, top = column / 4, row / 10
    right, bottom = left + 0.2, top + 0.08
    return PhotoBox(0, ((left, top), (right, top), (right, bottom), (left, bottom)))


def read(
    monkeypatch: pytest.MonkeyPatch, image: Image.Image, rows: list[list[str]]
) -> photo.PhotoRead:
    """`image` as read when OCR finds `rows` on it, and nothing more when it looks again."""
    words = [word for row in boxes(rows) for word in row]
    frame = photo.Frame.whole(image, 0, 0)
    monkeypatch.setattr(photo, "upright", lambda *_: (words, image, frame))
    monkeypatch.setattr(photo, "ocr", lambda _: photo.Read([], 0))
    return photo.photo_read([b""])


@pytest.fixture
def reread(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """The texts read again, by a model that sees dots on every `A` and an `M` in every `H`."""
    seen: list[str] = []

    def second_read(_: Image.Image, words: list[Word]) -> tuple[str, ...]:
        seen.extend(word.text for word in words)
        return tuple(word.text.replace("A", "Ä").replace("H", "M") for word in words)

    monkeypatch.setattr(photo, "second_read", second_read)
    return seen


def test_only_the_names_of_items_are_respelled(
    monkeypatch: pytest.MonkeyPatch, reread: list[str]
) -> None:
    respelled = [
        ["NAHKAUF"],
        ["HAUPTSTR. 1"],
        ["EUR"],
        ["SÄLÄME MO", "8,99 B"],
        ["MÄMN. BRUST", "4,00 B"],
        ["SUMME", "EUR", "12,99"],
    ]

    got = read(monkeypatch, CAMERA, RECEIPT)

    assert got == photo.PhotoRead(printed_lines(respelled), boxes(respelled))
    assert reread == ["SALAME HO", "HAHN. BRUST"]
    assert read_receipt(got.text, "photo").store == "nahkauf"


@pytest.mark.usefixtures("reread")
def test_a_respelled_name_is_found_where_it_is_printed(monkeypatch: pytest.MonkeyPatch) -> None:
    got = read(monkeypatch, CAMERA, RECEIPT)

    items = read_receipt(got.text, "photo").lines
    assert [item.name for item in items] == ["SÄLÄME MO", "MÄMN. BRUST"]
    assert [found[0] for found in locate_items(items, got.rows)] == [place(0, 3), place(0, 4)]


def test_a_page_that_a_computer_drew_is_not_read_again(
    monkeypatch: pytest.MonkeyPatch, reread: list[str]
) -> None:
    screenshot = Image.new("RGB", (400, 300), "white")

    got = read(monkeypatch, screenshot, RECEIPT)

    assert got == photo.PhotoRead(printed_lines(RECEIPT), boxes(RECEIPT))
    assert reread == []


def test_a_photo_that_is_no_receipt_is_not_read_again(
    monkeypatch: pytest.MonkeyPatch, reread: list[str]
) -> None:
    menu = [["SALAME HO", "8,99"], ["HAHN. BRUST", "4,00"]]

    got = read(monkeypatch, CAMERA, menu)

    assert got == photo.PhotoRead(printed_lines(menu), boxes(menu))
    assert reread == []


def test_a_name_that_the_second_model_is_unsure_of_stays(monkeypatch: pytest.MonkeyPatch) -> None:
    read = SimpleNamespace(txts=("HÄHN. BRUST", "PASTA CHICK SAL."), scores=(0.95, 0.79))
    latin = SimpleNamespace(recognize_txt=lambda _: read)
    monkeypatch.setattr(photo, "get_latin", lambda: latin)
    words = [
        Word(text, x=100, y=y, height=30, corners=((10, y), (200, y), (200, y + 30), (10, y + 30)))
        for text, y in (("HAHN. BRUST", 10), ("PASTA CHICK SAL", 60))
    ]

    assert photo.second_read(CAMERA, words) == ("HÄHN. BRUST", "")
