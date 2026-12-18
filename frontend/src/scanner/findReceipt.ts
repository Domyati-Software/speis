import { cellHull, enclosingQuad, grow, minAreaRect, sidesOf } from "./outline";
import { area, convex, frame, inQuad, type Point, type Quad } from "./quad";

/** RGBA pixels, like `ImageData`. */
export type Pixels = { width: number; height: number; data: Uint8ClampedArray<ArrayBuffer> };

/** Where the receipt is, and how it was found: by the edge of its paper, or by its print when
 * the paper looks too much like what it lies on. */
export type Found = { quad: Quad; by: "paper" | "print" };

// The image is looked at as a grid of cells about this many across its long edge, so the
// same rules hold for a 320 px frame and a full photo.
const CELLS = 96;
// A pixel is ink when it is this much darker than the paper around it, in 0 to 255, and at
// least a fifth darker. The paper around it is what is left with strokes up to a cell wide
// closed over, so the dark table along a sheet's bright edge is no ink.
const INK = 24;
// A cell is print when at least this share of it is ink. Blank paper has none, and a line of
// receipt text a cell tall covers about a fifth.
const PRINT = 0.05;
// Print is dark marks on paper, and paper is light: a print cell's paper is at least this share
// as bright as the brightest paper in view. Stars on a dark mat, a sharpened photo's halo along
// the receipt's edge and the legends of a keyboard have dark marks between light ones, on dark.
const LIGHT = 0.6;
// The paper grows from cell to cell while the next differs from it by less than `STEP`, or by
// less than `EDGE_STEP` across a sharp edge, and from the colour of the paper by less than
// `DRIFT`. Shade changes slowly over a sheet, and its edge is sharp even where the table has
// almost the colour of the paper.
const STEP = 18;
const EDGE_STEP = 6;
const DRIFT = 80;
// Shade darkens paper but keeps its hue: the paper grows into cells down to this share of its
// brightness whose colour, brought back to the paper's brightness, differs from it by less than
// `HUE`, in 0 to 255.
const SHADE = 0.5;
const HUE = 14;
// The steps above are tried at these scales.
const STRICTNESS = [0.5, 0.75, 1, 1.4];
// A cell holds a sharp edge when neighbouring pixels in it differ by this much.
const SHARP = 28;
// A sheet is convex: what grew must fill most of its outline, and its four sides most of that.
const SOLID = 0.86;
// A hand on the sheet or holding it hides part of it: what grew may fill as little as this share
// of its outline and still be the sheet.
const OCCLUDED = 0.6;
// A sheet ends at an edge: the colour changes across its outline by at least this much. A flood
// that ran over a pale table ends at none.
const CLEAR = 40;
// Marks lie on two grounds when some lie on a colour this far from the one most ink lies on.
const APART = 40;
// A side of the sheet's outline moves at most this many cells to the paper's edge, where the
// colour changes by at least `EDGE`.
const SNAP = 2;
const EDGE = 40;
// It moves so far out that this share of the edge along it lies inside: the edge of crumpled or
// torn paper is not straight, and what bulges out of a line through its middle is paper too.
const INSIDE = 0.75;
// Sides that cut no corner off still win when they leave out at most this share of the patch.
const SPILL = 0.005;
// A receipt photographed close fills the frame: the paper grows over more than `FILLS` of it,
// with no edge in view, and its print spreads over at least `SPREAD` of the frame. Paper the
// colour of the table grows as far, but only the receipt is printed.
const FILLS = 0.85;
const SPREAD = 0.35;
// A sheet's edge lies outside its print. A side that runs through print, such as along the shade
// of a curled edge rather than the edge itself, moves out past it by at most `BEYOND` cells. It
// runs through print when at least `CUT` cells of print lie beyond it, each with print in the two
// cells inwards from it, and blank paper shows beyond it at least as often: print beyond the side
// is paper's, with the paper's tint to within `TINT` and at least `SHADED` of its brightness.
const BEYOND = 3;
const CUT = 4;
const TINT = 20;
const SHADED = 0.4;
// A sheet holds the print on it. A side that print runs on past even then, such as one along the
// hand that holds the sheet, with no blank paper beyond, cuts rows off: an outline that leaves
// more than this share of the print out is no outline of the sheet, and the print is. On the
// corpus, outlines of the sheet hold at least 98% of the print, and one along a thumb 89%.
const HOLDS = 0.97;
// An outline that covers less than `WEDGE` of its enclosing rectangle is a wedge that a diagonal
// shadow cut out of the sheet, not the sheet seen at an angle.
const WEDGE = 0.7;

