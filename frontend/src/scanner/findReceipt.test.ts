import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { type Found, findReceipt, type Pixels } from "./findReceipt";
import { frame, homography, inQuad, type Point, project, type Quad } from "./quad";

type Rgb = [number, number, number];

/** A photo of a receipt: `paper` inside `sheet` with rows of words on it, each a row of thin
 * strokes like letters, on a `table` with a little grain. */
function photo({
  width = 240,
  height = 360,
  sheet,
  paper,
  table,
  ink = [40, 40, 45],
  grainy = true,
}: {
  width?: number;
  height?: number;
  sheet: Quad;
  paper: Rgb;
  table: Rgb;
  ink?: Rgb;
  grainy?: boolean;
}): Pixels {
  const toSheet = homography(sheet, frame(1, 1));
  const data = new Uint8ClampedArray(width * height * 4);
  let seed = 7;
  const grain = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return (seed / 2147483648 - 0.5) * 12;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const { x: u, y: v } = project(toSheet, { x: x + 0.5, y: y + 0.5 });
      const onSheet = u >= 0 && u <= 1 && v >= 0 && v <= 1;
      const row = (v - 0.08) / 0.03;
      const word = Math.floor(u * 9);
      const stroke = u * 50;
      const printed =
        onSheet &&
        u > 0.1 &&
        u < 0.9 &&
        v > 0.08 &&
        v < 0.85 &&
        row - Math.floor(row) < 0.5 &&
        stroke - Math.floor(stroke) < 0.35 &&
        (word + Math.floor(row)) % 4 !== 0;
      const color = printed ? ink : onSheet ? paper : table;
      const noise = onSheet || !grainy ? 0 : grain();
      const i = (y * width + x) * 4;
      data[i] = color[0] + noise;
      data[i + 1] = color[1] + noise;
      data[i + 2] = color[2] + noise;
      data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

const WHITE: Rgb = [235, 233, 226];
/** Recycled thermal paper: grey with a blue cast. */
const ECO: Rgb = [150, 156, 168];
const DARK_TABLE: Rgb = [45, 50, 60];
const WOOD: Rgb = [205, 180, 140];
const STONE: Rgb = [196, 178, 150];
const TERRAZZO: Rgb = [215, 155, 90];

/** A receipt turned a little and seen at an angle: narrower at its far end. */
const ANGLED: Quad = [
  { x: 70, y: 40 },
  { x: 180, y: 50 },
  { x: 205, y: 320 },
  { x: 35, y: 310 },
];

/** A receipt held close, about twice as wide as `ANGLED`. */
const WIDE: Quad = [
  { x: 40, y: 30 },
  { x: 210, y: 40 },
  { x: 220, y: 330 },
  { x: 25, y: 320 },
];

/** Paints a hand and its shadow over the photo of a `sheet`, where `over` says so for a place in
 * shares of the sheet's width and height. The hand reaches a little past the sheet's sides, and
 * its shadow falls on the sheet. Returns the middles of the printed pixels left in view. */
function hold(
  image: Pixels,
  sheet: Quad,
  over: (u: number, v: number) => "hand" | "shadow" | null,
): Point[] {
  const toSheet = homography(sheet, frame(1, 1));
  const print: Point[] = [];
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const middle = { x: x + 0.5, y: y + 0.5 };
      const { x: u, y: v } = project(toSheet, middle);
      if (u <= -0.3 || u >= 1.3) continue;
      const i = (y * image.width + x) * 4;
      const cover = over(u, v);
      if (cover === "hand") {
        image.data.set([196, 140, 120], i);
        continue;
      }
      if (u < 0 || u > 1 || v < 0 || v > 1) continue;
      if (image.data[i] === 40) print.push(middle);
      if (cover !== "shadow") continue;
      for (let c = 0; c < 3; c++) image.data[i + c] = (image.data[i + c] as number) * 0.5;
    }
  }
  return print;
}

