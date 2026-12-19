export type Point = { x: number; y: number };

/** Four corners clockwise from the top left. */
export type Quad = [Point, Point, Point, Point];

/** The whole of a `width` x `height` image. */
export function frame(width: number, height: number): Quad {
  return [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: height },
    { x: 0, y: height },
  ];
}

/** Four points clockwise from the top left: by angle around their middle, starting at the
 * point nearest the top left corner of the image. */
export function ordered(points: readonly Point[]): Quad {
  const cx = points.reduce((sum, p) => sum + p.x, 0) / points.length;
  const cy = points.reduce((sum, p) => sum + p.y, 0) / points.length;
  const around = [...points].sort(
    (a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx),
  );
  let first = 0;
  around.forEach((p, i) => {
    const q = around[first] as Point;
    if (p.x + p.y < q.x + q.y) first = i;
  });
  return [0, 1, 2, 3].map((i) => around[(first + i) % 4]) as Quad;
}

/** The 3 x 3 matrix, row by row, that takes each corner of `from` to the same corner of `to`. */
export function homography(from: Quad, to: Quad): number[] {
  const rows: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = from[i] as Point;
    const { x: u, y: v } = to[i] as Point;
    rows.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    rows.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  // Gauss-Jordan elimination with partial pivoting on the 8 x 9 system.
  for (let col = 0; col < 8; col++) {
    let pivot = col;
    for (let r = col + 1; r < 8; r++) {
      if (Math.abs(rows[r]?.[col] ?? 0) > Math.abs(rows[pivot]?.[col] ?? 0)) pivot = r;
    }
    [rows[col], rows[pivot]] = [rows[pivot] as number[], rows[col] as number[]];
    const top = rows[col] as number[];
    const lead = top[col] as number;
    if (Math.abs(lead) < 1e-12) throw new Error("three corners on one line");
    for (let c = col; c < 9; c++) top[c] = (top[c] as number) / lead;
    for (let r = 0; r < 8; r++) {
      const row = rows[r] as number[];
      const factor = row[col] as number;
      if (r === col || factor === 0) continue;
      for (let c = col; c < 9; c++) row[c] = (row[c] as number) - factor * (top[c] as number);
    }
  }
  return [...rows.map((row) => row[8] as number), 1];
}

export function project(h: readonly number[], p: Point): Point {
  const [a, b, c, d, e, f, g, k] = h as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const w = g * p.x + k * p.y + 1;
  return { x: (a * p.x + b * p.y + c) / w, y: (d * p.x + e * p.y + f) / w };
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** The size of the flat sheet that `quad` shows: the longer of each pair of opposite edges, so
 * the side further from the camera is drawn as large as the near one, at most `longEdge` on its
 * long edge. */
export function flatSize(quad: Quad, longEdge: number): { width: number; height: number } {
  const [tl, tr, br, bl] = quad;
  const width = Math.max(distance(tl, tr), distance(bl, br));
  const height = Math.max(distance(tl, bl), distance(tr, br));
  const scale = Math.min(1, longEdge / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** Twice the signed area of a polygon, positive when it runs clockwise on screen. */
export function area(points: readonly Point[]): number {
  let sum = 0;
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length] as Point;
    sum += p.x * q.y - q.x * p.y;
  });
  return sum / 2;
}

/** True when the corners make a quad that a sheet of paper can look like: clockwise, each
 * corner bent the same way, so no edge crosses another. */
export function convex(quad: Quad): boolean {
  return quad.every((p, i) => {
    const q = quad[(i + 1) % 4] as Point;
    const r = quad[(i + 2) % 4] as Point;
    return (q.x - p.x) * (r.y - q.y) - (q.y - p.y) * (r.x - q.x) > 0;
  });
}

export function scaleQuad(quad: Quad, by: number): Quad {
  return quad.map((p) => ({ x: p.x * by, y: p.y * by })) as Quad;
}

/** Whether `p` lies in the clockwise `quad` or on its edge. */
export function inQuad(quad: Quad, p: Point): boolean {
  return quad.every((a, i) => {
    const b = quad[(i + 1) % 4] as Point;
    return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) >= 0;
  });
}
