import { readFileSync, writeFileSync } from "node:fs";
import { createBuilder } from "vite";
import type { VitePluginPWAAPI } from "vite-plugin-pwa";

// Both Vite environments must see the same version, including the /version.json route.
const builder = await createBuilder({
  define: { __BUILD_ID__: JSON.stringify(Date.now().toString(36)) },
});
await builder.buildApp();

// The homepage's first script sends someone signed in on to their household (`leaveHomepage.ts`).
// In the build it writes the app's own page in place of the homepage, so a launch from "/" loads one
// page, as "/open/home" does. It goes above the stylesheets, because a script waits for those.
const app = readFileSync("dist/client/app.html", "utf8")
  .replace(/^.*?<head>/, "")
  .replace('<meta name="robots" content="noindex"/>', "");
const inScript = (html: string) => JSON.stringify(html).replaceAll("<", "\\u003c");
for (const page of ["dist/client/index.html", "dist/client/en.html"]) {
  const html = readFileSync(page, "utf8");
  const leave = html.match(/<script>try\{if\(localStorage\.getItem\("([^"]+)"\).*?<\/script>/);
  if (!leave) throw new Error(`${page} has no script that opens the household`);
  const open = `<script>try{if(localStorage.getItem("${leave[1]}")){document.documentElement.lang="de";history.replaceState(null,"","/open/home");document.write(${inScript(`${app}<plaintext hidden>`)});addEventListener("DOMContentLoaded",()=>document.querySelector("plaintext").remove())}}catch{}document.currentScript.remove()</script>`;
  writeFileSync(
    page,
    html.replace(leave[0], "").replace("<head>", () => `<head>${open}`),
  );
}

// Start writes HTML after Vite finishes bundling. Precache the completed client output.
const pwa = builder.config.plugins.find((plugin) => plugin.name === "vite-plugin-pwa")?.api as
  | VitePluginPWAAPI
  | undefined;
if (!pwa) throw new Error("Missing PWA plugin");
await pwa.generateSW();
