import { expect, type Page, test } from "@playwright/test";
import { seedLivedInHousehold, signIn } from "./support";

const SHOTS = process.env.E2E_SHOTS;

// Playwright otherwise paints the fixed tabs across the middle of a full-page capture.
async function fullPhone(page: Page, name: string) {
  const size = await page.evaluate(() => ({
    width: window.innerWidth,
    height: document.documentElement.scrollHeight,
  }));
  await page.setViewportSize(size);
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

test.describe("screenshots of home", () => {
  test.skip(!SHOTS, "set E2E_SHOTS to a folder to take the screenshots");

  test("a household a few weeks in, with food that presses", async ({ page }) => {
    const householdId = await signIn(page, `Alex ${crypto.randomUUID().slice(0, 8)}`);
    await seedLivedInHousehold(page, householdId);

    await page.goto(`/h/${householdId}`);
    await expect(page.getByRole("button", { name: "Aufessen · Joghurt" })).toBeVisible();
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${SHOTS}/phone-fold.png` });
    await fullPhone(page, "phone-full");

    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForTimeout(600);
    await fullPhone(page, "phone-dark-full");
    await page.emulateMedia({ colorScheme: "light" });

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${SHOTS}/desktop-full.png`, fullPage: true });
  });

  test("the same household with nothing that presses", async ({ page }) => {
    const householdId = await signIn(page, `Alex ${crypto.randomUUID().slice(0, 8)}`);
    await seedLivedInHousehold(page, householdId, { urgent: false });

    await page.goto(`/h/${householdId}`);
    await expect(page.getByRole("heading", { name: "Heute eilt nichts" })).toBeVisible();
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(600);
    await fullPhone(page, "calm-phone-full");
  });

  test("a household that has nothing yet", async ({ page }) => {
    await signIn(page, `Alex ${crypto.randomUUID().slice(0, 8)}`);
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(600);
    await fullPhone(page, "empty-phone-full");
  });
});
