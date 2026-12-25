import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { chromium } from "@playwright/test";

const read = (file: string) => readFileSync(`dist/client/${file}`, "utf8");

test("the deployed files contain six localized public documents and a private SPA shell", () => {
  const origin = new URL(process.env.SITE_URL || "https://speis.jsorial.com").origin;
  const sitemap = read("sitemap.xml");
  const worker = read("sw.js");
  assert.ok(read("robots.txt").includes(`Sitemap: ${origin}/sitemap.xml`));
  assert.equal(sitemap.match(/<loc>/g)?.length, 6);
  const descriptions = new Set<string>();
  for (const path of [
    "/",
    "/impressum",
    "/datenschutz",
    "/en",
    "/en/impressum",
    "/en/datenschutz",
  ]) {
    const file = path === "/" ? "index.html" : `${path.slice(1)}.html`;
    const html = read(file);
    const lang = path.startsWith("/en") ? "en" : "de";
    assert.ok(html.includes(`<html lang="${lang}"`), path);
    const heading = html.match(/<h1[^>]*>(.*?)<\/h1>/s)?.[1];
    assert.ok(heading?.replace(/<[^>]+>/g, "").trim(), path);
    assert.doesNotMatch(html, /noindex/);
    if (path.endsWith("/impressum") || path.endsWith("/datenschutz")) {
      assert.doesNotMatch(html, /Max Mustermann|Musterstra(?:ß|ss)e 12|Impressum-Service/i, path);
    }
    assert.ok(html.includes(`rel="canonical" href="${origin}${path}"`), path);
    assert.ok(html.includes(`property="og:url" content="${origin}${path}"`), path);
    assert.equal(html.match(/rel="alternate"/g)?.length, 3);
    assert.match(html, /application\/ld\+json/);
    const description = html.match(/name="description" content="([^"]+)"/)?.[1];
    assert.ok(description, path);
    descriptions.add(description);
    assert.ok(sitemap.includes(`<loc>${origin}${path}</loc>`), path);
    assert.ok(worker.includes(file), file);
  }
  assert.equal(descriptions.size, 6);
  assert.match(read("app.html"), /name="robots" content="noindex"/);
  assert.ok(worker.includes("app.html"));
});

test("the homepage describes itself before its script", () => {
  for (const file of ["index.html", "en.html"]) {
    const html = read(file);
    // The HTML standard wants the charset within the first 1,024 bytes.
    assert.ok(html.slice(0, 1024).includes('<meta charSet="utf-8"/>'), file);
    const beforeScript = html.slice(0, html.indexOf("<script"));
    for (const tag of [
      "<title>",
      'name="description"',
      'property="og:title"',
      'property="og:image"',
      'rel="canonical"',
    ]) {
      assert.ok(beforeScript.includes(tag), `${file} has ${tag} after its script`);
    }
  }
});

test("a browser opens the built homepage for a visitor and the household for someone signed in", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  /** Opens a page of the build. The test answers for the server, so it needs none. */
  async function open(path: string, me: { status: number }, account?: string) {
    const origin = "https://speis.test";
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      serviceWorkers: "block",
      storageState: {
        cookies: [],
        origins: account
          ? [{ origin, localStorage: [{ name: "speis.account", value: account }] }]
          : [],
      },
    });
    const files: string[] = [];
    await context.route("**/*", (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname.startsWith("/api/")) return route.fulfill({ ...me, json: {} });
      files.push(pathname);
      const page = { "/": "/index.html", "/en": "/en.html" }[pathname];
      return route.fulfill({ path: `dist/client${page ?? pathname}` });
    });
    const page = await context.newPage();
    await page.addInitScript(() => {
      const look = () => {
        if (document.querySelector("#landing-hero-cta")?.checkVisibility()) {
          document.documentElement.dataset.sawHomepage = "";
        }
        requestAnimationFrame(look);
      };
      look();
    });
    const asked = page.waitForRequest("**/api/me");
    await page.goto(origin + path);
    // The app asks before it can change the address itself, so this is where the script left it.
    const startedAt = new URL((await asked).headers().referer ?? "").pathname;
    return { page, files, startedAt };
  }

  for (const path of ["/", "/en"]) {
    // Without an answer the app stays on the address and says so, which only its own code can do.
    const signedIn = await open(path, { status: 503 }, "someone");
    await signedIn.page.getByRole("alert").waitFor();
    assert.equal(signedIn.startedAt, "/open/home");
    assert.deepEqual(
      await signedIn.page.evaluate(() => ({
        sawHomepage: "sawHomepage" in document.documentElement.dataset,
        hiddenText: document.querySelectorAll("plaintext").length,
        titles: [...document.querySelectorAll("title")].map((title) => title.textContent),
        canonicals: document.querySelectorAll('[rel="canonical"]').length,
      })),
      { sawHomepage: false, hiddenText: 0, titles: ["Speis"], canonicals: 0 },
      path,
    );
    const homepageOnly = (file: string) => /^\/stores\/|market-basket|\/Home-.*js$/.test(file);
    assert.deepEqual(signedIn.files.filter(homepageOnly), [], path);

    const visitor = await open(path, { status: 401 });
    await visitor.page.locator("#landing-hero-cta").waitFor();
    assert.equal(new URL(visitor.page.url()).pathname, path);
    assert.equal(await visitor.page.locator("plaintext").count(), 0, path);
    assert.equal(
      await visitor.page.title(),
      read(path === "/" ? "index.html" : "en.html").match(/<title>(.*?)<\/title>/)?.[1],
    );
    const lateLogos = visitor.page.locator('.store-line img[loading="lazy"]');
    assert.equal(await lateLogos.count(), 0, `${path} waits for the layout to load its logos`);
  }
});

test("the client and version endpoint agree on the build ID", () => {
  const { id } = JSON.parse(read("version.json"));
  assert.ok(id && id !== "dev");
  assert.ok(
    readdirSync("dist/client/assets").some(
      (file) => file.endsWith(".js") && read(`assets/${file}`).includes(id),
    ),
  );
});

test("every generated page links to a stylesheet in the client build", () => {
  const files = readdirSync("dist/client", { recursive: true, encoding: "utf8" });
  for (const page of files.filter((file) => file.endsWith(".html"))) {
    const styles = [...read(page).matchAll(/<link rel="stylesheet" href="([^"]+)"/g)];
    assert.ok(styles.length, `Missing stylesheet on ${page}`);
    for (const [, href] of styles) {
      assert.ok(href && files.includes(href.slice(1)), `${page} links to missing ${href}`);
    }
  }
});
