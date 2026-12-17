"""Redact a receipt photo for the public corpus. See `speis.receipts.redact` for what it blanks.

Where that fill spills off the paper or leaves print, `--fill-polygon MASK.json` paints a traced
polygon instead: `{"polygon": [[x, y], ...], "tile": [w, h], "percentile": 80}` in the output's
pixels. Each tile of the polygon takes the percentile of its paper's colour, so shade and folds
survive and no stroke of print does.

uv run python scripts/redact_receipt.py <input-image> <output-image> [options]
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from collections.abc import Sequence
from pathlib import Path

from PIL import Image, ImageDraw

from speis.receipts.redact import RedactionResult, encoded, redact_receipt_bytes


def paint_paper(
    image: Image.Image,
    polygon: Sequence[tuple[float, float]],
    *,
    tile: tuple[int, int],
    percentile: float,
) -> None:
    """Paint the polygon opaque in place with the paper's light, as `--fill-polygon` describes."""
    mask = Image.new("L", image.size)
    if len(polygon) >= 3:
        ImageDraw.Draw(mask).polygon(list(polygon), fill=255)
    if min(tile) <= 0 or not mask.getbbox():
        raise ValueError("Supply a polygon on the photo and a positive tile size.")
    dx, dy = tile
    cols, rows = math.ceil(image.width / dx), math.ceil(image.height / dy)
    colours: dict[tuple[int, int], tuple[int, ...]] = {}
    for row in range(rows):
        for col in range(cols):
            box = (
                col * dx,
                row * dy,
                min(image.width, (col + 1) * dx),
                min(image.height, (row + 1) * dy),
            )
            pixels = image.crop(box).get_flattened_data()
            inside = [
                px for px, m in zip(pixels, mask.crop(box).get_flattened_data(), strict=True) if m
            ]
            # A sliver along the polygon's edge may hold a single stroke of print.
            if len(inside) >= dx * dy / 4:
                colours[row, col] = tuple(
                    sorted(channel)[round(percentile / 100 * (len(inside) - 1))]
                    for channel in zip(*inside, strict=True)
                )
    # Carry the light two tiles past the polygon, so blending never reaches the background.
    for _ in range(2):
        known = dict(colours)
        for row in range(rows):
            for col in range(cols):
                near = [
                    known[r, c]
                    for r in range(row - 1, row + 2)
                    for c in range(col - 1, col + 2)
                    if (r, c) in known
                ]
                if (row, col) not in known and near:
                    colours[row, col] = tuple(
                        round(sum(channel) / len(near)) for channel in zip(*near, strict=True)
                    )
    surface = Image.new("RGB", (cols, rows))
    covered = Image.new("L", (cols, rows))
    for (row, col), colour in colours.items():
        surface.putpixel((col, row), colour)
        covered.putpixel((col, row), 255)
    size, frame = (cols * dx, rows * dy), (0, 0, image.width, image.height)
    covered = covered.resize(size, Image.Resampling.BILINEAR).crop(frame)
    if any(
        m and c != 255
        for m, c in zip(mask.get_flattened_data(), covered.get_flattened_data(), strict=True)
    ):
        raise ValueError("Too little paper in the polygon: paint thin strips with --blank-box.")
    image.paste(surface.resize(size, Image.Resampling.BILINEAR).crop(frame), mask=mask)


def save_redacted(result: RedactionResult, output: Path, *, quality: int = 92) -> None:
    """Save without EXIF/GPS while preserving the ICC colour profile."""
    output.parent.mkdir(parents=True, exist_ok=True)
    if output.suffix.lower() in {".jpg", ".jpeg"}:
        output.write_bytes(encoded(result, quality=quality))
    elif result.icc_profile:
        result.image.save(output, icc_profile=result.icc_profile)
    else:
        result.image.save(output)


def _parse_box(spec: str) -> tuple[float, float, float, float]:
    parts = [float(p.strip()) for p in spec.split(",")]
    if len(parts) != 4:
        raise argparse.ArgumentTypeError("box must be x0,y0,x1,y1")
    return (parts[0], parts[1], parts[2], parts[3])


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="Original receipt photo or screenshot")
    parser.add_argument("output", type=Path, help="Where to write the redacted image")
    parser.add_argument(
        "--after",
        help="Regex matching the last line to keep before blanking the receipt interior below it",
    )
    parser.add_argument(
        "--cut-fraction",
        type=float,
        help="Explicit vertical cut fraction in upright coordinates (0.0-1.0)",
    )
    parser.add_argument(
        "--blank-text",
        action="append",
        default=[],
        help="Extra regex for OCR boxes above the cut line to blank (repeatable)",
    )
    parser.add_argument(
        "--blank-box",
        action="append",
        type=_parse_box,
        default=[],
        help="Extra upright rectangle x0,y0,x1,y1 (fractions 0-1 or pixels) to blank (repeatable)",
    )
    parser.add_argument(
        "--skip-below-total",
        action="store_true",
        help="Only strip EXIF and apply box/pattern redactions without blanking below total",
    )
    parser.add_argument(
        "--fill-polygon",
        type=Path,
        help="JSON mask of a traced polygon to paint with the paper's light instead of blanking "
        "below the total",
    )
    args = parser.parse_args(argv)
    mask = json.loads(args.fill_polygon.read_text()) if args.fill_polygon else None

    result = redact_receipt_bytes(
        args.input.read_bytes(),
        after_pattern=args.after,
        cut_fraction=args.cut_fraction,
        blank_patterns=args.blank_text,
        blank_boxes=args.blank_box,
        skip_below_total=args.skip_below_total or mask is not None,
    )
    if mask is not None:
        paint_paper(
            result.image,
            [(x, y) for x, y in mask["polygon"]],
            tile=(mask["tile"][0], mask["tile"][1]),
            percentile=mask["percentile"],
        )
    save_redacted(result, args.output)
    print(f"wrote {args.output} ({result.image.width}x{result.image.height})")
    print(f"icc_profile: {'preserved' if result.icc_profile else 'none'}, exif: stripped")
    print(f"rotation_ccw: {result.rotation_ccw}, blanked_boxes: {len(result.blanked_boxes)}")
    if result.cut_y_at_x0 is None and not args.skip_below_total and mask is None:
        print("WARNING: no total line found; nothing below total was blanked", file=sys.stderr)
    if result.remaining_below_cut:
        print(
            f"WARNING: OCR still found text below cut line: {result.remaining_below_cut}",
            file=sys.stderr,
        )
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
