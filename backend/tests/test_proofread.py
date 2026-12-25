"""What the second recognition model may change on a photo. The letter rules are in test_letters."""

from types import SimpleNamespace

import pytest
from PIL import Image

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
