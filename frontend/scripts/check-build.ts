import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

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

test("the homepage opens with the app's own page for someone signed in", () => {
  const app = read("app.html");
  const styles = app.match(/\/assets\/index-[\w-]+\.css/g);
  assert.ok(styles?.length);
  for (const file of ["index.html", "en.html"]) {
    const first = read(file).match(/^<!DOCTYPE html><html[^>]*><head><script>(.*?)<\/script>/)?.[1];
    assert.match(first ?? "", /localStorage\.getItem\("speis\.account"\)/, file);
    for (const style of styles) assert.ok(first?.includes(style), `${file} lacks ${style}`);
    assert.ok(first?.includes("plaintext hidden"), file);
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
