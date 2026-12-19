import type { Point } from "./quad";

/** RGBA pixels, like `ImageData`. */
export type Pixels = { width: number; height: number; data: Uint8ClampedArray<ArrayBuffer> };

export type Grid = {
  columns: number;
  rows: number;
  size: number;
  /** The colour of each cell's paper: its pixels that are not ink. */
  color: Float32Array;
  /** The share of each cell that is ink. */
  ink: Float32Array;
  /** The sharpest step between neighbouring pixels in each cell. */
  sharp: Float32Array;
};

// The image is looked at as a grid of cells about this many across its long edge, so the
// same rules hold for a 320 px frame and a full photo.
const CELLS = 96;
// A pixel is ink when it is this much darker than the paper around it, in 0 to 255, and at
// least a fifth darker. The paper around it is what is left with strokes up to a cell wide
// closed over, so the dark table along a sheet's bright edge is no ink.
const INK = 24;

export const clamp = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v));

export function cells(image: Pixels): Grid {
  const { width, height, data } = image;
  const size = Math.max(1, Math.round(Math.max(width, height) / CELLS));
  const columns = Math.ceil(width / size);
  const rows = Math.ceil(height / size);
  const luma = new Float32Array(width * height);
  for (let i = 0; i < width * height; i++) {
    luma[i] = lumaOf(data, i);
  }
  const paper = closing(luma, width, height, Math.max(2, Math.round(size * 0.75)));
  const sums = new Float32Array(columns * rows * 4);
  const ink = new Float32Array(columns * rows);
  const sharp = new Float32Array(columns * rows);
  const smooth = boxBlur(luma, width, height, 1);
  const counts = new Float32Array(columns * rows);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const cell = Math.floor(y / size) * columns + Math.floor(x / size);
      counts[cell] = (counts[cell] as number) + 1;
      if (x > 0 && y > 0) {
        const step =
          Math.abs((smooth[i] as number) - (smooth[i - 1] as number)) +
          Math.abs((smooth[i] as number) - (smooth[i - width] as number));
        if (step > (sharp[cell] as number)) sharp[cell] = step;
      }
      const dark =
        (paper[i] as number) - (luma[i] as number) > Math.max(INK, (paper[i] as number) * 0.2);
      if (dark) {
        ink[cell] = (ink[cell] as number) + 1;
        continue;
      }
      sums[cell * 4] = (sums[cell * 4] as number) + (data[i * 4] as number);
      sums[cell * 4 + 1] = (sums[cell * 4 + 1] as number) + (data[i * 4 + 1] as number);
      sums[cell * 4 + 2] = (sums[cell * 4 + 2] as number) + (data[i * 4 + 2] as number);
      sums[cell * 4 + 3] = (sums[cell * 4 + 3] as number) + 1;
    }
  }
  const color = new Float32Array(columns * rows * 3);
  for (let cell = 0; cell < columns * rows; cell++) {
    const n = sums[cell * 4 + 3] as number;
    for (let c = 0; c < 3; c++) color[cell * 3 + c] = n ? (sums[cell * 4 + c] as number) / n : 0;
    ink[cell] = (ink[cell] as number) / Math.max(1, counts[cell] as number);
  }
  return { columns, rows, size, color, ink, sharp };
}

/** The image with dark marks up to `radius` * 2 pixels wide filled with what is around them:
 * the darkest of the lightest within `radius`, along rows then columns. */
function closing(values: Float32Array, width: number, height: number, radius: number) {
  const pass = (from: Float32Array, lightest: boolean, step: number, length: number) => {
    const to = new Float32Array(from.length);
    const lines = from.length / length;
    const stride = step === 1 ? length : 1;
    for (let line = 0; line < lines; line++) {
      const base = line * stride;
      for (let i = 0; i < length; i++) {
        let best = from[base + i * step] as number;
        const low = Math.max(0, i - radius);
        const high = Math.min(length - 1, i + radius);
        for (let j = low; j <= high; j++) {
          const v = from[base + j * step] as number;
          if (lightest ? v > best : v < best) best = v;
        }
        to[base + i * step] = best;
      }
    }
    return to;
  };
  const lightest = pass(pass(values, true, 1, width), true, width, height);
  return pass(pass(lightest, false, 1, width), false, width, height);
}

