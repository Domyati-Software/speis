import { expect, type Page, test } from "@playwright/test";
import { day, foodId, fridge, sendCommands, signIn } from "./support";

declare global {
  interface Window {
    glides: number;
    left: string[];
  }
}

// The other specs run with reduced motion, see `playwright.config.ts`.
test.use({ contextOptions: { reducedMotion: "no-preference" } });

/** Counts the rows and groups that are sent gliding or growing from now on. */
async function countGlides(page: Page) {
  await page.evaluate(() => {
    window.glides = 0;
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...frames) {
      if (this.matches("[data-motion]")) window.glides += 1;
      return animate.apply(this, frames);
    };
  });
  return () => page.evaluate(() => window.glides);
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
  return householdId;
}

test("the row below glides up when a food leaves the list", async ({ page }) => {
  await twoFoods(page);
  const glides = await countGlides(page);
  await page.getByRole("button", { name: /· Milch$/ }).click();
  await expect(page.getByRole("link", { name: /^Milch / })).toHaveCount(0);
  await expect.poll(glides).toBeGreaterThan(0);
});

test("a row that leaves fades where it stood, out of everyone's reach", async ({ page }) => {
  await twoFoods(page);
  // The picture of the row is there for a fifth of a second, so the page notes it as it comes.
  await page.evaluate(() => {
    window.left = [];
    new MutationObserver((records) => {
      for (const node of records.flatMap((record) => [...record.addedNodes])) {
        if (node instanceof HTMLElement && node.classList.contains("row-leaving")) {
          window.left.push(`hidden ${node.getAttribute("aria-hidden")}, inert ${node.inert}`);
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page.getByRole("button", { name: /· Milch$/ }).click();
  await expect.poll(() => page.evaluate(() => window.left)).toEqual(["hidden true, inert true"]);
  await expect(page.locator(".row-leaving")).toHaveCount(0);
  await expect(page.getByRole("link", { name: /^Butter / })).toBeVisible();
});

test("with reduced motion the row below changes place at once", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await twoFoods(page);
  const glides = await countGlides(page);
  await page.getByRole("button", { name: /· Milch$/ }).click();
  await expect(page.getByRole("link", { name: /^Milch / })).toHaveCount(0);
  expect(await glides()).toBe(0);
});

test("a closed sheet leaves a copy nobody can reach, and focus goes back to its button", async ({
  page,
}) => {
  await twoFoods(page);
  const more = page.getByRole("button", { name: "Aktionen für Milch" });
  await more.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  const copy = page.locator(".sheet-leaving");
  await expect(copy).toHaveAttribute("aria-hidden", "true");
  await expect(copy).toHaveJSProperty("inert", true);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(copy).toHaveCount(0);
  await expect(more).toBeFocused();
});

test("focus stays inside when one sheet takes the place of another", async ({ page }) => {
  await twoFoods(page);
  const more = page.getByRole("button", { name: "Aktionen für Milch" });
  await more.click();
  await page.getByRole("button", { name: "Umräumen" }).click();
  const sheet = page.getByRole("dialog", { name: "Wohin mit Milch?" });
  await expect(sheet).toBeVisible();
  // The menu's copy fades where it stands, without a second backdrop over the new sheet.
  await expect(page.locator(".sheet-leaving[data-swap]")).toHaveCount(1);
  await expect.poll(() => sheet.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
});

test("a count beside a heading stays still while the list is filtered", async ({ page }) => {
  const householdId = await twoFoods(page);
  await page.goto(`/h/${householdId}/inventory`);
  await expect(page.getByRole("heading", { name: /Kühlschrank · 2/ })).toBeVisible();
  await page.getByRole("searchbox").fill("Mil");
  await expect(page.getByRole("heading", { name: /Kühlschrank · 1/ })).toBeVisible();
  await expect(page.locator(".pop-in")).toHaveCount(0);
});
