import { expect, test } from "@playwright/test";
import { day, fridge, sendCommands, signIn } from "./support";

test("opening a custom dairy food gives it a date three days out", async ({ page }) => {
  const householdId = await signIn(page);
  const id = crypto.randomUUID();
  await sendCommands(page, householdId, [
    { type: "create_food", id, name: "Hofmilch", category: "dairy", location_kind: "fridge" },
    {
      type: "add",
      food_id: id,
      location_id: await fridge(page, householdId),
      expires_on: day(12),
      date_kind: "best_before",
      units: 1,
    },
  ]);
  await page.reload();
  await page.getByRole("link", { name: "Vorrat", exact: true }).click();

  await page.getByRole("button", { name: /^Aktionen für Hofmilch/ }).click();
  await page
    .getByRole("dialog", { name: /^Aktionen für Hofmilch/ })
    .getByRole("button", { name: "Als geöffnet markieren" })
    .click();
  await page.getByRole("link", { name: "Zuhause", exact: true }).click();
  await expect(page.getByText(/geöffnet heute/i)).toBeVisible();

  const stock = async () =>
    (await (await page.request.get(`/api/households/${householdId}/stock`)).json()).lots;
  await expect.poll(stock).toMatchObject([{ food_id: id, expires_on: day(3) }]);
});
