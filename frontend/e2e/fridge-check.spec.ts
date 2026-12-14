import { expect, test } from "@playwright/test";
import { day, foodId, fridge, sendCommands, signIn } from "./support";

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

test("items nobody confirmed for weeks are unsure; a check sorts them out", async ({ page }) => {
  const householdId = await signIn(page);
  const location = await fridge(page, householdId);
  const add = async (name: string, ago: number) => ({
    type: "add",
    occurred_at: daysAgo(ago),
    food_id: await foodId(page, householdId, name),
    location_id: location,
    expires_on: day(20),
    date_kind: "best_before",
    units: 1,
  });
  await sendCommands(page, householdId, [
    await add("Paprika", 25),
    await add("Frischkäse", 24),
    await add("Milch", 0),
  ]);

  await page.getByRole("link", { name: "Vorrat" }).click();
  await page.getByRole("link", { name: /2 Sachen, bei denen wir unsicher sind/ }).click();
  await expect(page.getByRole("heading", { name: "Paprika" })).toBeVisible();
  await page.getByRole("button", { name: "Weg", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Frischkäse" })).toBeVisible();
  await page.getByRole("button", { name: "Weg", exact: true }).click();

  await expect(page.getByRole("heading", { name: "Kühlschrank ist aktuell" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Die 2, die weg waren" })).toBeVisible();
  const paprika = page.getByRole("group", { name: "Was ist mit Paprika passiert" });
  await paprika.getByRole("button", { name: /^Weg.?geworfen$/ }).click();
  await expect(paprika.getByRole("button", { name: /^Weg.?geworfen$/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByRole("link", { name: "Zurück zu Bald essen" }).click();
  await expect(page).toHaveURL(`/h/${householdId}`);
  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  await expect(page).toHaveURL(`/h/${householdId}/inventory`);
  await expect(page.getByText("Milch", { exact: true })).toBeVisible();
  await expect(page.getByText("Paprika", { exact: true })).toBeHidden();
  await expect(page.getByText(/unsicher sind/)).toBeHidden();
});
