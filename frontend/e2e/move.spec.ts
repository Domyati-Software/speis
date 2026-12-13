import { expect, test } from "@playwright/test";
import { day, foodId, fridge, sendCommands, signIn, swipeLeft } from "./support";

test("move part of a lot from the fridge to the pantry, then the rest to the freezer", async ({
  page,
}) => {
  const householdId = await signIn(page);
  const [milk, location] = await Promise.all([
    foodId(page, householdId, "Milch"),
    fridge(page, householdId),
  ]);
  await sendCommands(page, householdId, [
    {
      type: "add",
      food_id: milk,
      location_id: location,
      expires_on: day(2),
      date_kind: "best_before",
      units: 3,
    },
  ]);
  await page.reload();

  await swipeLeft(page, "Milch");
  await page.getByRole("button", { name: "Umräumen" }).click();
  const sheet = page.getByRole("dialog", { name: "Wohin mit Milch?" });
  await expect(sheet.getByText("Jetzt: Kühlschrank")).toBeVisible();
  await sheet.getByRole("button", { name: "Weniger umräumen" }).click();
  await sheet.getByRole("button", { name: "Vorratskammer" }).click();
  await expect(page.getByText("Milch ×2: jetzt Vorratskammer")).toBeVisible();

  await page.goto(`/h/${householdId}/food/${milk}`);
  const inFridge = page.getByRole("article").filter({
    has: page.getByRole("button", { name: "Kühlschrank: umräumen" }),
  });
  await expect(page.getByRole("button", { name: /^Vorratskammer: umräumen/ })).toBeVisible();
  await inFridge.getByRole("button", { name: "Umräumen", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Wohin mit Milch?" })
    .getByRole("button", { name: "Gefrierfach" })
    .click();
  await expect(page.getByText("Milch: jetzt Gefrierfach")).toBeVisible();
  await expect(page.getByRole("button", { name: "Gefrierfach: umräumen" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Kühlschrank: umräumen" })).toBeHidden();
});

test("a long press on a card opens the move sheet, and so does a right click", async ({ page }) => {
  const householdId = await signIn(page);
  const [yoghurt, location] = await Promise.all([
    foodId(page, householdId, "Joghurt"),
    fridge(page, householdId),
  ]);
  await sendCommands(page, householdId, [
    {
      type: "add",
      food_id: yoghurt,
      location_id: location,
      expires_on: day(2),
      date_kind: "best_before",
      units: 1,
    },
  ]);
  await page.reload();

  const card = page.getByRole("link", { name: /^Joghurt / });
  const box = await card.boundingBox();
  if (!box) throw new Error("card not visible");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(700);
  await page.mouse.up();
  const sheet = page.getByRole("dialog", { name: "Wohin mit Joghurt?" });
  await expect(sheet).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/h/${householdId}$`));
  await sheet.getByRole("button", { name: "Abbrechen" }).click();

  await card.click();
  await expect(page).toHaveURL(/\/food\//);

  await page.goto(`/h/${householdId}/inventory`);
  await page.getByRole("link", { name: /^Joghurt/ }).click({ button: "right" });
  await page
    .getByRole("dialog", { name: "Wohin mit Joghurt?" })
    .getByRole("button", { name: "Vorratskammer" })
    .click();
  await expect(page.getByText("Joghurt: jetzt Vorratskammer")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Vorratskammer" })).toBeVisible();
});

test("closed cards cover their actions next to a two-line food name", async ({ page }) => {
  await page.setViewportSize({ width: 850, height: 800 });
  const householdId = await signIn(page);
  const location = await fridge(page, householdId);
  const add = async (name: string) => ({
    type: "add",
    food_id: await foodId(page, householdId, name),
    location_id: location,
    expires_on: day(1),
    date_kind: "best_before",
    units: 1,
  });
  await sendCommands(page, householdId, [await add("Milch"), await add("Getrocknete Aprikosen")]);
  await page.reload();
  const cards = page.locator(".food-grid .food-row");
  await expect(cards).toHaveCount(2);
  await page.evaluate(() => document.fonts.ready);
  for (const card of await cards.all()) {
    const covered = await card.evaluate(
      (row) => row.firstElementChild?.clientHeight === row.clientHeight,
    );
    expect(covered).toBe(true);
  }
});

test("keyboard users can reveal stock actions and return to the same item", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const householdId = await signIn(page);
  await sendCommands(page, householdId, [
    {
      type: "add",
      food_id: await foodId(page, householdId, "Milch"),
      location_id: await fridge(page, householdId),
      expires_on: day(1),
      date_kind: "best_before",
      units: 1,
    },
  ]);
  await page.reload();
  const toggle = page.getByRole("button", { name: "Aktionen für Milch" });
  await toggle.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Tab");
  const eaten = page.getByRole("button", { name: "Gegessen" });
  await expect(eaten).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(eaten).toBeHidden();
});
