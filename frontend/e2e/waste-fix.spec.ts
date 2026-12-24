import { expect, test } from "@playwright/test";
import { day, daysAgo, foodId, fridge, sendCommands, signIn } from "./support";

test("one tap shortens the shelf life of a food thrown away before its date", async ({ page }) => {
  const householdId = await signIn(page);
  const location = await fridge(page, householdId);
  const yogurt = await foodId(page, householdId, "Joghurt");
  const lot = { food_id: yogurt, location_id: location, expires_on: day(10) };
  await sendCommands(page, householdId, [
    { type: "add", occurred_at: daysAgo(6), ...lot, date_kind: "best_before", units: 2 },
  ]);
  await sendCommands(page, householdId, [{ type: "discard", lot }]);
  const fixedDays = async () => {
    const catalog = await (await page.request.get(`/api/households/${householdId}/foods`)).json();
    const food = catalog.foods.find((f: { id: string }) => f.id === yogurt);
    return food.predictions[location].fixed;
  };

  await page.goto(`/h/${householdId}/waste`);
  const top = page.locator("section", { hasText: "Am häufigsten weggeworfen" });
  await expect(top.getByText("Meist 6 Tage nach dem Einkauf")).toBeVisible();
  const shorten = top.getByRole("button", { name: "Künftig mit 5 Tagen rechnen" });
  await expect(shorten).toBeVisible();
  await expect
    .poll(async () => (await shorten.boundingBox())?.height ?? 0)
    .toBeGreaterThanOrEqual(44);
  await shorten.click();

  await expect(page.getByText("Joghurt · Kühlschrank: 5 Tage festgelegt")).toBeVisible();
  await expect(shorten).toHaveCount(0);
  await expect.poll(fixedDays).toBe(5);

  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(shorten).toBeVisible();
  await expect.poll(fixedDays).toBeNull();
});