/** A PNG of 8 bit RGB rows that are stored as they are (filter 0), as RGBA pixels. */
function png(name: string): Pixels {
  const file = readFileSync(new URL(name, import.meta.url));
  const width = file.readUInt32BE(16);
  const height = file.readUInt32BE(20);
  const idat: Buffer[] = [];
  for (let at = 8; at < file.length; ) {
    const length = file.readUInt32BE(at);
    if (file.toString("ascii", at + 4, at + 8) === "IDAT") {
      idat.push(file.subarray(at + 8, at + 8 + length));
    }
    at += length + 12;
  }
  const rows = inflateSync(Buffer.concat(idat));
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    if (rows[row] !== 0) throw new Error(`row ${y} is filtered`);
    for (let x = 0; x < width; x++) {
      data.set(rows.subarray(row + 1 + x * 3, row + 4 + x * 3), (y * width + x) * 4);
      data[(y * width + x) * 4 + 3] = 255;
    }
  }
  return { width, height, data };
}

/** A crumpled, torn receipt on pale travertine, at the 270 x 360 the app looks at. The stone's
 * pores and veins are small dark marks on light ground, like print. Below the payment line, the
 * pixels of each 4 x 4 cell on the paper are shuffled, so the cells keep their colour and ink
 * but the card and terminal numbers are gone. */
const PALE_STONE_TABLE = "./pale-stone-table.png";
const TORN: Quad = [
  { x: 71, y: 43 },
  { x: 169, y: 35 },
  { x: 187, y: 350 },
  { x: 70, y: 351 },
];

/** The photo rewe-mainz-2019-11-02 at the 270 x 360 the app looks at: warm, dim light on a receipt
 * that bends along its length, so its left half is lit and its right half, with the prices, lies in
 * shade. A second sheet sticks out under its lower left. */
const DIM_RECEIPT = "./dim-receipt.png";
const DIM_RIGHT_EDGE: Point[] = [
  { x: 204, y: 42 },
  { x: 198, y: 360 },
];

/** The photo rewe-frankfurt-2022-05-21 at the size the app looks at, without its top two rows: the
 * receipt runs off the bottom of the frame, and a thumb lies across its lower left. */
const HELD_RECEIPT = "./held-receipt.png";
const HELD_BOTTOM: Point[] = [
  { x: 225, y: 358 },
  { x: 52, y: 358 },
];

function quadOf(found: Found | null): Quad {
  if (!found) throw new Error("no receipt found");
  return found.quad;
}

function expectCornersNear(found: readonly Point[], expected: readonly Point[], tolerance: number) {
  found.forEach((p: Point, i) => {
    const q = expected[i] as Point;
    expect(Math.hypot(p.x - q.x, p.y - q.y), `corner ${i}`).toBeLessThan(tolerance);
  });
}

