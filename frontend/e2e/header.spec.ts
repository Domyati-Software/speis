import { expect, type Locator, test } from "@playwright/test";
import { sendCommands, signIn } from "./support";

const bottomEdge = (item: Locator) => item.evaluate((el) => el.getBoundingClientRect().bottom);

test.describe("scrolling header", () => {
  test.beforeEach(async ({ page }) => {
    const householdId = await signIn(page);
    await sendCommands(
      page,
      householdId,
      Array.from({ length: 24 }, (_, i) => ({ type: "shopping_add", text: `Artikel ${i}` })),
    );
    await page.getByRole("link", { name: "Einkaufen" }).click();
    await expect(page.getByRole("checkbox")).toHaveCount(24);
  });

  test("the mobile header follows scroll direction while the tabs stay fixed", async ({ page }) => {
    const bar = page.locator(".household-bar");
    const tabs = page.getByRole("navigation");
    const viewportBottom = await page.evaluate(() => innerHeight);
    await expect(bar).toBeInViewport({ ratio: 1 });
    expect(await bottomEdge(tabs)).toBe(viewportBottom);

    await page.evaluate(() => window.scrollTo(0, 500));
    await expect.poll(() => bottomEdge(bar)).toBeLessThanOrEqual(0);
    expect(await bottomEdge(tabs)).toBe(viewportBottom);

    await page.evaluate(() => window.scrollBy(0, -50));
    await expect(bar).toBeInViewport({ ratio: 1 });
    expect(await bottomEdge(tabs)).toBe(viewportBottom);

    await page.evaluate(() => window.scrollBy(0, 50));
    await expect.poll(() => bottomEdge(bar)).toBeLessThanOrEqual(0);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.evaluate(() => window.scrollBy(0, 100));
    await expect(page.getByRole("link", { name: "Haushalt und Einstellungen" })).toBeInViewport({
      ratio: 1,
    });
    await expect(tabs).toBeInViewport({ ratio: 1 });
  });

  test("the entire header clears the screen with the offline banner above it", async ({
    page,
    context,
  }) => {
    const bar = page.locator(".household-bar");
    await context.setOffline(true);
    await expect(page.getByText(/^Offline/)).toBeInViewport();
    await bar.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().height));
    await expect.poll(() => bottomEdge(bar)).toBeLessThanOrEqual(0);
  });

  test("the header and shopping sheet keep their animations with either motion preference", async ({
    page,
  }) => {
    const bar = page.locator(".household-bar");
    await page.getByText("Artikel 0", { exact: true }).click();
    const sheet = page.getByRole("dialog");
    for (const reducedMotion of ["no-preference", "reduce"] as const) {
      await page.emulateMedia({ reducedMotion });
      await expect(bar).toHaveCSS("transition-duration", "0.2s");
      await expect(sheet).toHaveCSS("animation-name", "toast-in");
      await expect(sheet).toHaveCSS("animation-duration", "0.18s");
    }
  });

  test("a small reversal and a text resize leave the header fully hidden", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const bar = page.locator(".household-bar");
    await bar.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().height));
    await expect.poll(() => bottomEdge(bar)).toBeLessThanOrEqual(0);
    await page.evaluate(async () => {
      window.scrollBy(0, -10);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    expect(await bottomEdge(bar)).toBeLessThanOrEqual(0);

    await page.evaluate(() => window.scrollTo(0, 500));
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "20px";
    });
    expect(await bottomEdge(bar)).toBeLessThanOrEqual(0);
  });
});

test("the Speis wordmark stays intact on one line across mobile and desktop", async ({ page }) => {
  await page.goto("/");
  const landingBrand = page.locator("#landing-brand");
  for (const width of [360, 768]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(landingBrand).toContainText("Speis");
    const metrics = await landingBrand.evaluate((el) => ({
      clipped: el.scrollWidth > el.clientWidth + 1,
      docOverflow: document.documentElement.scrollWidth > window.innerWidth,
      whiteSpace: getComputedStyle(el).whiteSpace,
    }));
    expect(metrics, `landing viewport width ${width}`).toEqual({
      clipped: false,
      docOverflow: false,
      whiteSpace: "nowrap",
    });
  }

  await signIn(page, "Simon");
  const wordmark = page.locator(".household-bar .app-display");
  for (const width of [360, 390, 768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(wordmark).toHaveText("Speis");
    const metrics = await wordmark.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const lines = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
      return {
        lineCount: lines.length,
        clipped: el.scrollWidth > el.clientWidth + 1,
        docOverflow: document.documentElement.scrollWidth > window.innerWidth,
        whiteSpace: getComputedStyle(el).whiteSpace,
      };
    });
    expect(metrics, `viewport width ${width}`).toEqual({
      lineCount: 1,
      clipped: false,
      docOverflow: false,
      whiteSpace: "nowrap",
    });
  }
});