type Grid = {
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

/**
 * The receipt in the image, or null when there is no print in it. Paper on a table is a patch of
 * one colour that ends at an edge, whether the paper is white, grey eco paper, or lighter or
 * darker than the table. Print is rows of small dark marks on any paper. The patch of paper
 * around the print is the receipt when it is shaped like a sheet; when it runs into the table,
 * or there is too little contrast to see its edge, the print with a margin is. A table with
 * marks of its own, such as the pores of stone, is told from the paper by which of the two is
 * a sheet. A hand can hide part of the sheet, but a whole sheet on the other ground wins: a
 * tiled floor, its grout for print, grows into a patch with notches too. A receipt photographed
 * close fills the frame, unless the other ground is a whole sheet: then what filled the frame
 * was a speckled table.
 */
export function findReceipt(image: Pixels): Found | null {
  const grid = cells(image);
  const toImage = (q: Quad): Quad =>
    q.map((p) => ({
      x: clamp(p.x * grid.size, 0, image.width),
      y: clamp(p.y * grid.size, 0, image.height),
    })) as Quad;
  let fallback: Quad | null = null;
  let best: { quad: Quad; whole: boolean; weak: number } | null = null;
  let fills = false;
  for (const marks of byGround(grid, marked(grid))) {
    const print = printRegion(grid, marks);
    if (!print) continue;
    const sheet = sheetAround(grid, print);
    if (sheet === "fills") {
      fills = true;
    } else if (sheet) {
      if (!best) {
        best = sheet;
      } else {
        const clear = sheet.whole && sheet.weak >= CLEAR;
        const bestClear = best.whole && best.weak >= CLEAR;
        if (clear !== bestClear ? clear : sheet.weak > best.weak) best = sheet;
      }
    }
    fallback ??= print.quad;
  }
  if (best && (best.whole || !fills)) return { quad: toImage(best.quad), by: "paper" };
  if (fills) return { quad: toImage(frame(grid.columns, grid.rows)), by: "paper" };
  return fallback && { quad: toImage(fallback), by: "print" };
}

type Print = { cells: number[]; near: number[]; quad: Quad; spread: number };
type Sheet = { quad: Quad; edge: number; weak: number; solid: number };

/** The sheet of paper that the print lies on, whether no hand hides part of it, "fills" when the
 * paper fills the frame, or null when no patch around the print is a sheet. */
function sheetAround(
  grid: Grid,
  print: Print,
): { quad: Quad; whole: boolean; weak: number } | "fills" | null {
  // A strict flood stops at a faint edge, and a loose one crosses into a table of nearly the
  // paper's colour, so its outline no longer runs along the paper's edge and the colour barely
  // changes across it. Of the floods shaped like a sheet with about the clearest outline, the
  // smallest one wins, or a looser one that is barely larger, since a loose flood also reaches
  // the shaded corners of a curled receipt.
  // The paper's colour is the median of the print cells' non-ink pixels.
  const seeds = print.cells.filter((cell) => (grid.ink[cell] as number) < 0.5);
  if (seeds.length === 0) return null;
  const seed = [0, 1, 2].map((c) =>
    median(seeds.map((cell) => grid.color[cell * 3 + c] as number)),
  );
  const sheets: Sheet[] = [];
  let fills = false;
  for (const strictness of STRICTNESS) {
    const sheet = paperQuad(grid, print.near, seeds, seed, strictness);
    if (sheet === "fills") fills = true;
    else if (sheet) sheets.push(sheet);
  }
  if (!sheets.length && fills && print.spread >= SPREAD) return "fills";
  // A hand can hide part of a sheet. A fuller patch carries more evidence of its outline.
  const whole = sheets.filter((sheet) => sheet.solid >= SOLID);
  const candidates = whole.length ? whole : sheets;
  const clearest = Math.max(...candidates.map((sheet) => sheet.edge));
  const clear = candidates.filter((sheet) => sheet.edge >= clearest * 0.85);
  const smallest = Math.min(...clear.map((sheet) => area(sheet.quad)));
  const best = clear
    .filter((sheet) => area(sheet.quad) <= smallest * 1.3)
    .reduce<Sheet | null>(
      (most, sheet) => (!most || area(sheet.quad) > area(most.quad) ? sheet : most),
      null,
    );
  if (!best) return null;
  const edged = onEdges(grid, best.quad);
  const quad = longEdges(grid, toFrame(grid, edged, seed), seed);
  // Flattening a wedge as the sheet would stretch the print left in it.
  const rect = minAreaRect(quad);
  const sheet = area(quad) < WEDGE * area(rect) ? rect : quad;
  const outline = aroundPrint(grid, sheet, seed);
  if (holds(grid, outline, print.cells) < HOLDS) return null;
  return { quad: outline, whole: whole.length > 0, weak: best.weak };
}

/** The quad with each side that runs through print moved out past it. A row of print runs on
 * across the side; a speck on the table, or the dark line along the paper's edge, has no print
 * inwards of it, and a speckled table shows no blank paper between its specks. */
function aroundPrint(grid: Grid, quad: Quad, paper: number[]): Quad {
  const dim = lumaOf(paper, 0, 3) * SHADED;
  /** The cell at `p` when it is paper, with print on it or blank, or -1. */
  const paperAt = (p: Point, printed: boolean) => {
    const rgb = colorAt(grid, p);
    if (!rgb || lumaOf(rgb, 0, 3) < dim || chroma(rgb, paper) > TINT) return -1;
    const cell = Math.floor(p.y) * grid.columns + Math.floor(p.x);
    const share = grid.ink[cell] as number;
    return (printed ? share >= PRINT && share < 0.6 : share < PRINT) ? cell : -1;
  };
  const lines = quad.map((a, i): [Point, Point] => {
    const b = quad[(i + 1) % 4] as Point;
    const along = side(a, b);
    // Places half a cell apart along the side, and a quarter cell apart across it.
    const places = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) * 2);
    let moved = 0;
    while (moved < BEYOND) {
      let reach = moved;
      const cut = new Set<number>();
      const blank = new Set<number>();
      for (let k = 0; k <= places; k++) {
        const t = k / places;
        for (let out = moved + 0.25; out <= moved + 1; out += 0.25) {
          const at = along(t, out);
          const empty = paperAt(at, false);
          if (empty >= 0) blank.add(empty);
          const cell = paperAt(at, true);
          if (
            cell < 0 ||
            paperAt(along(t, out - 1), true) < 0 ||
            paperAt(along(t, out - 2), true) < 0
          )
            continue;
          cut.add(cell);
          reach = Math.max(reach, out + 0.5);
        }
      }
      if (cut.size < CUT || blank.size < cut.size) break;
      moved = Math.min(reach, BEYOND);
    }
    return [along(0, moved), along(1, moved)];
  });
  const corners = lines.map((line, i) => {
    const before = lines[(i + 3) % 4] as [Point, Point];
    return meet(before[0], before[1], line[0], line[1]) ?? (quad[i] as Point);
  }) as Quad;
  return convex(corners) ? corners : quad;
}

