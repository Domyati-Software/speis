import { expect, type Locator, type Page, test } from "@playwright/test";
import { sendCommands, signIn } from "./support";

const bottomEdge = (item: Locator) => item.evaluate((el) => el.getBoundingClientRect().bottom);

const wordmarkMetrics = (item: Locator) =>
  item.evaluate((el) => {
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

const headerLayout = (page: Page, expectEmptyBubble: boolean) =>
  page.evaluate((expectEmpty) => {
    const vw = window.innerWidth;
    const header = document.querySelector<HTMLElement>("header");
    const logo = header?.querySelector<HTMLImageElement>('.household-bar img[src="/logo.svg"]');
    const bubble = header?.querySelector<HTMLElement>('[data-testid="home-bubble"]');
    if (!header || !logo || !bubble) return null;
    const topControls = Array.from(header.querySelectorAll<HTMLElement>("a, button")).filter(
      (el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.top < 120;
      },
    );
    const logoRect = logo.getBoundingClientRect();
    return {
      logoIntact: Math.round(logoRect.width) === 28 && Math.round(logoRect.height) === 28,
      headerOverflow: header.scrollWidth > header.clientWidth + 1,
      offscreen: topControls.some((el) => {
        const r = el.getBoundingClientRect();
        return r.left < -1 || r.right > vw + 1;
      }),
      emptyCompact: expectEmpty ? bubble.getBoundingClientRect().width <= 48 : true,
    };
  }, expectEmptyBubble);

test.describe("scrolling header", () => {
  test.beforeEach(async ({ page }) => {
    const householdId = await signIn(page);
    await sendCommands(
      page,
      householdId,
      Array.from({ length: 24 }, (_, i) => ({ type: "shopping_add", text: `Artikel ${i}` })),
    );
    await page.getByRole("link", { name: "Einkaufen", exact: true }).click();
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
      await expect(sheet).toHaveCSS("animation-name", "sheet-in");
      await expect(sheet).toHaveCSS("animation-duration", "0.34s");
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

const INTACT_WORDMARK = {
  lineCount: 1,
  clipped: false,
  docOverflow: false,
  whiteSpace: "nowrap",
};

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

  const householdId = await signIn(page);
  const wordmark = page.locator(".household-bar .app-display");
  for (const width of [320, 360, 390, 430, 768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(wordmark).toHaveText("Speis");
    expect(await wordmarkMetrics(wordmark), `viewport width ${width}`).toEqual(INTACT_WORDMARK);
  }

  let activeName = "";
  await page.route("**/api/me", async (route) => {
    const res = await route.fetch();
    const json = await res.json();
    for (const h of json?.households ?? []) {
      if (h.id === householdId) h.name = activeName;
    }
    await route.fulfill({ response: res, body: JSON.stringify(json) });
  });

  for (const name of [
    "Wohngemeinschaft Aleksandra Wiśniewska-Kowalczyk & Freunde!!",
    "Donaudampfschifffahrtsgesellschaftskapitänsfamilienhaushalt1",
    "",
  ]) {
    activeName = name;
    await page.goto(`/h/${householdId}`);
    await expect(wordmark).toHaveText("Speis");
    const bubble = page.getByTestId("home-bubble");
    if (name) {
      await expect(bubble).toHaveAttribute("title", name);
      await expect(bubble).toHaveAttribute("aria-label", `Haushalt wechseln: ${name}`);
    } else {
      await expect(bubble).not.toHaveAttribute("title");
      await expect(bubble).toHaveAttribute("aria-label", "Haushalt wechseln");
    }

    for (const width of [320, 390, 430, 1024, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      expect(await wordmarkMetrics(wordmark), `name="${name}" wordmark at ${width}px`).toEqual(
        INTACT_WORDMARK,
      );
      expect(await headerLayout(page, name === ""), `name="${name}" layout at ${width}px`).toEqual({
        logoIntact: true,
        headerOverflow: false,
        offscreen: false,
        emptyCompact: true,
      });
    }
  }

  const fontDelta = await wordmark.evaluate((el) => {
    const loadedW = el.getBoundingClientRect().width;
    el.style.fontFamily = '"Fraunces Fallback", Georgia, serif';
    const fallbackW = el.getBoundingClientRect().width;
    el.style.fontFamily = "";
    return Math.abs(loadedW - fallbackW);
  });
  expect(fontDelta).toBeLessThan(2);
});
