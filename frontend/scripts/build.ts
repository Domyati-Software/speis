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
//
// A browser fetches what it finds further down before any script runs, so the homepage's preloads
// are in the script too and only a visitor gets them. The preloaded images are lazy in the page and
// load at once for a visitor. The tags that describe the page stay above the script, for readers
// that take only the start of a file.
const DESCRIBES =
  /<title>.*?<\/title>|<meta (?:name="(?:description|twitter:card)"|property="og:)[^>]*>|<link rel="(?:canonical|alternate)"[^>]*>/g;
const PRELOADS = /<link rel="(?:module)?preload"[^>]*>/g;
const CHARSET = '<meta charSet="utf-8"/>';
const app = readFileSync("dist/client/app.html", "utf8")
  .replace(/^.*?<head>/, "")
  .replace(CHARSET, "")
  .replace('<meta name="robots" content="noindex"/>', "");
const write = (html: string) =>
  `document.write(${JSON.stringify(html).replaceAll("<", "\\u003c")})`;
for (const page of ["dist/client/index.html", "dist/client/en.html"]) {
  const html = readFileSync(page, "utf8");
  const leave = html.match(/<script>try\{if\(localStorage\.getItem\("([^"]+)"\).*?<\/script>/);
  const [start, head, body] = html.replace(leave?.[0] ?? "", "").split(/(?<=<head>)|(?=<\/head>)/);
  if (!leave || !head?.includes(CHARSET)) throw new Error(`${page} has no script or no charset`);
  const describes = head.match(DESCRIBES)?.join("") ?? "";
  // The stylesheets stay in the page. Named here too, they keep their place between the pictures and
  // the code in the browser's queue.
  const styles = [...head.matchAll(/<link rel="stylesheet" (href="[^"]+")/g)].map(
    ([, href]) => `<link rel="preload" as="style" ${href}/>`,
  );
  const [pictures = [], code = []] = [/ as="image"/, /"modulepreload"/].map((kind) =>
    head.match(PRELOADS)?.filter((link) => kind.test(link)),
  );
  const rest = head.replace(CHARSET, "").replace(DESCRIBES, "").replace(PRELOADS, "");
  const openHousehold = [
    "while(head.firstChild!==own)head.firstChild.remove()",
    'document.documentElement.lang="de"',
    'history.replaceState(null,"","/open/home")',
    write(`${app}<plaintext hidden>`),
    'addEventListener("DOMContentLoaded",()=>document.querySelector("plaintext").remove())',
  ];
  const showHomepage = [
    write([...pictures, ...styles, ...code].join("")),
    'const early=[...head.querySelectorAll("[rel=preload]")].map((link)=>link.getAttribute("href"))',
    'const watch=new MutationObserver(()=>{for(const image of document.querySelectorAll("img[loading=lazy]"))if(early.includes(image.getAttribute("src")))image.loading="eager"})',
    "watch.observe(document,{childList:true,subtree:true})",
    'addEventListener("DOMContentLoaded",()=>watch.disconnect())',
  ];
  const script = [
    "{const own=document.currentScript,head=document.head;let account",
    `try{account=localStorage.getItem("${leave[1]}")}catch{}`,
    `if(account){${openHousehold.join(";")}}else{${showHomepage.join(";")}}`,
    "own.remove()}",
  ].join(";");
  writeFileSync(page, `${start}${CHARSET}${describes}<script>${script}</script>${rest}${body}`);
}

// Start writes HTML after Vite finishes bundling. Precache the completed client output.
const pwa = builder.config.plugins.find((plugin) => plugin.name === "vite-plugin-pwa")?.api as
  | VitePluginPWAAPI
  | undefined;
if (!pwa) throw new Error("Missing PWA plugin");
await pwa.generateSW();
