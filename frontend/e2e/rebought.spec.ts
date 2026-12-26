import { expect, type Page, test } from "@playwright/test";
import { day, daysAgo, foodId, fridge, sendCommands, signIn } from "./support";

const FREQUENT = "Häufig";

/** Milk bought `ago` days back, and opened the day after when `opened`. */
async function oldMilk(page: Page, householdId: string, ago: number, opened: boolean) {
  const lot = {
    food_id: await foodId(page, householdId, "Milch"),
    location_id: await fridge(page, householdId),
    expires_on: day(1),
  };
  await sendCommands(page, householdId, [
    { type: "add", occurred_at: daysAgo(ago), ...lot, date_kind: "best_before", units: 1 },
    ...(opened ? [{ type: "open", occurred_at: daysAgo(ago - 1), lot }] : []),
  ]);
}

async function buyMilk(page: Page) {
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await page.getByRole("group", { name: FREQUENT }).getByRole("button", { name: "Milch" }).click();
  await page.getByRole("button", { name: "Hinzufügen", exact: true }).click();
  await expect(page.getByRole("button", { name: /^1 hinzugefügt$/ })).toBeVisible();
}

test("buying a food again asks about the opened one from last week", async ({ page }) => {
  const householdId = await signIn(page);
  await oldMilk(page, householdId, 6, true);
  await buyMilk(page);

  const question = page.getByRole("group", { name: /^Noch Milch vom .+ da\? War schon offen\.$/ });
  await question.getByRole("button", { name: "Aufgebraucht" }).click();
  await expect(page.getByText("Milch getrunken")).toBeVisible();
  await expect(question).toBeHidden();

  // Undo brings the old milk back, and the question with it.
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await question.getByRole("button", { name: "Noch da" }).click();
  await expect(page.getByText("Milch ist noch da")).toBeVisible();
  await expect(question).toBeHidden();

  await page.getByRole("button", { name: "Auspacken beenden" }).click();
  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  // Both are still at home: the old one was answered, not removed. The inventory shows them as
  // one row. Home, which unpacking ends on, lists them apart and is still on screen for a moment,
  // so a count of the names would be met there.
  await expect(page.getByRole("link", { name: /^×2 Milch .*\bin 2 Teilen\b/ })).toBeVisible();
});

test("a sealed one from last week is a spare, so nothing is asked", async ({ page }) => {
  const householdId = await signIn(page);
  await oldMilk(page, householdId, 6, false);
  await buyMilk(page);
  await expect(page.getByRole("group", { name: /^Noch Milch/ })).toBeHidden();
});
