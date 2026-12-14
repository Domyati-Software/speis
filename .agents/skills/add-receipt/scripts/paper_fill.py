"""Replace a traced area with a smooth estimate of local paper colour."""

import json
import sys
from math import ceil
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

from scripts.redact_receipt import redact_receipt_bytes, save_redacted


def paint_paper(
    image: Image.Image,
    polygon: list[tuple[int, int]],
    *,
    tile: tuple[int, int],
    percentile: int,
) -> None:
    """Paint an opaque polygon in place, in the returned redaction image's coordinates."""
    if len(polygon) < 3 or min(tile) <= 0:
        raise ValueError("Supply at least three vertices and a positive tile size.")
    mask = Image.new("L", image.size)
    ImageDraw.Draw(mask).polygon(polygon, fill=255)
    if not mask.getbbox():
        raise ValueError("The polygon is outside the photo.")
    inside = np.asarray(mask) > 0
    rgb = np.asarray(image)
    dx, dy = tile
    cols, rows = ceil(image.width / dx), ceil(image.height / dy)
    colours = np.zeros((rows, cols, 3), dtype=np.uint8)
    sampled = np.zeros((rows, cols), dtype=bool)
    for y, x in np.ndindex(rows, cols):
        area = np.s_[y * dy : (y + 1) * dy, x * dx : (x + 1) * dx]
        pixels = rgb[area][inside[area]]
        # Ignore thin slivers along the boundary that might capture only one stroke.
        if len(pixels) >= dx * dy / 4:
            colours[y, x] = np.percentile(pixels, percentile, axis=0)
            sampled[y, x] = True

    # Extend the lighting past the polygon so interpolation never samples the background.
    for _ in range(2):
        known = sampled.copy()
        for y, x in np.argwhere(~known):
            area = np.s_[max(0, y - 1) : y + 2, max(0, x - 1) : x + 2]
            if known[area].any():
                colours[y, x] = colours[area][known[area]].mean(axis=0)
                sampled[y, x] = True

    size = cols * dx, rows * dy
    coverage = Image.fromarray(sampled.astype(np.uint8) * 255).resize(
        size, Image.Resampling.BILINEAR
    )
    if (np.asarray(coverage)[: image.height, : image.width][inside] != 255).any():
        raise ValueError("Too little paper in the polygon. Use a solid paper fill for thin areas.")
    surface = Image.fromarray(colours).resize(size, Image.Resampling.BILINEAR)
    image.paste(surface.crop((0, 0, *image.size)), mask=mask)


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit("Usage: paper_fill.py ORIGINAL MASK.json NEW_OUTPUT.jpg")
    source, settings, output = map(Path, sys.argv[1:])
    if output.exists() or output.resolve().is_relative_to(Path(__file__).resolve().parents[4]):
        sys.exit("Choose a new file outside the repository.")
    recipe = json.loads(settings.read_text())
    result = redact_receipt_bytes(
        source.read_bytes(), skip_below_total=True, blank_boxes=recipe.get("boxes", [])
    )
    paint_paper(
        result.image,
        [tuple(p) for p in recipe["polygon"]],
        tile=recipe["tile"],
        percentile=recipe["percentile"],
    )
    save_redacted(result, output)
