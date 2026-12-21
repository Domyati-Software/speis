from pathlib import Path

import numpy as np
import pytest
import rapidocr
from PIL import Image

from speis.receipts.fast_ocr import FastOCR, OcrResult, _to_bgr
from speis.receipts.onnx_opt import (
    _encode_field_bytes,
    _iter_fields,
    _parse_tensor,
    _rewrite_tensor,
    prune_and_fuse_rec_model,
)


def _bundled_rec_bytes() -> bytes:
    return (
        Path(rapidocr.__file__).resolve().parent / "models" / "PP-OCRv6_rec_small.onnx"
    ).read_bytes()


def test_recognition_only_skips_vertical_padding() -> None:
    engine = object.__new__(FastOCR)
    seen_shapes: list[tuple[int, ...]] = []

    def fake_rec(imgs: list[np.ndarray]) -> list[tuple[str, float]]:
        seen_shapes.append(imgs[0].shape)
        return [("SUMME", 0.99)]

    engine.recognize_crops = fake_rec  # type: ignore[method-assign]
    result = engine(np.zeros((30, 120, 3), dtype=np.uint8), use_det=False)

    assert seen_shapes == [(30, 120, 3)]
    assert result == OcrResult(boxes=None, txts=("SUMME",), scores=(0.99,))


def test_sink_tokens_cannot_inflate_visible_confidence() -> None:
    engine = object.__new__(FastOCR)
    engine._characters = ["blank", "A", ""]
    engine._sink_start = 2

    assert engine._decode_batch(np.array([[1, 2]]), np.array([[0.83, 0.99]])) == [("A", 0.415)]
    assert engine._decode_batch(np.array([[2]]), np.array([[0.99]])) == [("", 0.0)]


def test_to_bgr_handles_gray_alpha_and_empty_inputs() -> None:
    assert _to_bgr(np.zeros((10, 20), dtype=np.uint8)).shape == (10, 20, 3)
    assert _to_bgr(np.zeros((10, 20, 1), dtype=np.uint8)).shape == (10, 20, 3)
    assert _to_bgr(np.zeros((10, 20, 2), dtype=np.uint8)).shape == (10, 20, 3)
    assert _to_bgr(np.zeros((10, 20, 3), dtype=np.uint8)).shape == (10, 20, 3)
    assert _to_bgr(np.zeros((10, 20, 4), dtype=np.uint8)).shape == (10, 20, 3)
    assert _to_bgr(Image.new("L", (20, 10))).shape == (10, 20, 3)
    assert _to_bgr(Image.new("RGBA", (20, 10))).shape == (10, 20, 3)
    with pytest.raises(ValueError, match="Unsupported channel count"):
        _to_bgr(np.zeros((10, 20, 5), dtype=np.uint8))

    engine = object.__new__(FastOCR)
    assert engine(np.empty((0, 0, 3), dtype=np.uint8)) == OcrResult()


def test_prune_and_fuse_rec_model_prunes_bundled_model_and_keeps_symbols() -> None:
    opt_bytes, chars, sink_start = prune_and_fuse_rec_model(_bundled_rec_bytes())

    assert opt_bytes
    assert 300 < sink_start < len(chars) < 1000
    assert chars[0] == "blank"
    assert chars[sink_start - 1] == " "
    assert all(ch == "" for ch in chars[sink_start:])
    for expected in ("€", "ß", "ä", "Ö", "ü", "Ω", "α", "✓"):  # noqa: RUF001
        assert expected in chars[:sink_start]


def test_prune_and_fuse_rec_model_rejects_mismatched_weights_and_outputs() -> None:
    raw = _bundled_rec_bytes()

    bad_weight = bytearray()
    for fno, wire, val, span in _iter_fields(raw):
        if fno == 7 and wire == 2:
            g = bytearray()
            for gfno, gwire, gval, gspan in _iter_fields(val):
                if gfno == 5 and gwire == 2:
                    tname, tdims, _, traw = _parse_tensor(gval)
                    if tname == "linear_8.w_0":
                        g += _encode_field_bytes(5, _rewrite_tensor(gval, [tdims[0], 7], traw[:28]))
                        continue
                g += gspan
            bad_weight += _encode_field_bytes(7, bytes(g))
        else:
            bad_weight += span
    with pytest.raises(ValueError, match=r"linear_8\.w_0"):
        prune_and_fuse_rec_model(bytes(bad_weight))

    bad_out = bytearray()
    for fno, wire, val, span in _iter_fields(raw):
        if fno == 7 and wire == 2:
            g = bytearray()
            for gfno, gwire, gval, gspan in _iter_fields(val):
                if gfno == 12 and gwire == 2:
                    vi = bytearray()
                    for vfno, _, _, vspan in _iter_fields(gval):
                        if vfno == 1:
                            vi += _encode_field_bytes(1, b"wrong_output")
                        else:
                            vi += vspan
                    g += _encode_field_bytes(12, bytes(vi))
                    continue
                g += gspan
            bad_out += _encode_field_bytes(7, bytes(g))
        else:
            bad_out += span
    with pytest.raises(ValueError, match="Softmax"):
        prune_and_fuse_rec_model(bytes(bad_out))
