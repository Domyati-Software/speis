import { expect, type Locator, type Page, test } from "@playwright/test";

/** Opens the homepage once React runs it: a receipt method opened on the server-rendered page
 * before then can fall shut again. The theme button turns on at that point. */
async function openHomepage(page: Page, language: "de" | "en") {
  await page.goto(language === "de" ? "/" : "/en");
  const theme = /^(Switch to (dark|light) mode|(Dunklen|Hellen) Modus aktivieren)$/;
  await expect(page.getByRole("button", { name: theme })).toBeEnabled();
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

/** Which receipts of a store the homepage says Speis reads. */
const ADVERTISED = [
  { store: "REWE", photo: true, pdf: true, email: true },
  { store: "Nahkauf", photo: true, pdf: true, email: true },
  { store: "BILLA", photo: true, pdf: true, email: false },
  { store: "dm", photo: true, pdf: true, email: false },
  { store: "Rossmann", photo: true, pdf: true, email: false },
  { store: "Lidl", photo: true, pdf: false, email: false },
  { store: "Netto", photo: true, pdf: false, email: false },
  { store: "SPAR", photo: true, pdf: false, email: false },
  { store: "HOFER", photo: true, pdf: false, email: false },
  { store: "Flink", photo: false, pdf: true, email: true },
] as const;

const METHODS = {
  de: {
    photo: "Kassenbon fotografieren",
    pdf: "eBon als PDF hochladen",
    email: "Per E-Mail weiterleiten",
  },
  en: { photo: "Photograph a receipt", pdf: "Upload a PDF receipt", email: "Forward by email" },
} as const;

async function expectLoaded(logo: Locator) {
  await expect(logo).toBeVisible();
  await expect
    .poll(() => logo.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
}

for (const language of ["de", "en"] as const) {
  test(`the ${language} homepage lists each store under the receipts Speis reads from it`, async ({
    page,
  }) => {
    await openHomepage(page, language);
    if (language === "de") {
      const read = page.getByRole("list", { name: "Liest Kassenbons von" });
      await expectLoaded(read.getByRole("img", { name: "BILLA" }));
    }
    const guide = page.locator("#ereceipts");
    await expect(guide.locator("details").first()).toContainText("Nahkauf");

    // The photo method starts open, and opening another closes it.
    for (const method of ["photo", "pdf", "email"] as const) {
      const title = METHODS[language][method];
      if (method !== "photo") await guide.getByText(title, { exact: true }).click();
      const details = guide.locator("details", { hasText: title });
      for (const { store, ...reads } of ADVERTISED) {
        const logo = details.getByRole("img", { name: store, exact: true, includeHidden: true });
        if (reads[method]) await expectLoaded(logo);
        else await expect(logo, `${store} by ${method}`).toHaveCount(0);
      }
    }
  });
}

for (const language of ["de", "en"] as const) {
  test(`the ${language} sample keeps keyboard focus and respects reduced motion`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openHomepage(page, language);
    const sample = page.locator(".pantry-note");
    const toggle = sample.getByRole("button");
    const read = language === "de" ? "Beispielbon einlesen" : "Try sample receipt";
    await expect(toggle).toHaveAccessibleName(read);
    await toggle.press("Enter");
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveAccessibleName(language === "de" ? "Bon ansehen" : "Show receipt");
    await expect(sample.locator("[data-tile]")).toHaveCount(3);
    await expect(sample.locator("li").first()).toHaveCSS("animation-name", "none");
    await toggle.press("Space");
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveAccessibleName(read);
    await expect(sample.locator("[data-tile]")).toHaveCount(0);
  });
}
