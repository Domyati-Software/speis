import {
  cells,
  chroma,
  clamp,
  colorAt,
  dilate,
  dist,
  flood,
  type Grid,
  lumaOf,
  median,
  type Pixels,
  quantile,
  toCell,
  toColor,
} from "./grid";
import { cellHull, enclosingQuad, grow, minAreaRect, sidesOf } from "./outline";
import { area, convex, frame, inQuad, type Point, type Quad } from "./quad";

export type { Pixels };

/** Where the receipt is, and how it was found: by the edge of its paper, or by its print when
 * the paper looks too much like what it lies on. */
export type Found = { quad: Quad; by: "paper" | "print" };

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
// The colours that most print lies on, this many at most, are grounds to try as well.
const CLUSTERS = 3;
// A side of the sheet's outline moves at most this many cells to the paper's edge, where the
// colour changes by at least `EDGE`.
const SNAP = 2;
const EDGE = 40;
// It moves so far out that this share of the edge along it lies inside: the edge of crumpled or
// torn paper is not straight, and what bulges out of a line through its middle is paper too.
const INSIDE = 0.75;
// Sides that cut no corner off still win when they leave out at most this share of the patch.
const SPILL = 0.005;
// A sheet covers at least this share of the frame.
const SMALLEST = 0.04;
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
// A woven cloth is marked everywhere, while a receipt has blank paper between its lines and
// beside them. An outline is the cloth's when a sheet covers at most `PART` of it and more than
// `WOVEN` of the rest is marked. On the corpus, the rest around a sheet that small is marked at
// 69% and more, and a sheet within the receipt's own outline covers at least 71% of it.
const PART = 0.6;
const WOVEN = 0.6;
// A marked cell with at least this many blank ones among the 8 around it is print on paper. A cell
// of the cloth has 3 beside a straight edge of the paper.
const BLANKS = 4;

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
 * was a speckled table. On a woven cloth, the receipt is the sheet that is not marked all over.
 */
export function findReceipt(image: Pixels): Found | null {
  const grid = cells(image);
  const toImage = (q: Quad): Quad =>
    q.map((p) => ({
      x: clamp(p.x * grid.size, 0, image.width),
      y: clamp(p.y * grid.size, 0, image.height),
    })) as Quad;
  const printed = marked(grid);
  let { sheets, fills, print } = sheetsOn(grid, byGround(grid, printed));
  if (sheets.length === 0 && !fills) {
    // The colours that most print lies on give a sheet only when it is clear: the print's own
    // outline beats a sheet cut by a hand.
    const clusters = sheetsOn(grid, byCluster(grid, printed));
    sheets = clusters.sheets.filter(clear);
    fills = clusters.fills;
    print ??= clusters.print;
  }
  const best = sheets.reduce<Outline | null>((a, b) => (a && !clearer(b, a) ? a : b), null);
  const paper =
    best && (best.whole || !fills) ? best.quad : fills ? frame(grid.columns, grid.rows) : null;
  if (paper) return { quad: toImage(sheetOnCloth(grid, printed, paper) ?? paper), by: "paper" };
  return print && { quad: toImage(print), by: "print" };
}

type Print = { cells: number[]; near: number[]; quad: Quad; spread: number };
type Sheet = { quad: Quad; edge: number; solid: number };
type Outline = { quad: Quad; whole: boolean; weak: number };

/** The sheets that the groups of print cells lie on, whether the paper of one fills the frame, and
 * the outline of the first print. */
function sheetsOn(grid: Grid, groups: Uint8Array[]) {
  const prints = groups.map((marks) => printRegion(grid, marks)).filter((print) => print !== null);
  const found = prints.map((print) => sheetAround(grid, print));
  return {
    sheets: found.filter((sheet) => sheet !== "fills" && sheet !== null),
    fills: found.includes("fills"),
    print: prints[0]?.quad ?? null,
  };
}

/** Whether the sheet is whole with an edge on every side. */
const clear = ({ whole, weak }: Outline): boolean => whole && weak >= CLEAR;

/** Whether `a` is more surely the sheet than `b`: clear, or else with the clearer weakest side. */
function clearer(a: Outline, b: Outline): boolean {
  return clear(a) === clear(b) ? a.weak > b.weak : clear(a);
}

