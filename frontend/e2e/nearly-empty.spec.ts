import { expect, test } from "@playwright/test";
import { day, foodId, fridge, sendCommands, signIn } from "./support";

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

test("the last milk going nearly empty puts it on the list, and undo takes it off", async ({
  page,
}) => {
  const householdId = await signIn(page);
  const milk = await foodId(page, householdId, "Milch");
  const lot = { food_id: milk, location_id: await fridge(page, householdId), expires_on: day(20) };
  await sendCommands(page, householdId, [
    { type: "add", ...lot, occurred_at: daysAgo(60), date_kind: "best_before", units: 1 },
    {
      type: "set_level",
      lot: { ...lot, variant: null },
      level: "half",
      occurred_at: daysAgo(59),
    },
  ]);

  await page.getByRole("link", { name: "Vorrat" }).click();
  await page.getByRole("link", { name: /1 Sache, bei der wir unsicher sind/ }).click();
  await expect(page.getByRole("heading", { name: "Milch" })).toBeVisible();
  await page.getByRole("button", { name: "Weniger", exact: true }).click();
  await expect(page.getByText("Milch: jetzt fast leer")).toBeVisible();

  await page.getByRole("link", { name: "Zurück zu Bald essen" }).click();
  await expect(page).toHaveURL(`/h/${householdId}`);
  await page.getByRole("link", { name: "Einkaufen" }).click();
  const listed = page.getByRole("checkbox", { name: "Milch von selbst hinzugefügt", exact: true });
  await expect(listed).toBeVisible();

  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(listed).toBeHidden();
  await expect(page.getByRole("heading", { name: "Deine Liste ist leer" })).toBeVisible();
});
