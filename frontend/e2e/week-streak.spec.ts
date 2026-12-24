import { expect, test } from "@playwright/test";
import { day, daysAgo, foodId, fridge, sendCommands, signIn } from "./support";

test("Eat soon shows the household's weekly streak, and the week counts after one tap", async ({
  page,
}) => {
  const householdId = await signIn(page);
  const location = await fridge(page, householdId);
  const add = async (name: string, ago: number) => ({
    type: "add",
    occurred_at: daysAgo(ago),
    food_id: await foodId(page, householdId, name),
    location_id: location,
    expires_on: day(1),
    date_kind: "best_before",
    units: 1,
  });
  // Unpacked two weeks ago and last week, nothing yet this week.
  await sendCommands(page, householdId, [await add("Paprika", 14), await add("Butter", 7)]);

  await page.goto(`/h/${householdId}`);
  const streak = page.getByText(/^Serie: \d+ Woche/);
  await expect(streak).toHaveText(/^Serie: 2 Wochen Diese Woche zählt, sobald /);

  await page.getByRole("button", { name: "Aufessen · Paprika" }).click();

  await expect(streak).toHaveText("Serie: 3 Wochen Diese Woche zählt schon.");
});