/** The sum of the 8 `values` around the cell, those beyond the grid counting nothing. */
function around(values: Float32Array, columns: number, cell: number): number {
  const x = cell % columns;
  let sum = 0;
  for (const row of [cell - columns, cell, cell + columns]) {
    for (let dx = -1; dx <= 1; dx++) {
      if (x + dx < 0 || x + dx >= columns || row + dx === cell) continue;
      sum += values[row + dx] ?? 0;
    }
  }
  return sum;
}

/** The sheet that lies on a woven cloth with the outline `cloth`, or null when that is no cloth.
 * The weave leaves almost no blank cells, so a patch of blank paper, lit or in shade, ends where
 * its sheet does. The receipt is the sheet with the most print on it. */
function sheetOnCloth(grid: Grid, printed: Uint8Array, cloth: Quad): Quad | null {
  const { columns, rows, ink } = grid;
  const light = lightest(grid) * SHADE;
  const blank = ink.map((share, cell) =>
    share < PRINT && lumaOf(grid.color, cell, 3) >= light ? 1 : 0,
  );
  const paper = (cell: number) => blank[cell] === 1 || around(blank, columns, cell) >= BLANKS;
  const label = new Int32Array(columns * rows).fill(-1);
  let best: Quad | null = null;
  let most = minPrint(grid);
  for (let start = 0; start < columns * rows; start++) {
    if (label[start] !== -1 || !paper(start)) continue;
    const patch = flood(columns, rows, start, label, start, (_from, to) => paper(to));
    const print = patch.filter((cell) => printed[cell]);
    if (patch.length < columns * rows * SMALLEST || print.length < most) continue;
    const sheet = sheetOf(grid, patch, print);
    if (!sheet || sheet.edge < CLEAR) continue;
    best = sheet.quad;
    most = print.length;
  }
  if (!best || area(best) > area(cloth) * PART) return null;
  const sheet = best;
  const rest = Array.from(printed.keys()).filter((cell) => {
    const p = middleOf(cell, columns);
    return inQuad(cloth, p) && !inQuad(sheet, p);
  });
  return rest.filter((cell) => printed[cell]).length > rest.length * WOVEN ? sheet : null;
}

/** The sheet of paper that the print lies on, whether no hand hides part of it, "fills" when the
 * paper fills the frame, or null when no patch around the print is a sheet. */
