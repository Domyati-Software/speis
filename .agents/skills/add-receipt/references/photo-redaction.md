# Redacting a photographed receipt

## Trace the paper when the automatic fill misses

Start again from the original in step 3. A second pass over a spill cannot recover the hand or the background underneath it.

1. Use the full-resolution photo as displayed after EXIF orientation. Start just below the last safe line. Trace a closed polygon a few pixels inside the paper, leaving a margin around every sensitive mark. Follow folds and both curved sides. Cut in around fingers. Keep the actual paper edge visible.
2. Where the **paper continues beyond the frame**, take the mask all the way to the final pixel. A narrow strip at the bottom of the zoomed Nahkauf photo still contained a TSE signature. Where the **paper ends in the frame**, follow its edge from the inside.
3. Keep the coordinates outside Git. For example, a hypothetical 1000 × 1600 photo with a finger on the left could use this `$work/mask.json`. Replace the points for every photo. Optional `boxes` cover isolated identifiers elsewhere, using the redaction CLI's upright rectangle coordinates.

```json
{
  "polygon": [[220, 720], [778, 736], [810, 1500], [205, 1510],
              [213, 1120], [302, 1100], [310, 1040], [216, 1010]],
  "tile": [64, 64],
  "percentile": 80,
  "boxes": []
}
```

From `backend/`, run the [paper fill helper](../scripts/paper_fill.py) with a fresh output name. It calls `redact_receipt_bytes(..., skip_below_total=True)`, applies the polygon and saves a draft. The polygon and boxes must cover **all** sensitive material.

```sh
candidate="$work/traced-1.jpg"
PYTHONPATH=. uv run python ../.agents/skills/add-receipt/scripts/paper_fill.py \
  "$original" "$work/mask.json" "$candidate"
```

### How the lighting survives

Each tile contributes one RGB colour from inside the polygon. The percentile is taken separately per channel. A higher percentile favours light paper over dark ink. The helper extends neighbouring colours into empty cells, interpolates the colour grid bilinearly and pastes it through a fully opaque binary mask. Only the estimated lighting varies across the replacement. Never blur, pixelate or feather the original lettering into the result.

Choose tiles large enough to span several characters. If print or a dense code dominates a tile, cover it first with a solid local paper colour using `boxes`. Inspect the result at higher contrast. Enlarge tiles if strokes or code patterns show through. If a shadow boundary looks too coarse, try narrower tiles across the shadow while keeping them long along it. Use a solid paper colour for narrow strips.

These settings worked on the 1504 × 2000 Nahkauf photos. They illustrate how the lighting and framing change the choice.

| Photo | Tile in pixels | Percentile | Mask detail |
| --- | ---: | ---: | --- |
| Street | 34 × 34 | 65 | Follow the thumb under the diagonal shadow. |
| Hand | 80 × 80 | 50 | Follow the curl above the jacket and around the fingers. |
| Zoomed | 96 × 48 | 75 | Reach the bottom of the frame. |
| Flat | 32 × 32 | 90 | Leave the flared bottom edge visible. |

## Check the saved file

From `backend/`, set `candidate` to the actual draft you plan to use. Keep the transcript private. Compare it with the original's purchased rows, counts, prices and total, and inspect anything read below the last safe line.

```sh
uv run python - "$original" "$candidate" > "$work/ocr.txt" <<'PY'
import sys
from pathlib import Path
from PIL import Image, ImageOps
from speis.receipts.photo import photo_text

source, saved = map(Path, sys.argv[1:])
with Image.open(source) as before, Image.open(saved) as after:
    assert after.size == ImageOps.exif_transpose(before).size
    assert not after.getexif()
    assert after.info.get("icc_profile") == before.info.get("icc_profile")
print(photo_text([saved.read_bytes()]))
PY
```

Repeat the visual and [browser border checks](../SKILL.md#3-redact-sensitive-data-while-preserving-structure) on this same file. Pass only the reviewed file to `add_receipt.py`, which copies image bytes verbatim. Compare the copy with `cmp` before staging.

### If JPEG compression changes OCR

Re-encoding can change small print above the mask. First try the source JPEG's quantisation tables and chroma subsampling. Keep only the ICC profile from its metadata. Recheck the saved result.

For Nahkauf an additional local libjpeg pass preserved the original compressed blocks outside the replaced areas. This optimisation is separate from the fill helper. Only use it when the two JPEGs have identical pixel alignment, orientation, dimensions, sampling and quantisation tables. Start from the clean JPEG. Use the union of **all** redactions, including automatic boxes. Copy original DCT coefficients only for blocks completely disjoint from that union. With 4:2:0 sampling a luma block covers 8 × 8 pixels and a chroma block covers 16 × 16. Keep the clean version of every touching block. If the full mask or alignment is uncertain, skip this optimisation. Repeat all saved-file checks.