/** A box blur of `radius` by running sums, along rows then columns. */
function boxBlur(values: Float32Array, width: number, height: number, radius: number) {
  const pass = (
    from: Float32Array,
    length: number,
    lines: number,
    stride: number,
    step: number,
  ) => {
    const to = new Float32Array(from.length);
    for (let line = 0; line < lines; line++) {
      const base = line * stride;
      let sum = 0;
      let n = 0;
      for (let i = 0; i < Math.min(radius, length); i++) {
        sum += from[base + i * step] as number;
        n++;
      }
      for (let i = 0; i < length; i++) {
        const add = i + radius;
        if (add < length) {
          sum += from[base + add * step] as number;
          n++;
        }
        const drop = i - radius - 1;
        if (drop >= 0) {
          sum -= from[base + drop * step] as number;
          n--;
        }
        to[base + i * step] = sum / n;
      }
    }
    return to;
  };
  return pass(pass(values, width, height, width, 1), height, width, 1, width);
}

/** The difference in tint, even if part of the paper falls in shadow. */
export function chroma(a: number[], b: number[]): number {
  const r = (a[0] as number) - (b[0] as number);
  const g = (a[1] as number) - (b[1] as number);
  const blue = (a[2] as number) - (b[2] as number);
  return Math.max(r, g, blue) - Math.min(r, g, blue);
}

/** The colour of the cell that holds `p`, or null outside the image. */
export function colorAt({ columns, rows, color }: Grid, p: Point): number[] | null {
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  if (x < 0 || y < 0 || x >= columns || y >= rows) return null;
  const cell = y * columns + x;
  return [color[cell * 3], color[cell * 3 + 1], color[cell * 3 + 2]] as number[];
}

/** How far the colour of `cell` is from `other`. */
export const toColor = (color: Float32Array, cell: number, other: readonly number[]) =>
  Math.hypot(
    (color[cell * 3] as number) - (other[0] as number),
    (color[cell * 3 + 1] as number) - (other[1] as number),
    (color[cell * 3 + 2] as number) - (other[2] as number),
  );

/** How far the colours of two cells are apart. */
export const toCell = (color: Float32Array, a: number, b: number) =>
  Math.hypot(
    (color[a * 3] as number) - (color[b * 3] as number),
    (color[a * 3 + 1] as number) - (color[b * 3 + 1] as number),
    (color[a * 3 + 2] as number) - (color[b * 3 + 2] as number),
  );

export const dist = (a: readonly number[], b: readonly number[]) =>
  Math.hypot(
    (a[0] as number) - (b[0] as number),
    (a[1] as number) - (b[1] as number),
    (a[2] as number) - (b[2] as number),
  );

export const median = (values: number[]) => quantile(Float32Array.from(values), 0.5);

/** The value that a share `q` of `values` lies below. */
export function quantile(values: Float32Array, q: number): number {
  const sorted = values.slice().sort();
  return sorted[Math.floor(sorted.length * q)] as number;
}

/** The brightness of the colour at `at` in RGB(A) `values` that hold `stride` numbers a colour. */
export const lumaOf = (values: ArrayLike<number>, at: number, stride = 4) =>
  0.299 * (values[at * stride] as number) +
  0.587 * (values[at * stride + 1] as number) +
  0.114 * (values[at * stride + 2] as number);

export function dilate(mask: Uint8Array, columns: number, rows: number, by: number): Uint8Array {
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      if (!mask[y * columns + x]) continue;
      for (let dy = -by; dy <= by; dy++) {
        for (let dx = -by; dx <= by; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx >= 0 && ny >= 0 && nx < columns && ny < rows) out[ny * columns + nx] = 1;
        }
      }
    }
  }
  return out;
}

/** The cells reachable from `start` through neighbours that `joins` lets in, marked with `id`. */
export function flood(
  columns: number,
  rows: number,
  start: number,
  label: Int32Array,
  id: number,
  joins: (from: number, to: number) => boolean,
): number[] {
  const found = [start];
  label[start] = id;
  for (let i = 0; i < found.length; i++) {
    const cell = found[i] as number;
    const x = cell % columns;
    const y = (cell - x) / columns;
    const next = [
      x > 0 ? cell - 1 : -1,
      x < columns - 1 ? cell + 1 : -1,
      y > 0 ? cell - columns : -1,
      y < rows - 1 ? cell + columns : -1,
    ];
    for (const to of next) {
      if (to < 0 || label[to] !== -1 || !joins(cell, to)) continue;
      label[to] = id;
      found.push(to);
    }
  }
  return found;
}
