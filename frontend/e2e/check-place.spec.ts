import { expect, test } from "@playwright/test";
import { day, daysAgo, foodId, fridge, sendCommands, signIn } from "./support";

test("with a place selected, the check on Inventory is a check of that place", async ({ page }) => {
  const householdId = await signIn(page);
  const freezer = await page.evaluate(async (householdId) => {
    const detail = await (await fetch(`/api/households/${householdId}`)).json();
    return detail.locations.find((l: { kind: string }) => l.kind === "freezer").id;
  }, householdId);
  const add = async (name: string, ago: number, location: string) => ({
    type: "add",
    occurred_at: daysAgo(ago),
    food_id: await foodId(page, householdId, name),
    location_id: location,
    expires_on: day(60),
    date_kind: "best_before",
    units: 1,
  });
  await sendCommands(page, householdId, [
    await add("Brot", 20, freezer),
    await add("Toastbrot", 40, freezer),
    await add("Milch", 0, await fridge(page, householdId)),
  ]);
  await page.goto(`/h/${householdId}/inventory`);
  // The usual check never asks about the freezer.
  await expect(page.getByRole("link", { name: "Kühlschrank-Check", exact: true })).toBeVisible();

  await page
    .getByRole("group", { name: "Ort", exact: true })
    .getByRole("button", { name: /^Gefrierfach · 2/ })
    .click();
  await page.getByRole("link", { name: "Gefrierfach prüfen · 2" }).click();

  await expect(page).toHaveURL(`/h/${householdId}/check?location=${freezer}`);
  await expect(page.getByRole("heading", { name: "Gefrierfach prüfen" })).toBeVisible();
  // The longest unseen comes first.
  await expect(page.getByRole("heading", { name: "Toastbrot" })).toBeVisible();
  await page.getByRole("button", { name: "Noch da", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Brot", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Noch da", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Gefrierfach ist aktuell" })).toBeVisible();
  // The whole fridge is not the next step after the freezer.
  await expect(page.getByRole("link", { name: "Alle prüfen" })).toHaveCount(0);

  // Everything there was seen today, so the usual check is back.
  await page.goto(`/h/${householdId}/inventory`);
  await page
    .getByRole("group", { name: "Ort", exact: true })
    .getByRole("button", { name: /^Gefrierfach · 2/ })
    .click();
  await expect(page.getByRole("link", { name: "Kühlschrank-Check", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: /Gefrierfach prüfen/ })).toHaveCount(0);
});
