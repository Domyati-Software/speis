"""Tests for structure-preserving receipt redaction and generic PDF cutting."""

from io import BytesIO
from pathlib import Path

import pytest
from PIL import Image, ImageDraw, ImageFont

from scripts.add_receipt import cut
from scripts.redact_receipt import redact_receipt_bytes, save_redacted
from speis.receipts import photo
from speis.receipts.generic import parse_generic

_FAKE_ICC = b"fake-icc-profile-bytes"


def _receipt_on_background(
    lines: list[str],
    *,
    bg: tuple[int, int, int] = (30, 55, 90),
    paper: tuple[int, int, int] = (238, 236, 228),
    rotate_cw: bool = False,
) -> bytes:
    """Render a synthetic paper receipt centred on a dark coloured background with EXIF and ICC."""
    font = ImageFont.load_default(size=24)
    canvas = Image.new("RGB", (900, 900), bg)
    draw = ImageDraw.Draw(canvas)
    paper_box = (220, 60, 680, 840)
    draw.rectangle(paper_box, fill=paper)
    y = 95
    for line in lines:
        draw.text((255, y), line, fill=(25, 25, 25), font=font)
        y += 40
    if rotate_cw:
        canvas = canvas.rotate(-90, expand=True)

    exif = Image.Exif()
    exif[0x010F] = "TestCamera"
    exif[0x8825] = {2: (50.0, 0.0, 0.0)}  # GPSInfo tag
    buf = BytesIO()
    canvas.save(buf, format="JPEG", quality=95, exif=exif.tobytes(), icc_profile=_FAKE_ICC)
    return buf.getvalue()


@pytest.mark.ocr
def test_redact_blanks_paper_interior_only_and_strips_exif(tmp_path: Path) -> None:
    raw = _receipt_on_background(
        [
            "LIDL MARKT",
            "Customer Anna Muster",
            "EUR",
            "Milch 1,19 A",
            "Butter 2,29 A",
            "SUMME EUR 3,48",
            "Geg. Mastercard EUR 3,48",
            "PAN 4111222233334444",
            "Terminal 99887766",
            "TSE Signatur ABCDEF99",
        ]
    )
    result = redact_receipt_bytes(raw)
    out = tmp_path / "redacted.jpg"
    save_redacted(result, out)

    assert result.remaining_below_cut == []
    assert result.cut_y_at_x0 is not None
    assert result.rotation_ccw == 0

    saved = Image.open(out)
    assert len(saved.getexif()) == 0
    assert saved.info.get("icc_profile") == _FAKE_ICC

    # Background pixels outside the receipt on the left and right below the total stay intact.
    left_bg = saved.getpixel((60, 700))
    right_bg = saved.getpixel((840, 700))
    assert isinstance(left_bg, tuple) and isinstance(right_bg, tuple)
    assert left_bg[2] > left_bg[0] + 30
    assert right_bg[2] > right_bg[0] + 30

    # OCR after redaction keeps the items and drops both the footer and customer line.
    ocr_text = photo.photo_text([out.read_bytes()])
    assert "4111222233334444" not in ocr_text
    assert "99887766" not in ocr_text
    assert "ABCDEF99" not in ocr_text
    assert "Anna" not in ocr_text
    parsed = parse_generic(ocr_text)
    assert [(line.name, line.units) for line in parsed.lines] == [("MILCH", 1), ("BUTTER", 1)]


@pytest.mark.ocr
def test_redact_stops_at_the_paper_bottom_above_a_pale_patch(tmp_path: Path) -> None:
    raw = _receipt_on_background(["Milch 1,19 A", "Butter 2,29 A", "SUMME: 3,48", "PAN 4111"])
    image = Image.open(BytesIO(raw))
    ImageDraw.Draw(image).rectangle((220, 880, 680, 899), fill=(238, 236, 228))
    buf = BytesIO()
    image.save(buf, format="JPEG", quality=95)

    out = tmp_path / "redacted.jpg"
    save_redacted(redact_receipt_bytes(buf.getvalue()), out)

    table = Image.open(out).getpixel((450, 862))
    assert isinstance(table, tuple)
    assert table[2] > table[0] + 30


@pytest.mark.ocr
def test_redact_preserves_sideways_orientation_and_background(tmp_path: Path) -> None:
    raw = _receipt_on_background(
        [
            "LIDL MARKT",
            "EUR",
            "Milch 1,19 A",
            "Butter 2,29 A",
            "SUMME EUR 3,48",
            "Terminal 11223344",
        ],
        rotate_cw=True,
    )
    result = redact_receipt_bytes(raw)
    out = tmp_path / "sideways.jpg"
    save_redacted(result, out)

    assert result.rotation_ccw == 90
    assert result.remaining_below_cut == []
    ocr_text = photo.photo_text([out.read_bytes()])
    assert "11223344" not in ocr_text
    parsed = parse_generic(ocr_text)
    assert [(line.name, line.units) for line in parsed.lines] == [("MILCH", 1), ("BUTTER", 1)]


def test_add_receipt_cut_accepts_generic_pdf_and_strips_footer() -> None:
    text = (
        "LIDL\n"
        "EUR\n"
        "Milch 1,19 A\n"
        "Butter 2,29 A\n"
        "Zwischensumme 3,48\n"
        "Zu zahlen 3,48 EUR\n"
        "PAN 4111222233334444\n"
        "TSE Signatur XYZ\n"
    )
    trimmed = cut(text)
    assert "Zu zahlen 3,48 EUR" in trimmed
    assert "4111222233334444" not in trimmed
    assert "TSE Signatur" not in trimmed
