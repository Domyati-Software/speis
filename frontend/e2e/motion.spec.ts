import { expect, type Page, test } from "@playwright/test";
import { day, foodId, fridge, sendCommands, signIn } from "./support";

/** Counts the rows and blocks that are sent gliding from now on. */
async function countGlides(page: Page) {
  await page.evaluate(() => {
    const counter = window as unknown as { glides: number };
    counter.glides = 0;
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...frames) {
      if (this.matches("[data-motion]")) counter.glides += 1;
      return animate.apply(this, frames);
    };
  });
  return () => page.evaluate(() => (window as unknown as { glides: number }).glides);
}

async function twoFoods(page: Page) {
  const householdId = await signIn(page);
  const [milk, butter, location] = await Promise.all([
    foodId(page, householdId, "Milch"),
    foodId(page, householdId, "Butter"),
    fridge(page, householdId),
  ]);
  const lot = { type: "add", location_id: location, date_kind: "best_before", units: 1 };
  await sendCommands(page, householdId, [
    { ...lot, food_id: milk, expires_on: day(1) },
    { ...lot, food_id: butter, expires_on: day(2) },
  ]);
  await page.reload();
  await expect(page.getByRole("link", { name: /^Butter / })).toBeVisible();
}

test("the row below glides up when a food leaves the list", async ({ page }) => {
  await twoFoods(page);
  const glides = await countGlides(page);
  await page.getByRole("button", { name: /· Milch$/ }).click();
  await expect(page.getByRole("link", { name: /^Milch / })).toHaveCount(0);
  await expect.poll(glides).toBeGreaterThan(0);
});

test("with reduced motion the row below changes place at once", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await twoFoods(page);
  const glides = await countGlides(page);
  await page.getByRole("button", { name: /· Milch$/ }).click();
  await expect(page.getByRole("link", { name: /^Milch / })).toHaveCount(0);
  expect(await glides()).toBe(0);
});
