// Run from frontend/. Build the scanner in memory so the photos never need a web server.
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const paths = process.argv.slice(2);
if (paths.length !== 3) {
  throw new Error("Usage: node compare-borders.mjs ORIGINAL REDACTED NEW_OVERLAY.png");
}
const require = createRequire(resolve("package.json"));
const { chromium } = require("@playwright/test");
const { build } = require("vite");
const bundle = await build({
  configFile: false,
  logLevel: "error",
  build: {
    write: false,
    lib: { entry: "src/add/scan.ts", name: "scan", formats: ["iife"] },
  },
});
const entry = [bundle]
  .flat()
  .flatMap((b) => b.output)
  .find((chunk) => chunk.isEntry);
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.setContent('<input type="file" multiple>');
  await page.addScriptTag({ content: entry.code });
  const input = page.locator("input");
  await input.setInputFiles(paths.slice(0, 2));
  const { original, redacted, overlay } = await input.evaluate(async ({ files }) => {
    const before = await window.scan.openPhoto(files[0]);
    const after = await window.scan.openPhoto(files[1]);
    if (before.width !== after.width || before.height !== after.height) {
      throw new Error("The displayed image dimensions changed");
    }
    const original = window.scan.look(before);
    const redacted = window.scan.look(after);
    const canvas = document.createElement("canvas");
    canvas.width = after.width;
    canvas.height = after.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(after, 0, 0);
    const width = Math.max(2, Math.max(after.width, after.height) / 500);
    for (const [result, colour] of [
      [original, "magenta"],
      [redacted, "cyan"],
    ]) {
      if (!result) continue;
      ctx.beginPath();
      for (const { x, y } of result.quad) ctx.lineTo(x, y);
      ctx.closePath();
      ctx.strokeStyle = colour;
      ctx.lineWidth = width;
      if (result === redacted) ctx.setLineDash([3 * width, 2 * width]);
      ctx.stroke();
    }
    return { original, redacted, overlay: canvas.toDataURL().split(",")[1] };
  });
  console.log(JSON.stringify({ original, redacted }));
  writeFileSync(paths[2], Buffer.from(overlay, "base64"), { flag: "wx", mode: 0o600 });
  if (!original || !redacted || original.by !== redacted.by) process.exitCode = 1;
} finally {
  await browser.close();
}
