import type { Pixels } from "./findReceipt";
import { flatSize, frame, homography, project, type Quad } from "./quad";

/**
 * The part of `image` inside `quad` drawn as a flat, upright-edged sheet, at most `longEdge`
 * on its long edge: each output pixel is looked up where it lies in the photo, between the
 * four nearest pixels.
 */
export function flatten(image: Pixels, quad: Quad, longEdge: number): Pixels {
  const { width, height } = flatSize(quad, longEdge);
  const toPhoto = homography(frame(width, height), quad);
  const out = new Uint8ClampedArray(width * height * 4);
  const { data } = image;
  const maxX = image.width - 1;
  const maxY = image.height - 1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = project(toPhoto, { x: x + 0.5, y: y + 0.5 });
      const sx = Math.min(maxX, Math.max(0, at.x - 0.5));
      const sy = Math.min(maxY, Math.max(0, at.y - 0.5));
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = Math.min(maxX, x0 + 1);
      const y1 = Math.min(maxY, y0 + 1);
      const fx = sx - x0;
      const fy = sy - y0;
      const a = (y0 * image.width + x0) * 4;
      const b = (y0 * image.width + x1) * 4;
      const c = (y1 * image.width + x0) * 4;
      const d = (y1 * image.width + x1) * 4;
      const o = (y * width + x) * 4;
      for (let k = 0; k < 3; k++) {
        const top = (data[a + k] as number) * (1 - fx) + (data[b + k] as number) * fx;
        const bottom = (data[c + k] as number) * (1 - fx) + (data[d + k] as number) * fx;
        out[o + k] = top * (1 - fy) + bottom * fy;
      }
      out[o + 3] = 255;
    }
  }
  return { width, height, data: out };
}
