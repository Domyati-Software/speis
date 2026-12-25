import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, type Page, test } from "@playwright/test";
import { build } from "vite";

/** The code of one file of the app, as a browser runs it. */
async function bundle(entry: string, define: Record<string, string>): Promise<string> {
  const result = await build({
    configFile: false,
    logLevel: "silent",
    define: { "process.env.NODE_ENV": '"production"', ...define },
    build: { write: false, lib: { entry, formats: ["es"] } },
  });
  if (!Array.isArray(result) || !result[0]) throw new Error(`${entry} did not build`);
  return result[0].output[0].code;
}

/**
 * Serves the app's own service worker over small pages, as version 1 until `deploy()`. A page shows
 * its version. `/deaf` never listens for a new version, like a page of an earlier version that missed
 * it. The tests' own server runs no service worker.
 */
async function serve() {
  let version = 1;
  const update = await bundle("src/pwa/update.ts", { __BUILD_ID__: '"1"' });
  const worker = await bundle("src/pwa/sw.ts", {
    "self.__WB_MANIFEST": '[{ url: "/app.html", revision: String(__VERSION__) }]',
  });
  const page = () => `<!doctype html><title>${version}</title><script type="module">
    if (!location.pathname.startsWith("/deaf")) (await import("/update.js")).keepUpdated();
  </script>`;
  const server = createServer((request, response) => {
    const script = {
      "/update.js": update,
      "/sw.js": worker.replaceAll("__VERSION__", `${version}`),
    }[request.url ?? ""];
    response.setHeader("Content-Type", script ? "text/javascript" : "text/html");
    response.setHeader("Cache-Control", "no-store");
    response.end(script ?? page());
  });
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
  return {
    origin: `http://localhost:${(server.address() as AddressInfo).port}`,
    deploy: () => version++,
    close: () => server.close(),
  };
}

/** Counts how often a page loads from here on. */
function countLoads(page: Page) {
  let loads = 0;
  page.on("load", () => loads++);
  return () => loads;
}

const isControlled = (page: Page) =>
  expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);

test("a new version reloads every open page once, also one that missed it, and a first install none", async ({
  context,
}) => {
  const app = await serve();
  const open = async (path: string) => {
    const page = await context.newPage();
    await page.goto(app.origin + path);
    return page;
  };
  const first = await open("/first");
  const firstLoads = countLoads(first);
  const deaf = await open("/deaf#part");
  // Only now, as a worker does not take over a page that is still loading.
  await first.evaluate(async () => {
    await navigator.serviceWorker.register("/sw.js", { type: "module" });
  });
  await isControlled(first);
  await isControlled(deaf);
  const later = await open("/later");
  // Longer than the worker gives a page to reload itself.
  await first.waitForTimeout(4_000);
  expect(firstLoads()).toBe(0);

  // They go to another screen without a load, as the app does.
  for (const page of [first, later]) {
    await page.evaluate(() => history.pushState(null, "", "/elsewhere"));
  }
  const pages = [first, deaf, later];
  const loads = pages.map(countLoads);
  for (const deploys of [1, 2]) {
    app.deploy();
    await later.evaluate(async () => (await navigator.serviceWorker.ready).update());
    for (const page of pages) await expect(page).toHaveTitle(`${1 + deploys}`);
    await first.waitForTimeout(4_000);
    expect(loads.map((count) => count())).toEqual([deploys, deploys, deploys]);
  }
  // A page that reloads itself keeps its screen.
  expect(pages.map((page) => new URL(page.url()).pathname)).toEqual([
    "/elsewhere",
    "/deaf",
    "/elsewhere",
  ]);
  app.close();
});
