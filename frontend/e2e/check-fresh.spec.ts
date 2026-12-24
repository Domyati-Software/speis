import { expect, test } from "@playwright/test";
import { day, daysAgo, foodId, fridge, sendCommands, signIn } from "./support";

test("a check opened from a reminder asks about food the phone had not loaded yet", async ({
  page,
}) => {
  const householdId = await signIn(page);
  const location = await fridge(page, householdId);
  const add = async (name: string, ago: number) => ({
    type: "add",
    occurred_at: daysAgo(ago),
    food_id: await foodId(page, householdId, name),
    location_id: location,
    // A week after it came in: long past, whatever Speis has learned about the food by then.
    expires_on: day(7 - ago),
    date_kind: "best_before",
    units: 1,
  });
  // Someone else filled the kitchen. This phone still holds its copy of an empty one.
  await sendCommands(page, householdId, [
    await add("Paprika", 25),
    await add("Frischkäse", 24),
    await add("Butter", 23),
  ]);

  // The reminder is tapped a minute later: the saved copy shows first, and fresh stock follows.
  await page.addInitScript(() => {
    const now = Date.now.bind(Date);
    Date.now = () => now() + 60_000;
  });
  await page.goto(`/h/${householdId}/check?unsure=true`);

  await expect(page.getByRole("heading", { name: "Paprika" })).toBeVisible();
  // The run it starts is a whole one: an answer moves on.
  await page.getByRole("button", { name: "Noch da", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Paprika" })).toBeHidden();
});
