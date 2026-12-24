import { expect, test } from "@playwright/test";
import { day, foodId, fridge, sendCommands, signIn } from "./support";

test("opening a stock-0 food from inventory (0 total stock and with other items in stock)", async ({
  page,
}) => {
  const householdId = await signIn(page);
  const location_id = await fridge(page, householdId);
  const yogurt = await foodId(page, householdId, "Joghurt");
  const expires_on = day(3);

  await sendCommands(page, householdId, [
    {
      type: "add",
      food_id: yogurt,
      location_id,
      expires_on,
      date_kind: "best_before",
      units: 1,
    },
    {
      type: "use_up",
      lot: { food_id: yogurt, expires_on, location_id, variant: null },
      units: 1,
    },
  ]);

  // 0 total stock: Inventory shows FirstRun + Out of stock section
  await page.goto(`/h/${householdId}/inventory`);
  await expect(page.getByText("Nicht mehr da")).toBeVisible();
  const emptyCard = page.getByRole("link", { name: /Joghurt/ });
  await expect(emptyCard).toBeVisible();
  await emptyCard.click();

  await expect(page).toHaveURL(`/h/${householdId}/food/${yogurt}`);
  await expect(page.getByRole("main").locator("header")).toContainText("nichts mehr da");
  await page.getByText("Verlauf").click();
  await expect(page.getByText("Gegessen")).toBeVisible();

  // Add another food so total stock > 0: Inventory shows "Nicht mehr da" filter chip
  const bread = await foodId(page, householdId, "Brot");
  await sendCommands(page, householdId, [
    {
      type: "add",
      food_id: bread,
      location_id,
      expires_on: day(4),
      date_kind: "best_before",
      units: 1,
    },
  ]);

  await page.goto(`/h/${householdId}/inventory`);
  const chip = page.getByRole("button", { name: /Nicht mehr da · 1/ });
  await expect(chip).toBeVisible();
  await chip.click();
  await page.getByRole("link", { name: /Joghurt/ }).click();

  await expect(page).toHaveURL(`/h/${householdId}/food/${yogurt}`);
  await expect(page.getByRole("main").locator("header")).toContainText("nichts mehr da");
  await expect(page.getByText("Verlauf")).toBeVisible();
});

test("searching for a stock-0 food in Do I have opens its detail page and history", async ({
  page,
}) => {
  const householdId = await signIn(page);
  const location_id = await fridge(page, householdId);
  const yogurt = await foodId(page, householdId, "Joghurt");
  const expires_on = day(3);

  await sendCommands(page, householdId, [
    {
      type: "add",
      food_id: yogurt,
      location_id,
      expires_on,
      date_kind: "best_before",
      units: 1,
    },
    {
      type: "use_up",
      lot: { food_id: yogurt, expires_on, location_id, variant: null },
      units: 1,
    },
  ]);

  await page.goto(`/h/${householdId}/inventory/have?q=Joghurt`);
  await expect(page.getByRole("link", { name: "Details & Verlauf" })).toBeVisible();
  const headingLink = page.getByRole("link", { name: /Nichts mehr da: Joghurt/ });
  await expect(headingLink).toBeVisible();
  await headingLink.click();

  await expect(page).toHaveURL(`/h/${householdId}/food/${yogurt}`);
  await expect(page.getByRole("main").locator("header")).toContainText("nichts mehr da");
  await page.getByText("Verlauf").click();
  await expect(page.getByText("Gegessen")).toBeVisible();
});

test("partial search lists a stock-0 match under Passt auch and links to its page", async ({
  page,
}) => {
  const householdId = await signIn(page);
  const location_id = await fridge(page, householdId);
  const milk = await foodId(page, householdId, "Milch");
  const uhtMilk = await foodId(page, householdId, "H-Milch");
  const expires_on = day(5);

  await sendCommands(page, householdId, [
    {
      type: "add",
      food_id: milk,
      location_id,
      expires_on,
      date_kind: "best_before",
      units: 1,
    },
    {
      type: "add",
      food_id: uhtMilk,
      location_id,
      expires_on,
      date_kind: "best_before",
      units: 1,
    },
    {
      type: "use_up",
      lot: { food_id: uhtMilk, expires_on, location_id, variant: null },
      units: 1,
    },
  ]);

  await page.goto(`/h/${householdId}/inventory/have?q=Milch`);
  await expect(page.getByText("Passt auch")).toBeVisible();
  const alsoLink = page.getByRole("link", { name: /H-Milch/ });
  await expect(alsoLink).toBeVisible();
  await expect(alsoLink).toContainText("nichts mehr da");
  await alsoLink.click();

  await expect(page).toHaveURL(`/h/${householdId}/food/${uhtMilk}`);
  await expect(page.getByRole("main").locator("header")).toContainText("nichts mehr da");
  await expect(page.getByText("Verlauf")).toBeVisible();
});

test("opening a shopping list food sheet links to its detail page", async ({ page }) => {
  const householdId = await signIn(page);
  const yogurt = await foodId(page, householdId, "Joghurt");

  await sendCommands(page, householdId, [{ type: "shopping_add", food_id: yogurt }]);

  await page.goto(`/h/${householdId}/shopping`);
  await page.getByRole("button", { name: /Joghurt/ }).click();
  const dialog = page.getByRole("dialog", { name: "Joghurt" });
  const openLink = dialog.getByRole("link", { name: "Details & Verlauf" });
  await expect(openLink).toBeVisible();
  await openLink.click();

  await expect(page).toHaveURL(`/h/${householdId}/food/${yogurt}`);
  await expect(page.getByRole("main").locator("header")).toContainText("nichts mehr da");
});
