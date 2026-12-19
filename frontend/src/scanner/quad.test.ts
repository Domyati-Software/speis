import { describe, expect, it } from "vitest";
import { flatten } from "./flatten";
import { convex, flatSize, frame, homography, ordered, project, type Quad } from "./quad";

const TRAPEZOID: Quad = [
  { x: 30, y: 10 },
  { x: 70, y: 10 },
  { x: 90, y: 90 },
  { x: 10, y: 90 },
];

describe("quad", () => {
  it("orders corners clockwise from the top left", () => {
    const [tl, tr, br, bl] = TRAPEZOID;

    expect(ordered([br, tl, bl, tr] as Quad)).toEqual(TRAPEZOID);
  });

  it("maps each corner of one quad onto the same corner of another", () => {
    const h = homography(frame(100, 200), TRAPEZOID);

    frame(100, 200).forEach((p, i) => {
      const q = project(h, p);
      expect(q.x).toBeCloseTo(TRAPEZOID[i]?.x as number, 6);
      expect(q.y).toBeCloseTo(TRAPEZOID[i]?.y as number, 6);
    });
  });

  it("sizes the flat sheet by its longer opposite edges, within the long edge", () => {
    expect(flatSize(TRAPEZOID, 1000)).toEqual({ width: 80, height: 82 });
    expect(flatSize(TRAPEZOID, 41)).toEqual({ width: 40, height: 41 });
  });

  it("tells a sheet from a quad whose edges cross", () => {
    const [tl, tr, br, bl] = TRAPEZOID;

    expect(convex(TRAPEZOID)).toBe(true);
    expect(convex([tl, br, tr, bl])).toBe(false);
  });
});

describe("flatten", () => {
  it("draws the quad of the photo as a flat sheet", () => {
    // A 100 x 100 photo, white inside the trapezoid and black outside.
    const width = 100;
    const toSheet = homography(TRAPEZOID, frame(1, 1));
    const data = new Uint8ClampedArray(width * width * 4);
    for (let y = 0; y < width; y++) {
      for (let x = 0; x < width; x++) {
        const { x: u, y: v } = project(toSheet, { x: x + 0.5, y: y + 0.5 });
        const inside = u >= 0 && u <= 1 && v >= 0 && v <= 1;
        data.fill(inside ? 255 : 0, (y * width + x) * 4, (y * width + x) * 4 + 3);
        data[(y * width + x) * 4 + 3] = 255;
      }
    }

    const flat = flatten({ width, height: width, data }, TRAPEZOID, 2000);

    expect([flat.width, flat.height]).toEqual([80, 82]);
    let dark = 0;
    for (let i = 0; i < flat.data.length; i += 4) if ((flat.data[i] as number) < 128) dark++;
    // Only the outermost pixels of the edge blend with the black around the sheet.
    expect(dark / (flat.width * flat.height)).toBeLessThan(0.02);
  });
});
