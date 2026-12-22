import { expect, type Page, test } from "@playwright/test";

/** Opens the English homepage once React runs it: a receipt method opened on the server-rendered
 * page before then can fall shut again. The theme button turns on at that point. */
async function openHomepage(page: Page) {
  await page.goto("/en");
  await expect(page.getByRole("button", { name: /^Switch to (dark|light) mode$/ })).toBeEnabled();
}

test("homepage menu jumps to the example shopping list on a phone", async ({ page }) => {
  await page.goto("/");
  const menu = page.getByRole("button", { name: "Hauptmenü" });
  await menu.click();
  const links = page.getByRole("navigation", { name: "Hauptmenü" });
  await expect(links).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(links).toBeHidden();
  await menu.click();
  await links.getByRole("link", { name: "Einkaufsliste" }).click();
  await expect(links).toBeHidden();
  await expect(
    page.getByRole("heading", { name: "Eine Einkaufsliste, die euren Vorrat kennt." }),
  ).toBeInViewport();

  const bread = page.getByRole("checkbox", { name: "Sauerteigbrot" });
  await bread.check();
  await expect(
    page.getByRole("listitem").filter({ has: bread }).getByText("Von dir eingepackt"),
  ).toBeVisible();
  await bread.press("Space");
  await expect(bread).not.toBeChecked();
});

test("desktop homepage supports keyboard navigation in English", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/en");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  const start = page.getByRole("link", { name: "Get started free" });
  await expect(start).toBeFocused();
  await expect(start).toHaveAttribute("href", "/login");

  const nav = page.getByRole("navigation", { name: "Main menu" });
  await nav.getByRole("link", { name: "Receipts" }).press("Enter");
  await expect(page.getByRole("heading", { name: "From receipt to pantry." })).toBeInViewport();
  await page.getByText("Upload a PDF receipt").press("Enter");
  await expect(page.getByText(/Save the digital receipt/)).toBeVisible();
});

test("the English homepage carries dark mode and language through sign-up", async ({ page }) => {
  await page.goto("/en");
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await page.getByRole("link", { name: "Get started free" }).click();
  const signIn = page.getByRole("link", { name: "Sign in with Google" });
  await expect(signIn).toHaveAttribute("href", /[?&]locale=en\b/);
  await expect(page.locator("html")).toHaveAttribute("data-app-theme", "dark");
  await page.getByLabel("Your name").fill(`E2E ${crypto.randomUUID().slice(0, 8)}`);
  await page.getByRole("button", { name: "Dev sign-in" }).click();
  await expect(page).toHaveURL(/\/welcome\?step=intro/);
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.locator("html")).toHaveAttribute("data-app-theme", "dark");
});

test("the homepage lists BILLA for photos and PDFs only", async ({ page }) => {
  await page.goto("/");
  const stores = page.getByRole("list", { name: "Liest Kassenbons von" });
  const logo = stores.getByRole("img", { name: "BILLA" });
  await expect(logo).toBeVisible();
  await expect
    .poll(() => logo.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);

  await openHomepage(page);
  const supported = page.getByRole("list", { name: "Supported stores" });
  const billa = supported.getByRole("img", { name: "BILLA" });
  await expect(billa).toBeVisible();
  await page.getByText("Upload a PDF receipt").click();
  await expect(billa).toBeVisible();
  await page.getByText("Forward by email").click();
  await expect(supported.getByRole("img", { name: "REWE" })).toBeVisible();
  await expect(billa).toHaveCount(0);
});

