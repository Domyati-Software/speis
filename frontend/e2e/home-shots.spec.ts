import { expect, type Page, test } from "@playwright/test";
import { chooseLanguage, seedLivedInHousehold, signIn } from "./support";

const SHOTS = process.env.E2E_SHOTS;

async function capture(page: Page, name: string) {
  await expect(
    page.getByRole("link", { name: /^(Jemanden einladen|Invite someone)$/ }),
  ).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
  // Otherwise the fixed tabs sit across the middle of a full-page phone capture.
  if (name.endsWith("-full") && name !== "desktop-full") {
    const size = await page.evaluate(() => ({
      width: window.innerWidth,
      height: document.documentElement.scrollHeight,
    }));
    await page.setViewportSize(size);
  }
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    const file = colorScheme === "dark" ? name.replace(/-(fold|full)$/, "-dark-$1") : name;
    await page.screenshot({
      path: `${SHOTS}/${file}.png`,
      fullPage: name.endsWith("-full"),
      animations: "disabled",
    });
  }
  await page.emulateMedia({ colorScheme: "light" });
}

test.describe("screenshots of home", () => {
  test.skip(!SHOTS, "set E2E_SHOTS to a folder to take the screenshots");

  test("a household a few weeks in, with food that presses", async ({ page }) => {
    const householdId = await signIn(page, `Alex ${crypto.randomUUID().slice(0, 8)}`);
    await seedLivedInHousehold(page, householdId);
    await page.goto(`/h/${householdId}`);
    await expect(
      page.getByRole("button", { name: "Aufessen · Joghurt", exact: true }),
    ).toBeVisible();
    await capture(page, "phone-fold");
    await capture(page, "phone-full");

    await page.setViewportSize({ width: 320, height: 680 });
    await capture(page, "phone-320-full");
    await page.setViewportSize({ width: 1280, height: 900 });
    await capture(page, "desktop-full");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/h/${householdId}/settings`);
    await chooseLanguage(page, "English");
    await page.getByRole("link", { name: "Home", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Eat soon · 5", exact: true })).toBeVisible();
    await capture(page, "phone-en-full");
  });

  test("the same household with nothing that presses", async ({ page }) => {
    const householdId = await signIn(page, `Alex ${crypto.randomUUID().slice(0, 8)}`);
    await seedLivedInHousehold(page, householdId, { urgent: false });
    await page.goto(`/h/${householdId}`);
    await expect(page.getByRole("heading", { name: "Heute eilt nichts" })).toBeVisible();
    await capture(page, "calm-phone-full");
  });

  test("a household that has nothing yet", async ({ page }) => {
    await signIn(page, `Alex ${crypto.randomUUID().slice(0, 8)}`);
    await capture(page, "empty-phone-full");
  });
});