describe("findReceipt", () => {
  it.each([
    ["white paper on a dark table", WHITE, DARK_TABLE],
    ["grey eco paper on a dark table", ECO, DARK_TABLE],
    ["grey eco paper on a table lighter than the paper", ECO, WOOD],
  ])("finds %s by its edge", (_, paper, table) => {
    const found = findReceipt(photo({ sheet: ANGLED, paper, table }));

    expect(found?.by).toBe("paper");
    expectCornersNear(quadOf(found), ANGLED, 12);
  });

  it("finds a receipt that runs off the bottom of the frame up to the frame", () => {
    const sheet: Quad = [
      { x: 40, y: 60 },
      { x: 200, y: 60 },
      { x: 200, y: 520 },
      { x: 40, y: 520 },
    ];
    const found = findReceipt(photo({ sheet, paper: ECO, table: DARK_TABLE }));

    expect(found?.by).toBe("paper");
    const [tl, tr, br, bl] = quadOf(found);
    expectCornersNear([tl, tr], sheet, 12);
    expect(br.y).toBe(360);
    expect(bl.y).toBe(360);
  });

  it("finds a receipt photographed so close that it fills the frame", () => {
    const sheet: Quad = [
      { x: -20, y: -30 },
      { x: 260, y: -30 },
      { x: 260, y: 390 },
      { x: -20, y: 390 },
    ];
    const found = findReceipt(photo({ sheet, paper: WHITE, table: DARK_TABLE }));

    expect(found?.by).toBe("paper");
    expectCornersNear(quadOf(found), frame(240, 360), 4);
  });

  it("falls back to the print on paper the colour of the table", () => {
    const found = findReceipt(photo({ sheet: ANGLED, paper: ECO, table: ECO, grainy: false }));

    expect(found?.by).toBe("print");
    // The outline holds the print, which runs from 10 % to 90 % across the sheet.
    const xs = quadOf(found).map((p) => p.x);
    expect(Math.min(...xs)).toBeLessThan(60);
    expect(Math.max(...xs)).toBeGreaterThan(180);
  });

  it("finds the paper on a dark mat strewn with bright stars", () => {
    const image = photo({ sheet: ANGLED, paper: WHITE, table: DARK_TABLE });
    const toSheet = homography(ANGLED, frame(1, 1));
    // A star every few pixels, as a phone's sharpened photo of a galaxy mouse mat shows it.
    for (let y = 1; y < image.height - 1; y += 4) {
      for (let x = 1 + ((y * 7) % 5); x < image.width - 1; x += 5) {
        const { x: u, y: v } = project(toSheet, { x: x + 0.5, y: y + 0.5 });
        if (u >= -0.05 && u <= 1.05 && v >= -0.05 && v <= 1.05) continue;
        const i = (y * image.width + x) * 4;
        image.data.fill(250, i, i + 3);
      }
    }

    const found = findReceipt(image);

    expect(found?.by).toBe("paper");
    expectCornersNear(quadOf(found), ANGLED, 12);
  });

  it("finds white paper on a pale stone table with pores and veins", () => {
    const image = photo({ sheet: ANGLED, paper: WHITE, table: STONE });
    const toSheet = homography(ANGLED, frame(1, 1));
    let seed = 11;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const darken = (x: number, y: number, by: number) => {
      const { x: u, y: v } = project(toSheet, { x: x + 0.5, y: y + 0.5 });
      if (u >= 0 && u <= 1 && v >= 0 && v <= 1) return;
      const i = (y * image.width + x) * 4;
      for (let c = 0; c < 3; c++) image.data[i + c] = (image.data[i + c] as number) - by;
    };
    // A pore in about every twelfth pixel, and a thin vein every 24 rows that wanders a little.
    for (let y = 0; y < image.height; y++) {
      for (let x = 0; x < image.width; x++) {
        const vein = y % 24 === Math.round(12 + 5 * Math.sin(x / 19 + y / 24));
        if (vein) darken(x, y, 40);
        else if (random() < 1 / 12) darken(x, y, 35 + random() * 30);
      }
    }

    const found = findReceipt(image);

    expect(found?.by).toBe("paper");
    expectCornersNear(quadOf(found), ANGLED, 12);
  });

  it("finds a receipt on a speckled counter with a speckled floor in view", () => {
    const sheet: Quad = [
      { x: 100, y: 20 },
      { x: 160, y: 24 },
      { x: 156, y: 345 },
      { x: 86, y: 340 },
    ];
    const image = photo({ sheet, paper: WHITE, table: DARK_TABLE });
    const toSheet = homography(sheet, frame(1, 1));
    let seed = 11;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    // The floor lies left of the dark counter. The sun lights a patch of the counter right of the
    // sheet, so its specks show there. A speck is darker than what it is on.
    for (let y = 0; y < image.height; y++) {
      for (let x = 0; x < image.width; x++) {
        const right = project(toSheet, { x: x + 0.5, y: y + 0.5 }).x > 1;
        const ground = x < 65 ? TERRAZZO : right && y >= 90 && y < 190 ? STONE : null;
        if (!ground) continue;
        const speck = random() < 0.3 ? 75 : 0;
        const i = (y * image.width + x) * 4;
        for (let c = 0; c < 3; c++) image.data[i + c] = (ground[c] as number) - speck;
      }
    }

    const found = findReceipt(image);

    expect(found?.by).toBe("paper");
    expectCornersNear(quadOf(found), sheet, 12);
  });

  it("finds a crumpled, torn receipt on a pale stone table", () => {
    const found = findReceipt(png(PALE_STONE_TABLE));

    expect(found?.by).toBe("paper");
    expectCornersNear(quadOf(found), TORN, 8);
  });

  it("finds the right edge of a dim receipt that bends into shade before its prices", () => {
    const found = findReceipt(png(DIM_RECEIPT));

    expect(found?.by).toBe("paper");
    expectCornersNear(quadOf(found).slice(1, 3), DIM_RIGHT_EDGE, 8);
  });

  it("follows a receipt that runs out of view past the thumb that lies across it", () => {
    const found = findReceipt(png(HELD_RECEIPT));

    expect(found?.by).toBe("paper");
    expectCornersNear(quadOf(found).slice(2), HELD_BOTTOM, 12);
  });

  it("finds the corners of a sheet that a thumb lies across", () => {
    const image = photo({ sheet: ANGLED, paper: WHITE, table: DARK_TABLE });
    // A thumb comes in from the lower left over the corner, a band of skin 80 px wide that
    // reaches over half the sheet.
    for (let y = 0; y < image.height; y++) {
      for (let x = 0; x < image.width; x++) {
        const along = x * 0.8 - (y - 360) * 0.6;
        const across = x * 0.6 + (y - 360) * 0.8;
        if (along > 170 || Math.abs(across) > 40) continue;
        image.data.set([196, 140, 120], (y * image.width + x) * 4);
      }
    }

    const found = findReceipt(image);

    expect(found?.by).toBe("paper");
    expectCornersNear(quadOf(found), ANGLED, 12);
  });

  it.each<[string, Quad, (u: number, v: number) => "hand" | "shadow" | null]>([
    // The hand covers the sheet below its middle, and a fingertip reaches up into the rows. The
    // paper's outline runs along the hand, past the rows beside the fingertip.
    [
      "the outline runs along the hand",
      ANGLED,
      (u, v) => (v > 0.45 || Math.hypot((u - 0.4) / 2, v - 0.45) < 0.2 ? "hand" : null),
    ],
    // The outline runs between two rows, on blank paper to both sides of the fingertip. The colour
    // changes where the rows past the outline meet the hand, and not at the outline.
    [
      "the outline runs between two rows",
      WIDE,
      (u, v) =>
        v > 0.65 + 0.15 * (u - 0.5) || Math.hypot((u - 0.6) / 2, v - 0.65) < 0.2 ? "hand" : null,
    ],
    // The hand's shadow lies on the right end of the rows above it. The outline cuts across the
    // rows from there down to the hand on the left, so the colour changes at the outline before
    // some of the marks past it, and not before others.
    [
      "the outline runs from the hand to the edge of its shadow",
      WIDE,
      (u, v) => {
        if (v > 0.55 || Math.hypot((u - 0.6) / 2, v - 0.55) < 0.12) return "hand";
        return u >= 0.4 && v >= 0.43 ? "shadow" : null;
      },
    ],
  ])("keeps every row in view on a sheet held in a hand: %s", (_, sheet, over) => {
    const image = photo({ sheet, paper: WHITE, table: DARK_TABLE });
    const print = hold(image, sheet, over);

    const found = quadOf(findReceipt(image));

    expect(print.length).toBeGreaterThan(500);
    expect(print.filter((p) => !inQuad(found, p))).toEqual([]);
  });

  it("keeps the corners of a sheet seen steeply from its near end", () => {
    // Its outline covers about 72% of its enclosing rectangle, just above a shadow's wedge.
    const steep: Quad = [
      { x: 85, y: 40 },
      { x: 160, y: 40 },
      { x: 205, y: 320 },
      { x: 35, y: 320 },
    ];
    const found = findReceipt(photo({ sheet: steep, paper: WHITE, table: DARK_TABLE }));

    expect(found?.by).toBe("paper");
    expectCornersNear(quadOf(found), steep, 12);
  });

  it("keeps the first letters of rows under a diagonal shadow", () => {
    const sheet: Quad = [
      { x: 80, y: 40 },
      { x: 160, y: 40 },
      { x: 160, y: 310 },
      { x: 80, y: 310 },
    ];
    const image = photo({ sheet, paper: WHITE, table: DARK_TABLE });
    for (let y = 40; y < 310; y++) {
      for (let x = 80; x < 160; x++) {
        if (y < 110 + 2 * (x - 80)) continue;
        const i = (y * image.width + x) * 4;
        for (let c = 0; c < 3; c++) image.data[i + c] = (image.data[i + c] as number) * 0.35;
      }
    }

    const found = quadOf(findReceipt(image));
    expect(inQuad(found, { x: 90, y: 180 })).toBe(true);
    expect(inQuad(found, { x: 150, y: 180 })).toBe(true);
  });

  it("finds the whole sheet when its lower part lies in shade", () => {
    const image = photo({ sheet: ANGLED, paper: WHITE, table: DARK_TABLE });
    // The shade deepens towards the bottom of the frame, to 0.6 of the light.
    for (let y = 180; y < image.height; y++) {
      const light = 1 - (0.4 * (y - 180)) / (image.height - 180);
      for (let x = 0; x < image.width; x++) {
        const i = (y * image.width + x) * 4;
        for (let c = 0; c < 3; c++) image.data[i + c] = (image.data[i + c] as number) * light;
      }
    }

    const found = findReceipt(image);

    expect(found?.by).toBe("paper");
    expectCornersNear(quadOf(found), ANGLED, 12);
  });

  it("keeps the first letters of every line inside when the paper's edge curls into shade", () => {
    const image = photo({ sheet: ANGLED, paper: WHITE, table: DARK_TABLE });
    const toSheet = homography(ANGLED, frame(1, 1));
    // The left fifth of the sheet curls away from the light: towards its edge the paper darkens
    // to 0.45 of the light, and the first letters of the lines lie in the shade.
    for (let y = 0; y < image.height; y++) {
      for (let x = 0; x < image.width; x++) {
        const { x: u, y: v } = project(toSheet, { x: x + 0.5, y: y + 0.5 });
        if (u < 0 || u >= 0.2 || v < 0 || v > 1) continue;
        const light = 0.45 + (0.55 * u) / 0.2;
        const i = (y * image.width + x) * 4;
        for (let c = 0; c < 3; c++) image.data[i + c] = (image.data[i + c] as number) * light;
      }
    }

    const found = quadOf(findReceipt(image));

    // The lines begin a tenth of the way across the sheet.
    const toImage = homography(frame(1, 1), ANGLED);
    for (let v = 0.08; v < 0.85; v += 0.03) {
      const start = project(toImage, { x: 0.1, y: v });
      expect(inQuad(found, start), `line at ${v.toFixed(2)}`).toBe(true);
    }
  });

  it("picks the receipt over a bright tiled floor with dark grout lines", () => {
    const floor: Rgb = [140, 142, 138];
    const image = photo({ sheet: ANGLED, paper: WHITE, table: floor, grainy: false });
    const toSheet = homography(ANGLED, frame(1, 1));
    // Add dark grout lines across the floor so the floor's ground has more ink cells than the
    // receipt and forms a competing patch against the frame edge.
    for (let y = 0; y < image.height; y++) {
      for (let x = 0; x < image.width; x++) {
        const { x: u, y: v } = project(toSheet, { x: x + 0.5, y: y + 0.5 });
        if (u >= 0 && u <= 1 && v >= 0 && v <= 1) continue;
        if (x % 22 < 2 || y % 22 < 2) {
          image.data.set([65, 65, 62], (y * image.width + x) * 4);
        }
      }
    }

    const found = findReceipt(image);

    expect(found?.by).toBe("paper");
    expectCornersNear(quadOf(found), ANGLED, 12);
  });

  it("finds nothing without print", () => {
    const blank = photo({ sheet: ANGLED, paper: WHITE, table: DARK_TABLE, ink: WHITE });

    expect(findReceipt(blank)).toBeNull();
  });
});