test("the homepage lists Lidl for photos only", async ({ page }) => {
  await openHomepage(page);
  const supported = page.getByRole("list", { name: "Supported stores" });
  const lidl = supported.getByRole("img", { name: "Lidl" });
  await expect(lidl).toBeVisible();
  await expect
    .poll(() => lidl.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  await page.getByText("Upload a PDF receipt").click();
  await expect(lidl).toHaveCount(0);
  await page.getByText("Photograph a receipt").click();
  await expect(lidl).toBeVisible();
});

test("the homepage lists SPAR for photos only", async ({ page }) => {
  await page.goto("/en");
  const logo = (method: string, store: string) =>
    page
      .locator("details", { hasText: method })
      .getByRole("img", { name: store, includeHidden: true });
  const spar = logo("Photograph a receipt", "SPAR");
  await expect(spar).toBeVisible();
  await expect
    .poll(() => spar.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  for (const method of ["Upload a PDF receipt", "Forward by email"]) {
    await expect(logo(method, "REWE")).toHaveCount(1);
    await expect(logo(method, "SPAR")).toHaveCount(0);
  }
});

test("the homepage lists HOFER for photos only, in both languages", async ({ page }) => {
  for (const [path, photo, pdf, email] of [
    ["/en", "Photograph a receipt", "Upload a PDF receipt", "Forward by email"],
    ["/", "Kassenbon fotografieren", "eBon als PDF hochladen", "Per E-Mail weiterleiten"],
  ] as const) {
    await page.goto(path);
    const logo = (method: string, store: string) =>
      page
        .locator("details", { hasText: method })
        .getByRole("img", { name: store, includeHidden: true });
    const hofer = logo(photo, "HOFER");
    await expect(hofer).toBeVisible();
    await expect
      .poll(() => hofer.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0);
    for (const method of [pdf, email]) {
      await expect(logo(method, "REWE")).toHaveCount(1);
      await expect(logo(method, "HOFER")).toHaveCount(0);
    }
  }
});

test("the homepage lists Netto for photos only", async ({ page }) => {
  await page.goto("/en");
  const logo = (method: string, store: string) =>
    page
      .locator("details", { hasText: method })
      .getByRole("img", { name: store, includeHidden: true });
  const netto = logo("Photograph a receipt", "Netto");
  await expect(netto).toBeVisible();
  await expect
    .poll(() => netto.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  for (const method of ["Upload a PDF receipt", "Forward by email"]) {
    await expect(logo(method, "REWE")).toHaveCount(1);
    await expect(logo(method, "Netto")).toHaveCount(0);
  }
});

test("the homepage lists Nahkauf for photos, PDFs and email", async ({ page }) => {
  for (const path of ["/", "/en"]) {
    await page.goto(path);
    const methods = page.locator("#ereceipts details");
    await expect(methods.first()).toContainText("Nahkauf");
    await expect(methods.first().getByRole("img", { name: "Nahkauf" })).toBeVisible();
    await expect(methods.locator('img[alt="Nahkauf"]')).toHaveCount(3);
  }
});

test("the homepage lists Flink for PDFs and email only", async ({ page }) => {
  await page.goto("/en");
  const logo = (method: string, store: string) =>
    page
      .locator("details", { hasText: method })
      .getByRole("img", { name: store, includeHidden: true });
  for (const method of ["Upload a PDF receipt", "Forward by email"]) {
    await expect(logo(method, "Flink")).toHaveCount(1);
  }
  await expect(logo("Photograph a receipt", "REWE")).toHaveCount(1);
  await expect(logo("Photograph a receipt", "Flink")).toHaveCount(0);
  const flink = logo("Upload a PDF receipt", "Flink");
  await expect
    .poll(() => flink.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
});

for (const store of ["dm", "Rossmann"]) {
  test(`the homepage lists ${store} for photos and PDFs only`, async ({ page }) => {
    await page.goto("/en");
    const logo = (method: string, name: string) =>
      page.locator("details", { hasText: method }).getByRole("img", { name, includeHidden: true });
    for (const method of ["Photograph a receipt", "Upload a PDF receipt"]) {
      await expect(logo(method, store)).toHaveCount(1);
    }
    await expect(logo("Forward by email", "REWE")).toHaveCount(1);
    await expect(logo("Forward by email", store)).toHaveCount(0);
    const photo = logo("Photograph a receipt", store);
    await expect(photo).toBeVisible();
    await expect
      .poll(() => photo.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0);
  });
}
