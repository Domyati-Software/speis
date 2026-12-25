"""What the second recognition model may change on a photo. The letter rules are in test_letters."""

from types import SimpleNamespace

import numpy
import pytest
from PIL import Image, ImageDraw

from speis.receipts import photo


def _box(top: int) -> list[tuple[int, int]]:
    return [(10, top), (200, top), (200, top + 30), (10, top + 30)]


def test_only_a_box_with_a_word_is_read_again(monkeypatch: pytest.MonkeyPatch) -> None:
    latin = SimpleNamespace(
        recognize_txt=lambda crops: SimpleNamespace(txts=("SALAME MO",) * len(crops))
    )
    monkeypatch.setattr(photo, "get_latin", lambda: latin)
    read = photo.Read([("SALAME HO", _box(10)), ("8,99 B", _box(60))], 0.95)

    proofread = photo.proofread(Image.new("RGB", (400, 100)), read)

    assert proofread.boxes == [("SALAME MO", _box(10)), ("8,99 B", _box(60))]


@pytest.mark.parametrize(
    ("top", "text"),
    [
        pytest.param(20, "MAND.", id="a period on the line"),
        pytest.param(26, "MAND", id="the top of a letter in the row below"),
    ],
)
def test_a_last_period_stands_above_the_row_below(
    monkeypatch: pytest.MonkeyPatch, top: int, text: str
) -> None:
    """Only the second model sees ink after the word, at `top` of a box 30 high."""
    paper = Image.new("RGB", (400, 60), "white")
    ImageDraw.Draw(paper).rectangle((198, 10 + top, 201, 10 + top + 3), fill="black")
    latin = SimpleNamespace(
        recognize_txt=lambda crops: SimpleNamespace(
            txts=tuple("MAND." if numpy.min(crop) < 128 else "MAND" for crop in crops)
        )
    )
    monkeypatch.setattr(photo, "get_latin", lambda: latin)

    assert photo.proofread(paper, photo.Read([("MAND", _box(10))], 0.95)).boxes == [
        (text, _box(10))
    ]