const clamp = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v));

function cells(image: Pixels): Grid {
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

/** The cells with print on them: some ink, on light ground. */
function marked(grid: Grid): Uint8Array {
  const { columns, rows, ink, color } = grid;
  const lumas = new Float32Array(columns * rows);
  for (let cell = 0; cell < columns * rows; cell++) lumas[cell] = lumaOf(color, cell, 3);
  const light = quantile(lumas, 0.95) * LIGHT;
  const printed = new Uint8Array(columns * rows);
  for (let cell = 0; cell < columns * rows; cell++) {
    printed[cell] =
      (ink[cell] as number) >= PRINT &&
      (ink[cell] as number) < 0.6 &&
      (lumas[cell] as number) >= light
        ? 1
        : 0;
  }
  return printed;
}

/** The largest patch of the `printed` cells, its cells and the rectangle around it with a
 * margin. Print cells a little apart belong together: the gaps between words and lines are
 * blank. */
function printRegion(grid: Grid, printed: Uint8Array): Print | null {
  const { columns, rows } = grid;
  // Join print a cell apart, then keep the patch with the most print.
  const joined = dilate(printed, columns, rows, 1);
  const label = new Int32Array(columns * rows).fill(-1);
  let best: number[] = [];
  for (let start = 0; start < columns * rows; start++) {
    if (!joined[start] || label[start] !== -1) continue;
    const patch = flood(columns, rows, start, label, start, (_from, to) => joined[to] === 1);
    const print = patch.filter((cell) => printed[cell]);
    if (print.length > best.length) best = print;
  }
  if (best.length < minPrint(grid)) return null;
  const rect = minAreaRect(cellHull(best, columns));
  // Print further apart belongs to the receipt too when it lies about in line with it, such as
  // the column of prices a few spaces right of the names.
  const [tl, tr, br, bl] = rect;
  const cx = (tl.x + tr.x + br.x + bl.x) / 4;
  const cy = (tl.y + tr.y + br.y + bl.y) / 4;
  const around = rect.map((p) => ({ x: cx + (p.x - cx) * 1.4, y: cy + (p.y - cy) * 1.4 })) as Quad;
  const all: number[] = [];
  const near: number[] = [];
  printed.forEach((on, cell) => {
    if (!on) return;
    all.push(cell);
    if (inQuad(around, middleOf(cell, columns))) near.push(cell);
  });
  const spread = area(cellHull(all, columns)) / (columns * rows);
  return { cells: best, near, quad: grow(rect, 1.5), spread };
}

/**
 * The print cells sorted by what they lie on. A stone table has pores and veins and a wooden one
 * has grain: small dark marks on light ground, like print. The marks lie on two grounds when
 * some lie on another colour than the one that half the ink lies on. One of the two is the
 * paper, so the marks are tried twice, each time without those nearer the other ground: first
 * with the ground that holds most of the ink as the paper. Which it is shows in which of them is
 * a sheet.
 */
function byGround(grid: Grid, printed: Uint8Array): Uint8Array[] {
  const { color, ink } = grid;
  const ground = (cells: number[]) =>
    [0, 1, 2].map((c) =>
      middle(
        cells.map((cell) => color[cell * 3 + c] as number),
        cells.map((cell) => ink[cell] as number),
      ),
    );
  const marks: number[] = [];
  printed.forEach((on, cell) => {
    if (on) marks.push(cell);
  });
  const first = ground(marks);
  const off = marks.filter((cell) => toColor(color, cell, first) >= APART);
  if (off.length < minPrint(grid)) return [printed];
  const second = ground(off);
  const on = (paper: number[], other: number[]) =>
    printed.map((mark, cell) =>
      mark && toColor(color, cell, paper) <= toColor(color, cell, other) ? 1 : 0,
    );
  return [on(first, second), on(second, first)];
}

/** A receipt shows a few lines at least: fewer cells of print are texture or noise. */
const minPrint = (grid: Grid) => Math.max(12, grid.columns * grid.rows * 0.004);

/** The value that half the `weights` lie below. */
function middle(values: number[], weights: number[]): number {
  const order = values
    .map((_, i) => i)
    .sort((a, b) => (values[a] as number) - (values[b] as number));
  const half = weights.reduce((sum, w) => sum + w, 0) / 2;
  let below = 0;
  for (const i of order) {
    below += weights[i] as number;
    if (below >= half) return values[i] as number;
  }
  return values[order[order.length - 1] as number] as number;
}

/**
 * The sheet's outline with each side laid on the paper's edge. The outline around a flood holds
 * every cell of it and runs along cell borders, so a bulge in a crumpled sheet's edge or a cell
 * of its shadow turns a whole side outwards. At points along a side, the edge is where the
 * colour changes most within `SNAP` cells of it. In each half of the side, the side goes through
 * the place that a share `INSIDE` of those points have their edge within. A half without a clear
 * edge, as along the frame, leaves the side where it is.
 */
function onEdges(grid: Grid, quad: Quad): Quad {
  const lines = quad.map((a, i): [Point, Point] => {
    const b = quad[(i + 1) % 4] as Point;
    const along = side(a, b);
    const halves: [number[], number[]] = [[], []];
    for (let k = 1; k < 16; k++) {
      if (k === 8) continue;
      const steps: [number, number][] = [];
      for (let move = -4; move <= 4; move++) {
        const out = (move * SNAP) / 4;
        const from = colorAt(grid, along(k / 16, out - 1));
        const to = colorAt(grid, along(k / 16, out + 1));
        if (from && to) steps.push([out, dist(from, to)]);
      }
      const clearest = Math.max(0, ...steps.map(([, step]) => step));
      if (clearest < EDGE) continue;
      // The step is about as large wherever one cell is paper and the other is not: the edge
      // is in the middle of those places.
      const clear = steps.filter(([, step]) => step >= clearest * 0.85).map(([out]) => out);
      halves[k < 8 ? 0 : 1].push(clear.reduce((sum, out) => sum + out, 0) / clear.length);
    }
    if (halves[0].length < 4 || halves[1].length < 4) return [a, b];
    // The middles of the halves lie a quarter and three quarters along the side.
    return [
      along(0.25, quantile(Float32Array.from(halves[0]), INSIDE)),
      along(0.75, quantile(Float32Array.from(halves[1]), INSIDE)),
    ];
  });
  const corners = lines.map((line, i) => {
    const before = lines[(i + 3) % 4] as [Point, Point];
    return meet(before[0], before[1], line[0], line[1]) ?? (quad[i] as Point);
  }) as Quad;
  return convex(corners) ? corners : quad;
}

/** A flood can run onto the table or end at a finger. The paper's straight edge leaves a
 * consistent step in colour along a line, even with gaps where the edge is hidden. */
function longEdges(grid: Grid, quad: Quad, paper: number[]): Quad {
  const lengths = quad.map((a, i) => {
    const b = quad[(i + 1) % 4] as Point;
    return Math.hypot(b.x - a.x, b.y - a.y);
  });
  const first =
    (lengths[0] as number) + (lengths[2] as number) >
    (lengths[1] as number) + (lengths[3] as number)
      ? 0
      : 1;
  const across = lengths[(first + 1) % 4] as number;
  const opposite = lengths[(first + 3) % 4] as number;
  const width = (across + opposite) / 2;
  // A sheet's two ends are about as wide. When one is narrower by more than 0.3 of the width, a
  // corner was lost to a hand or the table, and the long side may move out by up to 5 cells.
  const outwardLimit = width - Math.min(across, opposite) > width * 0.3 ? 5 : SNAP;
  // A corner within a cell of the frame was cut off by it; one more than a cell beyond it is
  // where a side that runs out of view was carried on to.
  const atFrame = (p: Point) =>
    p.x <= 1 || p.y <= 1 || p.x >= grid.columns - 1 || p.y >= grid.rows - 1;
  const offFrame = (p: Point) =>
    p.x < -1 || p.y < -1 || p.x > grid.columns + 1 || p.y > grid.rows + 1;
  let result = quad;
  for (const i of [first, first + 2]) {
    const a = result[i] as Point;
    const b = result[(i + 1) % 4] as Point;
    const fit = edgeLine(grid, side(a, b), paper, width, {
      outwardLimit,
      startClipped: atFrame(a),
      endClipped: atFrame(b),
      overhang: offFrame(a) ? 0 : offFrame(b) ? 1 : null,
    });
    if (!fit) continue;
    const p = meet(result[(i + 3) % 4] as Point, a, fit[0], fit[1]);
    const q = meet(b, result[(i + 2) % 4] as Point, fit[0], fit[1]);
    if (!p || !q) continue;
    const moved = [...result] as Quad;
    moved[i] = p;
    moved[(i + 1) % 4] = q;
    if (convex(moved)) result = moved;
  }
  return result;
}

/**
 * A line running along nearby changes in colour, with paper on its inner side, or null when
 * none is clearer than the side itself. Its ends move separately, in half cells, from up to 0.6
 * of the sheet's `width` inwards, past a flood that ran far onto the table, to a quarter of it
 * outwards, or `outwardLimit` cells where the side ends in view.
 */
function edgeLine(
  grid: Grid,
  along: ReturnType<typeof side>,
  paper: number[],
  width: number,
  {
    startClipped,
    endClipped,
    outwardLimit,
    overhang,
  }: {
    startClipped: boolean;
    endClipped: boolean;
    outwardLimit: number;
    overhang: 0 | 1 | null;
  },
): [Point, Point] | null {
  const inward = Math.ceil(width * 0.6);
  const outward = Math.ceil(width / 4);
  // Measure the step at half-cell intervals, once for all lines that pass through it.
  const offsets = (inward + outward) * 2 + 1;
  // The places along the side where the step is measured.
  const steps = 30;
  const evidence = new Float32Array(steps * offsets);
  // Paper in shade keeps at least half its brightness; the inner side of a line on the
  // paper's edge is paper.
  const minLuma = lumaOf(paper, 0, 3) * 0.5;
  for (let k = 0; k < steps; k++) {
    const t = (k + 0.5) / steps;
    for (let j = 0; j < offsets; j++) {
      const offset = j / 2 - inward;
      // A cell and a quarter to either side: the two colours come from different cells
      // whichever way the line crosses the grid.
      const inner = colorAt(grid, along(t, offset - 1.25));
      const outer = colorAt(grid, along(t, offset + 1.25));
      if (!inner || !outer || lumaOf(inner, 0, 3) < minLuma) continue;
      // A step of twice `EDGE` in colour, as from white paper to a grey table, counts in full.
      // An inner side whose tint is 40 or more from the paper's is not the paper.
      const tint = chroma(inner, paper);
      evidence[k * offsets + j] =
        Math.min(1, dist(inner, outer) / (EDGE * 2)) * Math.max(0, 1 - tint / 40);
    }
  }
  const score = (a: number, b: number, start = 0, end = steps) => {
    let total = 0;
    for (let k = start; k < end; k++) {
      const offset = Math.round(a + ((b - a) * (k + 0.5)) / steps);
      total += evidence[k * offsets + offset] as number;
    }
    return total;
  };
  const original = inward * 2;
  // A line wins when it shows the edge at 3 more places than the side does where it lies, and
  // at 12 at least: a side along the frame shows none, and a row of print or a ridge in the
  // table beyond it shows at a few.
  let best = Math.max(score(original, original) + 3, 12);
  // A side that crosses the frame can be a flood on the table. A side that stays in view
  // already has a plausible direction: turning it by more than 5 cells over its length costs
  // one place's worth of edge for each half cell more.
  const directionVisible = overhang === null && !(startClipped && endClipped);
  let ends: [Point, Point] | null = null;
  for (let a = 0; a < offsets; a++) {
    for (let b = 0; b < offsets; b++) {
      if (
        (!startClipped && a > (inward + outwardLimit) * 2) ||
        (!endClipped && b > (inward + outwardLimit) * 2)
      )
        continue;
      const turn = directionVisible ? Math.max(0, Math.abs(a - b) - 10) : 0;
      // Of lines about as clear, the one nearer the side wins: a place's worth for each 15
      // cells its ends move.
      const moved = (Math.abs(a - original) + Math.abs(b - original)) / 30;
      // No line shows the edge at more than every place.
      if (steps - moved - turn <= best) continue;
      const value = score(a, b) - moved - turn;
      if (value <= best) continue;
      best = value;
      const start = a / 2 - inward;
      const end = b / 2 - inward;
      // A line that stays within 3 cells of the side is the side.
      ends = Math.max(Math.abs(start), Math.abs(end)) < 3 ? null : [along(0, start), along(1, end)];
    }
  }
  if (ends || overhang === null) return ends;
  // A roll can curl between the short edge and the rest of the sheet. When its outline
  // runs past the frame, the third of the side nearest the visible end can still show where
  // the edge lies, inside the outline. There, too, a line within 3 cells of the side is the side.
  const start = overhang === 0 ? 0 : Math.floor((steps * 2) / 3);
  const end = overhang === 0 ? Math.ceil(steps / 3) : steps;
  best = score(original, original, start, end);
  let nearest = original;
  for (let offset = 0; offset < original; offset++) {
    const a = overhang === 0 ? offset : original;
    const b = overhang === 0 ? original : offset;
    const value = score(a, b, start, end);
    if (value <= best) continue;
    best = value;
    nearest = offset;
    ends = [along(0, a / 2 - inward), along(1, b / 2 - inward)];
  }
  return (original - nearest) / 2 < 3 ? null : ends;
}

/** A thumb can divide a sheet in two. The paper continues to the frame when the strip beyond
 * an apparent edge has the paper's colour and print reaches into that strip. */
function toFrame(grid: Grid, quad: Quad, paper: number[]): Quad {
  const { columns, rows, ink } = grid;
  // Paper in the shade of a hand keeps at least 0.4 of its brightness.
  const minLuma = lumaOf(paper, 0, 3) * 0.4;
  for (let i = 0; i < 4; i++) {
    const a = quad[i] as Point;
    const b = quad[(i + 1) % 4] as Point;
    const before = quad[(i + 3) % 4] as Point;
    const after = quad[(i + 2) % 4] as Point;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    const opposite = Math.hypot(before.x - after.x, before.y - after.y);
    const adjacent =
      Math.hypot(before.x - a.x, before.y - a.y) + Math.hypot(after.x - b.x, after.y - b.y);
    if (length + opposite > adjacent) continue;
    // A short side within 9 degrees (a sine of 0.15) of parallel to the opposite one is the
    // paper's own end. One more slanted is the outline of a hand across the paper.
    if (Math.abs(dx * (before.y - after.y) - dy * (before.x - after.x)) < length * opposite * 0.15)
      continue;
    const horizontal = Math.abs(dx) >= Math.abs(dy);
    const border = horizontal ? (dx > 0 ? 0 : rows) : dy > 0 ? columns : 0;
    const start = horizontal ? { x: 0, y: border } : { x: border, y: 0 };
    const end = horizontal ? { x: columns, y: border } : { x: border, y: rows };
    const p = meet(before, a, start, end);
    const q = meet(b, after, start, end);
    if (!p || !q) continue;
    const grown = [...quad] as Quad;
    grown[i] = p;
    grown[(i + 1) % 4] = q;
    if (!convex(grown)) continue;
    // A side within 6 cells, a sixteenth of the frame, of it leaves too little beyond to tell.
    const gap = Math.max(
      Math.abs(border - (horizontal ? a.y : a.x)),
      Math.abs(border - (horizontal ? b.y : b.x)),
    );
    if (gap < 6) continue;
    // Look at the strip 3 cells deep beyond the middle three quarters of the side, in what
    // the grown quad adds.
    const across = side(p, q);
    let samples = 0;
    let light = 0;
    let print = 0;
    for (let k = 2; k <= 14; k++) {
      for (let inset = 0.5; inset <= 3; inset++) {
        const at = across(k / 16, -inset);
        if (inQuad(quad, at)) continue;
        samples++;
        const rgb = colorAt(grid, at);
        // Paper beyond the hand keeps the paper's tint, to within 30.
        if (!rgb || lumaOf(rgb, 0, 3) < minLuma || chroma(rgb, paper) > 30) continue;
        light++;
        const cell = Math.floor(at.y) * columns + Math.floor(at.x);
        if ((ink[cell] as number) >= PRINT) print++;
      }
    }
    // Paper fills at least half the strip, and print shows in 3 cells of it at least.
    if (light >= samples / 2 && print >= 3) return grown;
  }
  return quad;
}

/** The difference in tint, even if part of the paper falls in shadow. */
function chroma(a: number[], b: number[]): number {
  const r = (a[0] as number) - (b[0] as number);
  const g = (a[1] as number) - (b[1] as number);
  const blue = (a[2] as number) - (b[2] as number);
  return Math.max(r, g, blue) - Math.min(r, g, blue);
}

/** Where the line through `a` and `b` meets the line through `c` and `d`. */
function meet(a: Point, b: Point, c: Point, d: Point): Point | null {
  const denom = (b.x - a.x) * (d.y - c.y) - (b.y - a.y) * (d.x - c.x);
  if (Math.abs(denom) < 1e-9) return null;
  const t = ((c.x - a.x) * (d.y - c.y) - (c.y - a.y) * (d.x - c.x)) / denom;
  return { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
}

/** The patch of the `seed` colour grown from the `seeds`, as a quad with how clearly its edges
 * stand out, or null when it is not shaped like a sheet of paper that holds the print `near`. */
function paperQuad(
  grid: Grid,
  near: number[],
  seeds: number[],
  seed: number[],
  strictness: number,
): Sheet | "fills" | null {
  const { columns, rows, color, sharp } = grid;
  const total = columns * rows;
  const label = new Int32Array(total).fill(-1);
  const sheet: number[] = [];
  for (const start of seeds) {
    if (label[start] !== -1 || !paperLike(color, start, seed, strictness)) continue;
    sheet.push(
      ...flood(
        columns,
        rows,
        start,
        label,
        0,
        (from, to) =>
          toCell(color, from, to) <
            (Math.max(sharp[from] as number, sharp[to] as number) > SHARP ? EDGE_STEP : STEP) *
              strictness && paperLike(color, to, seed, strictness),
      ),
    );
  }
  if (sheet.length > total * 0.97) return "fills";
  if (sheet.length < total * 0.04) return null;
  // Lines of dense print leave holes in the paper. A hole is paper as well.
  const filled = withHoles(sheet, columns, rows);
  const outline = cellHull(filled, columns);
  const outlineArea = area(outline);
  const solid = filled.length / outlineArea;
  if (solid < OCCLUDED) return null;
  const quad = enclosingQuad(outline);
  if (!quad || !convex(quad) || outlineArea < area(quad) * 0.88) return null;
  // The sheet holds the print. One that leaves print outside cuts the receipt, or is some
  // other patch, such as a white table.
  if (holds(grid, quad, near) < 0.85) return null;
  // A hand that holds the sheet cuts a notch into the patch, and the outline then runs along the
  // hand. The sheet's sides are the lines along which most of the patch ends. They win when they
  // bring back a corner the hand hid, or when they hold all of the patch but a share `SPILL`.
  const sides = solid < SOLID ? sidesOf(filled, outline, columns) : null;
  const fits =
    sides &&
    convex(sides) &&
    (area(sides) >= area(quad) || holds(grid, sides, filled) >= 1 - SPILL);
  const chosen = fits ? sides : quad;
  const { edge, weak } = contrast(grid, chosen);
  if (edge < CLEAR) return sheet.length > total * FILLS ? "fills" : null;
  return { quad: chosen, edge, weak, solid };
}

/** The share of the `cells` whose middle lies in the quad. */
function holds({ columns }: Grid, quad: Quad, cells: number[]): number {
  const inside = cells.filter((cell) => inQuad(quad, middleOf(cell, columns))).length;
  return inside / Math.max(1, cells.length);
}

function middleOf(cell: number, columns: number): Point {
  const x = cell % columns;
  return { x: x + 0.5, y: (cell - x) / columns + 0.5 };
}

/** How much the colour changes across the quad's edges overall (`edge`) and across its weakest
 * visible side (`weak`): for each side with at least 4 samples inside the frame, the median
 * difference between the paper a cell and a half inside it and what lies as far outside it. */
function contrast(grid: Grid, quad: Quad): { edge: number; weak: number } {
  const all: number[] = [];
  const sides: number[] = [];
  quad.forEach((a, i) => {
    const b = quad[(i + 1) % 4] as Point;
    if (a.x === b.x && a.y === b.y) return;
    const along = side(a, b);
    const steps: number[] = [];
    for (let k = 1; k < 16; k++) {
      const inner = colorAt(grid, along(k / 16, -1.5));
      const outer = colorAt(grid, along(k / 16, 1.5));
      if (inner && outer) {
        const step = dist(inner, outer);
        steps.push(step);
        all.push(step);
      }
    }
    if (steps.length >= 4) sides.push(median(steps));
  });
  const edge = all.length ? median(all) : 0;
  return { edge, weak: sides.length ? Math.min(...sides) : edge };
}

/** The point a share `t` along the side from `a` to `b`, moved `out` cells outwards. */
function side(a: Point, b: Point): (t: number, out: number) => Point {
  const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  // Clockwise on screen, the outside is to the left of the direction of travel.
  const nx = (b.y - a.y) / length;
  const ny = -(b.x - a.x) / length;
  return (t, out) => ({
    x: a.x + (b.x - a.x) * t + nx * out,
    y: a.y + (b.y - a.y) * t + ny * out,
  });
}

/** The colour of the cell that holds `p`, or null outside the image. */
function colorAt({ columns, rows, color }: Grid, p: Point): number[] | null {
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  if (x < 0 || y < 0 || x >= columns || y >= rows) return null;
  const cell = y * columns + x;
  return [color[cell * 3], color[cell * 3 + 1], color[cell * 3 + 2]] as number[];
}

/** How far the colour of `cell` is from `other`. */
const toColor = (color: Float32Array, cell: number, other: readonly number[]) =>
  Math.hypot(
    (color[cell * 3] as number) - (other[0] as number),
    (color[cell * 3 + 1] as number) - (other[1] as number),
    (color[cell * 3 + 2] as number) - (other[2] as number),
  );

/** How far the colours of two cells are apart. */
const toCell = (color: Float32Array, a: number, b: number) =>
  Math.hypot(
    (color[a * 3] as number) - (color[b * 3] as number),
    (color[a * 3 + 1] as number) - (color[b * 3 + 1] as number),
    (color[a * 3 + 2] as number) - (color[b * 3 + 2] as number),
  );

/** The cells with every cell that they enclose, which a flood from the border cannot reach. */
function withHoles(sheet: number[], columns: number, rows: number): number[] {
  const label = new Int32Array(columns * rows).fill(-1);
  for (const cell of sheet) label[cell] = 1;
  for (let cell = 0; cell < columns * rows; cell++) {
    const x = cell % columns;
    const y = (cell - x) / columns;
    const border = x === 0 || y === 0 || x === columns - 1 || y === rows - 1;
    if (border && label[cell] === -1) flood(columns, rows, cell, label, 0, () => true);
  }
  const all: number[] = [];
  label.forEach((value, cell) => {
    if (value !== 0) all.push(cell);
  });
  return all;
}

const dist = (a: readonly number[], b: readonly number[]) =>
  Math.hypot(
    (a[0] as number) - (b[0] as number),
    (a[1] as number) - (b[1] as number),
    (a[2] as number) - (b[2] as number),
  );

const median = (values: number[]) => quantile(Float32Array.from(values), 0.5);

/** The value that a share `q` of `values` lies below. */
function quantile(values: Float32Array, q: number): number {
  const sorted = values.slice().sort();
  return sorted[Math.floor(sorted.length * q)] as number;
}

/** The brightness of the colour at `at` in RGB(A) `values` that hold `stride` numbers a colour. */
const lumaOf = (values: ArrayLike<number>, at: number, stride = 4) =>
  0.299 * (values[at * stride] as number) +
  0.587 * (values[at * stride + 1] as number) +
  0.114 * (values[at * stride + 2] as number);

function dilate(mask: Uint8Array, columns: number, rows: number, by: number): Uint8Array {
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
function flood(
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

/** Whether `cell` can be the paper of the `seed` colour: about as bright, or in shade, which
 * darkens paper but keeps its hue. */
function paperLike(color: Float32Array, cell: number, seed: readonly number[], strictness: number) {
  if (toColor(color, cell, seed) < DRIFT * strictness) return true;
  const light = lumaOf(color, cell, 3);
  const seedLight = lumaOf(seed, 0, 3);
  if (light > seedLight || light < seedLight * SHADE) return false;
  const lit = [0, 1, 2].map((c) => ((color[cell * 3 + c] as number) * seedLight) / light);
  return dist(lit, seed) < HUE * strictness;
}
