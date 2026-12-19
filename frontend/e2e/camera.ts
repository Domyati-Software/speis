import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "@playwright/test";

const L = [
  "0001101",
  "0011001",
  "0010011",
  "0111101",
  "0100011",
  "0110001",
  "0101111",
  "0111011",
  "0110111",
  "0001011",
];
const PARITY = [
  "LLLLLL",
  "LLGLGG",
  "LLGGLG",
  "LLGGGL",
  "LGLLGG",
  "LGGLLG",
  "LGGGLL",
  "LGLGLG",
  "LGLGGL",
  "LGGLGL",
];

const invert = (bits: string) => [...bits].map((b) => (b === "1" ? "0" : "1")).join("");

/** The 95 modules of an EAN-13 code, 1 for a bar. */
export function ean13Modules(code: string): string {
  const digits = [...code].map(Number);
  if (digits.length !== 13 || digits.some(Number.isNaN)) throw new Error(`not an EAN-13: ${code}`);
  const parity = PARITY[digits[0] as number] as string;
  const left = digits
    .slice(1, 7)
    .map((d, i) => {
      const l = L[d] as string;
      return parity[i] === "L" ? l : [...invert(l)].reverse().join("");
    })
    .join("");
  const right = digits
    .slice(7)
    .map((d) => invert(L[d] as string))
    .join("");
  return `101${left}01010${right}101`;
}

const WIDTH = 320;
const HEIGHT = 240;
const FPS = 10;

/**
 * A Y4M video for Chromium's fake camera: the barcode in view for `showSeconds`, then an empty
 * white frame for `gapSeconds`. Chromium loops the file, so the same package comes back.
 */
export function barcodeVideo(code: string, showSeconds = 1.5, gapSeconds = 3): string {
  const modules = ean13Modules(code);
  const scale = 2;
  const barsWidth = modules.length * scale;
  const left = Math.floor((WIDTH - barsWidth) / 2);
  const top = 60;
  const bottom = 180;
  const luma = Buffer.alloc(WIDTH * HEIGHT, 235);
  const blank = Buffer.alloc(WIDTH * HEIGHT, 235);
  for (let y = top; y < bottom; y++) {
    for (let x = 0; x < barsWidth; x++) {
      if (modules[Math.floor(x / scale)] === "1") luma[y * WIDTH + left + x] = 16;
    }
  }
  return writeY4m(`speis-barcode-${code}.y4m`, WIDTH, HEIGHT, [
    ...Array.from({ length: Math.round(showSeconds * FPS) }, () => luma),
    ...Array.from({ length: Math.round(gapSeconds * FPS) }, () => blank),
  ]);
}

/** A grey Y4M video of `frames`, each the luma of one frame, in the temp folder. */
function writeY4m(name: string, width: number, height: number, frames: Buffer[]): string {
  const chroma = Buffer.alloc((width * height) / 2, 128);
  const header = Buffer.from(`YUV4MPEG2 W${width} H${height} F${FPS}:1 Ip A1:1 C420jpeg\n`);
  const path = join(tmpdir(), name);
  writeFileSync(
    path,
    Buffer.concat([header, ...frames.flatMap((luma) => [Buffer.from("FRAME\n"), luma, chroma])]),
  );
  return path;
}

/** Launch options for Chromium with `video` as its camera. */
function fakeCameraWith(video: string) {
  return {
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      `--use-file-for-fake-video-capture=${video}`,
    ],
  };
}

export function fakeCamera(code: string) {
  return fakeCameraWith(barcodeVideo(code));
}

/** Stop the looping video before the same package comes back while we edit the list. */
export async function stopBarcodeCamera(page: Page) {
  await page.getByRole("button", { name: "Barcode", exact: true, pressed: true }).click();
}

/**
 * A Y4M video for Chromium's fake camera of a receipt lying turned a little on a dark table:
 * white paper with rows of thin strokes like print.
 */
function receiptVideo(): string {
  const width = 480;
  const height = 640;
  // The sheet's corners, clockwise from the top left.
  const corners = [
    [140, 90],
    [350, 110],
    [380, 560],
    [100, 540],
  ] as const;
  const inside = (x: number, y: number) =>
    corners.every(([ax, ay], i) => {
      const [bx, by] = corners[(i + 1) % 4] as readonly [number, number];
      return (bx - ax) * (y - ay) - (by - ay) * (x - ax) >= 0;
    });
  const luma = Buffer.alloc(width * height, 40);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!inside(x, y)) continue;
      const printed =
        y > 150 && y < 480 && x > 150 && x < 330 && y % 14 < 6 && x % 3 === 0 && (x >> 4) % 5;
      luma[y * width + x] = printed ? 30 : 230;
    }
  }
  return writeY4m("speis-receipt.y4m", width, height, [luma, luma]);
}

export function fakeReceiptCamera() {
  return fakeCameraWith(receiptVideo());
}
