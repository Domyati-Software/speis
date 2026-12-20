// Find the receipt in a photo and in its redacted copy with the app's own scanner, and draw both
// outlines on the copy: solid magenta for the original, dashed cyan for the copy.
//
//   node scripts/compare-borders.ts ORIGINAL REDACTED NEW_OVERLAY.png
//
// It prints both outlines and fails when either is missing or found another way. Whether an
// outline clips a row only the overlay shows.
import { writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import { build, type Rollup } from "vite";

declare global {
  interface Window {
    scan: typeof import("../src/add/scan");
  }
}

const paths = process.argv.slice(2);
if (paths.length !== 3) {
  throw new Error("Usage: node scripts/compare-borders.ts ORIGINAL REDACTED NEW_OVERLAY.png");
}
// Built in memory, so the photos never pass through a web server.
const bundle = (await build({
  configFile: false,
  logLevel: "error",
  build: { write: false, lib: { entry: "src/add/scan.ts", name: "scan", formats: ["iife"] } },
})) as Rollup.RollupOutput[];
const entry = bundle
  .flatMap((output) => output.output)
  .find((chunk): chunk is Rollup.OutputChunk => chunk.type === "chunk" && chunk.isEntry);
if (!entry) throw new Error("The scanner did not build");

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.setContent('<input type="file" multiple>');
  await page.addScriptTag({ content: entry.code });
  const input = page.locator("input");
  await input.setInputFiles(paths.slice(0, 2));
  const { original, redacted, overlay } = await input.evaluate(
    async (element: HTMLInputElement) => {
      const files = element.files;
      if (files?.length !== 2) throw new Error("Expected two photos");
      const before = await window.scan.openPhoto(files[0] as File);
      const after = await window.scan.openPhoto(files[1] as File);
      if (before.width !== after.width || before.height !== after.height) {
        throw new Error("The displayed image dimensions changed");
      }
      const original = window.scan.look(before);
      const redacted = window.scan.look(after);
      const canvas = document.createElement("canvas");
      canvas.width = after.width;
      canvas.height = after.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("No 2D canvas");
      ctx.drawImage(after, 0, 0);
      const width = Math.max(2, Math.max(after.width, after.height) / 500);
      for (const [found, colour, dash] of [
        [original, "magenta", []],
        [redacted, "cyan", [3 * width, 2 * width]],
      ] as const) {
        if (!found) continue;
        ctx.beginPath();
        for (const { x, y } of found.quad) ctx.lineTo(x, y);
        ctx.closePath();
        ctx.strokeStyle = colour;
        ctx.lineWidth = width;
        ctx.setLineDash(dash);
        ctx.stroke();
      }
      return { original, redacted, overlay: canvas.toDataURL().split(",")[1] ?? "" };
    },
  );
  console.log(JSON.stringify({ original, redacted }));
  writeFileSync(paths[2] as string, Buffer.from(overlay, "base64"), { flag: "wx", mode: 0o600 });
  if (!original || !redacted || original.by !== redacted.by) process.exitCode = 1;
} finally {
  await browser.close();
}
