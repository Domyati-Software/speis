import { mkdir, readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { build } from "vite";

// Bundle the actual app components, fonts and illustrations into a portable reference.
// Keep it out of the web client and its offline cache.
const result = await build({
  configFile: false,
  publicDir: false,
  plugins: [tailwindcss(), react()],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    write: false,
    lib: { entry: "scripts/design-system/guide.tsx", name: "SpeisGuide", formats: ["iife"] },
  },
});
const bundle = Array.isArray(result) ? result[0] : result;
if (!bundle || !("output" in bundle)) throw new Error("Missing design system bundle");
const js = bundle.output.find((file) => file.type === "chunk");
const css = bundle.output.find((file) => file.type === "asset" && file.fileName.endsWith(".css"));
if (!js || css?.type !== "asset") throw new Error("Missing guide scripts or styles");
const logo = (await readFile("public/logo.svg")).toString("base64");
const html = `<!doctype html>
<html lang="en" data-app-theme="light">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Speis design system</title>
<link rel="icon" href="data:image/svg+xml;base64,${logo}">
<style>${css.source}</style>
<div id="guide"></div>
<script>${js.code.replaceAll("</script", "<\\/script")}</script>
</html>`;
await mkdir("../dist", { recursive: true });
const output = "../dist/Speis-Design-System";
await writeFile(`${output}.html`, html);
console.log("Wrote dist/Speis-Design-System.html at the repository root.");

if (process.argv.includes("--pdf")) {
  const { chromium } = await import("@playwright/test");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ offline: true, reducedMotion: "reduce" });
    await page.goto(pathToFileURL(`${output}.html`).href);
    await page.locator("#patterns").waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.pdf({ path: `${output}.pdf`, preferCSSPageSize: true, printBackground: true });
    console.log("Wrote dist/Speis-Design-System.pdf at the repository root.");
  } finally {
    await browser.close();
  }
}
