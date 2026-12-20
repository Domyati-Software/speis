import { expect, type Page, test } from "@playwright/test";
import { day, foodId, fridge, sendCommands, signIn } from "./support";

async function openWithFreshCatalog(page: Page, path: string) {
  await page.goto("about:blank");
  const context = page.context();
  await context.setStorageState({ cookies: await context.cookies(), origins: [] });
  await page.goto(path);
}

async function catalogIds(page: Page, householdId: string) {
  const response = await page.request.get(`/api/households/${householdId}/foods`);
  const { foods } = await response.json();
  return foods.map((food: { id: string }) => food.id);
}

test("deleting an unused custom product requires confirmation", async ({ page }) => {
  const householdId = await signIn(page);
  const id = crypto.randomUUID();
  await sendCommands(page, householdId, [
    { type: "create_food", id, name: "Alpencreme", category: "dairy", location_kind: "fridge" },
  ]);
  await openWithFreshCatalog(page, `/h/${householdId}/inventory/have?q=Alpencreme`);
  const manage = page.getByRole("link", { name: "Alpencreme verwalten" });
  await expect(manage).toBeVisible();
  await manage.click();
  await page.getByRole("button", { name: /^Einstellungen/ }).click();
  const remove = page.getByRole("button", { name: "Eigenes Produkt löschen" });
  await expect(remove).toBeVisible();
  await expect(page.getByRole("button", { name: "Zum Katalogprodukt wechseln" })).toBeHidden();
  await remove.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
  await expect(dialog).toBeHidden();
  expect(await catalogIds(page, householdId)).toContain(id);

  await remove.click();
  await dialog.getByRole("button", { name: "Löschen", exact: true }).click();
  await expect(page).toHaveURL(`/h/${householdId}/inventory`);
  await expect.poll(() => catalogIds(page, householdId)).not.toContain(id);
  await page.goto(`/h/${householdId}/food/${id}`);
  await expect(page.getByText("Dieses Produkt gibt es nicht mehr.")).toBeVisible();
});

test("switching to a catalog product preserves stock during sync and after reload", async ({
  page,
}) => {
  const householdId = await signIn(page);
  const milk = await foodId(page, householdId, "Milch");
  const id = crypto.randomUUID();
  await sendCommands(page, householdId, [
    { type: "create_food", id, name: "Milch", category: "dairy", location_kind: "fridge" },
    {
      type: "add",
      food_id: id,
      location_id: await fridge(page, householdId),
      expires_on: day(2),
      date_kind: "best_before",
      units: 3,
    },
  ]);
  await openWithFreshCatalog(page, `/h/${householdId}/food/${id}`);
  await expect(page.getByRole("banner")).toContainText("3 im Haus");
  const migrate = page.getByRole("button", { name: "Zum Katalogprodukt wechseln" });
  await expect(migrate).toBeVisible();
  await migrate.click();
  const stockRequest = page.waitForRequest("**/stock");
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    "**/stock",
    async (route) => {
      await gate;
      await route.continue();
    },
    { times: 1 },
  );
  const confirm = page.getByRole("dialog").getByRole("button", { name: "Wechseln", exact: true });
  await confirm.click();
  await stockRequest;
  try {
    await expect.poll(() => catalogIds(page, householdId)).not.toContain(id);
    await expect(confirm).toBeDisabled();
    await expect(page.getByRole("banner")).toContainText("3 im Haus");
  } finally {
    release();
  }
  await expect(page).toHaveURL(`/h/${householdId}/food/${milk}`);
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect.poll(() => catalogIds(page, householdId)).not.toContain(id);
  await expect(page.getByRole("banner")).toContainText("3 im Haus");
  await page.reload();
  await expect(page.getByRole("banner")).toContainText("3 im Haus");
  await expect(page.getByRole("button", { name: "Eigenes Produkt löschen" })).toBeHidden();
  await expect(migrate).toBeHidden();
});

test("retrying a failed refresh does not delete twice", async ({ page }) => {
  const householdId = await signIn(page);
  const id = crypto.randomUUID();
  await sendCommands(page, householdId, [
    { type: "create_food", id, name: "Alpencreme", category: "dairy", location_kind: "fridge" },
  ]);
  await openWithFreshCatalog(page, `/h/${householdId}/food/${id}`);
  await page.getByRole("button", { name: /^Einstellungen/ }).click();
  await page.getByRole("button", { name: "Eigenes Produkt löschen" }).click();
  let writes = 0;
  await page.route("**/commands", (route) => {
    writes++;
    return route.continue();
  });
  await page.route("**/stock", (route) => route.abort(), { times: 1 });
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Löschen", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("Gespeichert");
  await dialog.getByRole("button", { name: "Neu laden" }).click();
  await expect(page).toHaveURL(`/h/${householdId}/inventory`);
  expect(writes).toBe(1);
  expect(await catalogIds(page, householdId)).not.toContain(id);
});

test("a renamed product shows its new name after a stale switch attempt", async ({ page }) => {
  const householdId = await signIn(page);
  const id = crypto.randomUUID();
  await sendCommands(page, householdId, [
    { type: "create_food", id, name: "Milch", category: "dairy", location_kind: "fridge" },
  ]);
  await openWithFreshCatalog(page, `/h/${householdId}/food/${id}`);
  const migrate = page.getByRole("button", { name: "Zum Katalogprodukt wechseln" });
  await migrate.click();
  await sendCommands(page, householdId, [{ type: "rename_food", food_id: id, name: "Alpencreme" }]);
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Wechseln", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("Das Produkt hat sich geändert");
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
  await expect(page.getByRole("banner")).toContainText("Alpencreme");
  await expect(migrate).toBeHidden();
});
