import { expect, test } from "@playwright/test";
import { centerCard, day, foodId, fridge, sendCommands, signIn, swipeLeft } from "./support";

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
  const box = await centerCard(card);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const sheet = page.getByRole("dialog", { name: "Wohin mit Joghurt?" });
  await page.mouse.down();
  try {
    await expect(sheet).toBeVisible();
  } finally {
    await page.mouse.up();
  }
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