function sheetAround(grid: Grid, print: Print): Outline | "fills" | null {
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
  // Measure the weakest side on the flood quad before `toFrame` can extend a weak side to the
  // frame border and hide that the flood stopped mid-floor.
  return { quad: outline, whole: whole.length > 0, weak: weakestSide(grid, best.quad) };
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

/** The cells with print on them: some ink, on light ground. */
function marked(grid: Grid): Uint8Array {
  const { columns, rows, ink, color } = grid;
  const light = lightest(grid) * LIGHT;
  const printed = new Uint8Array(columns * rows);
  for (let cell = 0; cell < columns * rows; cell++) {
    printed[cell] =
      (ink[cell] as number) >= PRINT &&
      (ink[cell] as number) < 0.6 &&
      lumaOf(color, cell, 3) >= light
        ? 1
        : 0;
  }
  return printed;
}

/** The brightness of the brightest paper in view. */
function lightest({ columns, rows, color }: Grid): number {
  const lumas = new Float32Array(columns * rows);
  for (let cell = 0; cell < columns * rows; cell++) lumas[cell] = lumaOf(color, cell, 3);
  return quantile(lumas, 0.95);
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
  const marks = cellsOf(printed);
  const first = groundOf(grid, marks);
  const off = marks.filter((cell) => toColor(grid.color, cell, first) >= APART);
  if (off.length < minPrint(grid)) return [printed];
  return marksByGround(grid, printed, [first, groundOf(grid, off)]);
}

/**
 * The print cells sorted by the colours that most of them lie on. A shiny wooden table is dark,
 * light and glaring at once, and the middle of all that and the paper is the colour of neither.
 */
function byCluster(grid: Grid, printed: Uint8Array): Uint8Array[] {
  const grounds: number[][] = [];
  let rest = cellsOf(printed);
  while (grounds.length < CLUSTERS && rest.length >= minPrint(grid)) {
    const cluster = densest(grid, rest);
    grounds.push(groundOf(grid, cluster));
    const taken = new Set(cluster);
    rest = rest.filter((cell) => !taken.has(cell));
  }
  return marksByGround(grid, printed, grounds);
}

/** The largest group of `marks` within `APART` of one of them, tried from up to 32 of them. */
function densest({ color }: Grid, marks: number[]): number[] {
  const every = Math.ceil(marks.length / 32);
  let best: number[] = [];
  for (let i = 0; i < marks.length; i += every) {
    const near = marks.filter((cell) => toCell(color, cell, marks[i] as number) < APART);
    if (near.length > best.length) best = near;
  }
  return best;
}

/** For each of the `grounds`, the `printed` cells that are nearest to it. */
function marksByGround({ color }: Grid, printed: Uint8Array, grounds: number[][]): Uint8Array[] {
  return grounds.map((ground) =>
    printed.map((mark, cell) =>
      mark && grounds.every((g) => toColor(color, cell, ground) <= toColor(color, cell, g)) ? 1 : 0,
    ),
  );
}

/** The colour that half the ink of the `cells` lies on. */
function groundOf({ color, ink }: Grid, cells: number[]): number[] {
  return [0, 1, 2].map((c) =>
    middle(
      cells.map((cell) => color[cell * 3 + c] as number),
      cells.map((cell) => ink[cell] as number),
    ),
  );
}

function cellsOf(printed: Uint8Array): number[] {
  const cells: number[] = [];
  printed.forEach((on, cell) => {
    if (on) cells.push(cell);
  });
  return cells;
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

/** Where the line through `a` and `b` meets the line through `c` and `d`. */
function meet(a: Point, b: Point, c: Point, d: Point): Point | null {
  const denom = (b.x - a.x) * (d.y - c.y) - (b.y - a.y) * (d.x - c.x);
  if (Math.abs(denom) < 1e-9) return null;
  const t = ((c.x - a.x) * (d.y - c.y) - (c.y - a.y) * (d.x - c.x)) / denom;
  return { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
}

/** The sheet in the patch of the `seed` colour grown from the `seeds`, "fills" when the patch
 * fills the frame, or null when it is no sheet with clear edges that holds the print `near`. */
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
  if (sheet.length < total * SMALLEST) return null;
  const found = sheetOf(grid, sheet, near);
  if (found && found.edge < CLEAR) return sheet.length > total * FILLS ? "fills" : null;
  return found;
}

/** The outline of the `sheet` of paper cells with how clearly its edges stand out, or null when
 * it is not shaped like a sheet of paper that holds the print `near`. */
function sheetOf(grid: Grid, sheet: number[], near: number[]): Sheet | null {
  const { columns, rows } = grid;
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
  return { quad: chosen, edge: contrast(grid, chosen), solid };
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

/** Colour steps across the side from `a` to `b`, a cell and a half to either side. */
function sideSteps(grid: Grid, a: Point, b: Point): number[] {
  if (a.x === b.x && a.y === b.y) return [];
  const along = side(a, b);
  const steps: number[] = [];
  for (let k = 1; k < 16; k++) {
    const inner = colorAt(grid, along(k / 16, -1.5));
    const outer = colorAt(grid, along(k / 16, 1.5));
    if (inner && outer) steps.push(dist(inner, outer));
  }
  return steps;
}

/** How much the colour changes across the quad's edges overall. */
function contrast(grid: Grid, quad: Quad): number {
  const steps = quad.flatMap((a, i) => sideSteps(grid, a, quad[(i + 1) % 4] as Point));
  return steps.length ? median(steps) : 0;
}

/** The median colour step of the quad's weakest visible side (with at least 4 samples inside
 * the frame), or 0 when fewer than two sides are visible inside the frame. A patterned floor
 * jammed into a corner of the frame borrows only one edge of the receipt. */
function weakestSide(grid: Grid, quad: Quad): number {
  const sides: number[] = [];
  quad.forEach((a, i) => {
    const steps = sideSteps(grid, a, quad[(i + 1) % 4] as Point);
    if (steps.length >= 4) sides.push(median(steps));
  });
  return sides.length >= 2 ? Math.min(...sides) : 0;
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
