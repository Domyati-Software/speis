import { area, ordered, type Point, type Quad } from "./quad";

// A side of a sheet runs at most this steeply across the sheet's axis. The patch ends on it
// where it lies within `ALONG` cells of it, and runs past it at a share `LEAK` of places at most.
const LEAN = 0.5;
const ALONG = 1.5;
const LEAK = 0.3;

/**
 * The four-sided outline around a convex polygon: while it has more than four sides, the side
 * whose removal adds the least area goes, and its neighbours extend to meet. A sheet seen at an
 * angle keeps its four long edges, and one cut off by the frame keeps the frame's edge.
 */
export function enclosingQuad(polygon: Point[]): Quad | null {
  let vertices = [...polygon];
  while (vertices.length > 4) {
    let best = -1;
    let bestCost = Number.POSITIVE_INFINITY;
    let bestPoint: Point | null = null;
    const n = vertices.length;
    for (let i = 0; i < n; i++) {
      const before = vertices[(i - 1 + n) % n] as Point;
      const a = vertices[i] as Point;
      const b = vertices[(i + 1) % n] as Point;
      const after = vertices[(i + 2) % n] as Point;
      const meet = intersect(before, a, b, after);
      if (!meet) continue;
      const cost = Math.abs(area([a, meet, b]));
      if (cost < bestCost) {
        bestCost = cost;
        best = i;
        bestPoint = meet;
      }
    }
    if (best < 0 || !bestPoint) return null;
    const next = (best + 1) % n;
    vertices = vertices.flatMap((p, i) =>
      i === best ? [bestPoint as Point] : i === next ? [] : [p],
    );
  }
  return vertices.length === 4 ? ordered(vertices) : null;
}

/** Where the line from `p` through `a`, carried on past `a`, meets the line from `after`
 * through `b`, carried on past `b`; null when they do not meet ahead of both. */
function intersect(p: Point, a: Point, b: Point, after: Point): Point | null {
  const d1x = a.x - p.x;
  const d1y = a.y - p.y;
  const d2x = b.x - after.x;
  const d2y = b.y - after.y;
  const denom = d1x * d2y - d1y * d2x;
  if (Math.abs(denom) < 1e-9) return null;
  const t = ((b.x - a.x) * d2y - (b.y - a.y) * d2x) / denom;
  const s = ((b.x - a.x) * d1y - (b.y - a.y) * d1x) / denom;
  if (t < 0 || s < 0) return null;
  return { x: a.x + t * d1x, y: a.y + t * d1y };
}

/** The convex hull of a set of grid cells. Each row contributes the corners of its first and last
 * cell. The cells between lie inside them, so the hull around these is the hull around all. */
export function cellHull(cellIds: number[], columns: number): Point[] {
  const first = new Map<number, number>();
  const last = new Map<number, number>();
  for (const cell of cellIds) {
    const x = cell % columns;
    const y = (cell - x) / columns;
    first.set(y, Math.min(first.get(y) ?? x, x));
    last.set(y, Math.max(last.get(y) ?? x, x));
  }
  const points: Point[] = [];
  for (const [y, x] of first) {
    const end = (last.get(y) as number) + 1;
    points.push({ x, y }, { x: end, y }, { x: end, y: y + 1 }, { x, y: y + 1 });
  }
  return hull(points);
}

/** The convex hull, clockwise on screen (Andrew's monotone chain). */
function hull(points: Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: Point, a: Point, b: Point) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = (list: Point[]) => {
    const out: Point[] = [];
    for (const p of list) {
      while (
        out.length >= 2 &&
        cross(out[out.length - 2] as Point, out[out.length - 1] as Point, p) <= 0
      ) {
        out.pop();
      }
      out.push(p);
    }
    out.pop();
    return out;
  };
  // Counter-clockwise in y-up terms is clockwise on screen.
  return [...half(sorted), ...half(sorted.reverse())];
}

/** The smallest rectangle around a convex polygon: one of its sides lies on a polygon edge. */
export function minAreaRect(polygon: Point[]): Quad {
  let best: Quad | null = null;
  let bestArea = Number.POSITIVE_INFINITY;
  polygon.forEach((p, i) => {
    const q = polygon[(i + 1) % polygon.length] as Point;
    const length = Math.hypot(q.x - p.x, q.y - p.y);
    if (length === 0) return;
    const ux = (q.x - p.x) / length;
    const uy = (q.y - p.y) / length;
    let minU = Number.POSITIVE_INFINITY;
    let maxU = Number.NEGATIVE_INFINITY;
    let minV = Number.POSITIVE_INFINITY;
    let maxV = Number.NEGATIVE_INFINITY;
    for (const r of polygon) {
      const u = r.x * ux + r.y * uy;
      const v = -r.x * uy + r.y * ux;
      minU = Math.min(minU, u);
      maxU = Math.max(maxU, u);
      minV = Math.min(minV, v);
      maxV = Math.max(maxV, v);
    }
    const size = (maxU - minU) * (maxV - minV);
    if (size >= bestArea) return;
    bestArea = size;
    const at = (u: number, v: number) => ({ x: u * ux - v * uy, y: u * uy + v * ux });
    best = ordered([at(minU, minV), at(maxU, minV), at(maxU, maxV), at(minU, maxV)]);
  });
  return best ?? ordered(polygon.slice(0, 4));
}

