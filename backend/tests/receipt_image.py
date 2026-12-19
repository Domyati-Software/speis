"""Render a sharp receipt fixture with the font and spacing used by the upload test."""

from io import BytesIO

from PIL import Image, ImageDraw, ImageFont


def photo(text: str) -> bytes:
    lines = text.splitlines()
    font = ImageFont.load_default(size=36)
    width = max(1100, 80 + int(max(map(font.getlength, lines))))
    image = Image.new("RGB", (width, 60 + 48 * len(lines)), "white")
    draw = ImageDraw.Draw(image)
    for i, line in enumerate(lines):
        draw.text((40, 30 + 48 * i), line, fill="black", font=font)
    out = BytesIO()
    image.save(out, "JPEG", quality=90)
    return out.getvalue()
