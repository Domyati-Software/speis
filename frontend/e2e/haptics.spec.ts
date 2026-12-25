import { expect, test } from "@playwright/test";
import { day, foodId, fridge, sendCommands, signIn } from "./support";

// The phone stays silent for people who asked for less motion, which the other specs do: see
// `playwright.config.ts`.
test.use({ contextOptions: { reducedMotion: "no-preference" } });

test("eating a food and ticking off shopping answer with a short buzz", async ({ page }) => {
  await page.addInitScript(() => {
    const buzzes: unknown[] = [];
    Object.assign(window, { buzzes });
    Object.defineProperty(navigator, "vibrate", {
      value: (pattern: unknown) => buzzes.push(pattern) > 0,
    });
  });
  const buzzes = () => page.evaluate(() => (window as unknown as { buzzes: number[] }).buzzes);
  const id = await signIn(page);
  await sendCommands(page, id, [
    {
      type: "add",
      food_id: await foodId(page, id, "Joghurt"),
      location_id: await fridge(page, id),
      expires_on: day(1),
      date_kind: "best_before",
      units: 1,
    },
    { type: "shopping_add", text: "Klopapier" },
  ]);
  await page.reload();

  await page.getByRole("button", { name: "Aufessen · Joghurt" }).click();
  await expect(page.getByRole("button", { name: "Rückgängig" })).toBeVisible();
  expect(await buzzes()).toEqual([15]);

  await page.getByRole("link", { name: "Einkaufen", exact: true }).click();
  const entry = page.getByRole("checkbox", { name: "Klopapier", exact: true });
  await entry.check();
  expect(await buzzes()).toEqual([15, 10]);
  // Taking it out of the basket again is silent.
  await entry.uncheck();
  expect(await buzzes()).toEqual([15, 10]);
});