/** The quad pushed out from its middle by `by` along each axis of its own. */
export function grow(quad: Quad, by: number): Quad {
  const cx = quad.reduce((sum, p) => sum + p.x, 0) / 4;
  const cy = quad.reduce((sum, p) => sum + p.y, 0) / 4;
  return quad.map((p) => {
    const length = Math.hypot(p.x - cx, p.y - cy) || 1;
    return {
      x: p.x + ((p.x - cx) / length) * by * Math.SQRT2,
      y: p.y + ((p.y - cy) / length) * by * Math.SQRT2,
    };
  }) as Quad;
}

/**
 * The four sides of a sheet around the `cells` of its paper. A hand that holds the sheet or
 * lies on it hides paper but never adds any: it cuts notches into the patch. Each side is the
 * straight line along which most of the patch ends, the paper's edge or the frame, and the
 * notches lie inside it.
 */
export function sidesOf(cells: number[], outline: Point[], columns: number): Quad | null {
  const rect = minAreaRect(outline);
  const [tl, tr, , bl] = rect;
  const across = unit(tl, tr);
  const down = unit(tl, bl);
  if (!across || !down) return null;
  // Where the patch ends in each strip one cell wide down and across the sheet, u across it and
  // v down it.
  type Ends = Map<number, { s: number; t: number }>;
  const ends: Record<"t" | "r" | "b" | "l", Ends> = {
    t: new Map(),
    r: new Map(),
    b: new Map(),
    l: new Map(),
  };
  const keep = (strips: Ends, s: number, t: number, outward: number) => {
    const strip = Math.floor(s);
    const now = strips.get(strip);
    if (!now || t * outward > now.t * outward) strips.set(strip, { s, t });
  };
  for (const cell of cells) {
    const x0 = cell % columns;
    const y0 = (cell - x0) / columns;
    for (const [dx, dy] of CORNERS) {
      const u = (x0 + dx) * across.x + (y0 + dy) * across.y;
      const v = (x0 + dx) * down.x + (y0 + dy) * down.y;
      keep(ends.t, u, v, -1);
      keep(ends.b, u, v, 1);
      keep(ends.l, v, u, -1);
      keep(ends.r, v, u, 1);
    }
  }
  const lines = (["t", "r", "b", "l"] as const).map((name) => {
    const outward = name === "t" || name === "l" ? -1 : 1;
    const points = [...ends[name].values()].map((p) => ({ s: p.s, o: p.t * outward }));
    return fitSide(points);
  });
  const [top, right, bottom, left] = lines;
  if (!top || !right || !bottom || !left) return null;
  // A corner is where a side that gives v = hOut * (h.m * u + h.c) meets one that gives
  // u = wOut * (w.m * v + w.c).
  const corner = (h: Line, hOut: number, w: Line, wOut: number): Point | null => {
    const denom = 1 - hOut * wOut * h.m * w.m;
    if (Math.abs(denom) < 1e-9) return null;
    const v = (hOut * h.c + hOut * h.m * wOut * w.c) / denom;
    const u = wOut * (w.m * v + w.c);
    return { x: u * across.x + v * down.x, y: u * across.y + v * down.y };
  };
  const corners = [
    corner(top, -1, left, -1),
    corner(top, -1, right, 1),
    corner(bottom, 1, right, 1),
    corner(bottom, 1, left, -1),
  ];
  return corners.every((p) => p !== null) ? ordered(corners) : null;
}

const CORNERS = [
  [0, 0],
  [1, 0],
  [0, 1],
  [1, 1],
] as const;

type Line = { m: number; c: number };

const unit = (a: Point, b: Point): Point | null => {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  return length ? { x: (b.x - a.x) / length, y: (b.y - a.y) / length } : null;
};

/**
 * The side through the `points` where the patch ends, each at `s` along the side and `o`
 * outwards: the line o = m * s + c along which more of them lie than lie beyond it, fitted
 * through those. Points short of it are where something hides the paper. Points beyond it are
 * where the patch ran past the paper's edge, and at most a share `LEAK` of them do.
 */
function fitSide(points: { s: number; o: number }[]): Line | null {
  const n = points.length;
  if (n < 2) return null;
  points.sort((a, b) => a.s - b.s);
  const step = Math.max(1, Math.floor(n / 40));
  let best: Line | null = null;
  let bestOn = -1;
  for (let i = 0; i < n; i += step) {
    for (let j = i + Math.max(1, Math.floor(n / 4)); j < n; j += step) {
      const a = points[i] as { s: number; o: number };
      const b = points[j] as { s: number; o: number };
      if (b.s === a.s) continue;
      const m = (b.o - a.o) / (b.s - a.s);
      if (Math.abs(m) > LEAN) continue;
      const c = a.o - m * a.s;
      let on = 0;
      let beyond = 0;
      for (const p of points) {
        const off = p.o - (m * p.s + c);
        if (off > ALONG) beyond++;
        else if (off >= -ALONG) on++;
      }
      if (beyond > n * LEAK) continue;
      const score = on - beyond;
      if (score > bestOn || (score === bestOn && best && c > best.c)) {
        bestOn = score;
        best = { m, c };
      }
    }
  }
  if (!best) return null;
  // Least squares through the points along it.
  const line = best;
  const along = points.filter((p) => Math.abs(p.o - (line.m * p.s + line.c)) <= ALONG);
  const ms = along.reduce((sum, p) => sum + p.s, 0) / along.length;
  const mo = along.reduce((sum, p) => sum + p.o, 0) / along.length;
  let sso = 0;
  let sss = 0;
  for (const p of along) {
    sso += (p.s - ms) * (p.o - mo);
    sss += (p.s - ms) ** 2;
  }
  const m = sss ? sso / sss : line.m;
  return { m, c: mo - m * ms };
}
