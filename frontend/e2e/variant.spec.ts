import { expect, type Page, test } from "@playwright/test";
import { fakeCamera, stopBarcodeCamera } from "./camera";
import { finishAndOpenInventory, foodId, sendCommands, signIn } from "./support";

const LINKED = "4006381333931";

test.use({ launchOptions: fakeCamera(LINKED) });

/** Types a food into the add screen's search and opens its sheet. */
async function pick(page: Page, food: string) {
  await page.getByRole("searchbox", { name: "Lebensmittel suchen" }).fill(food);
  await page
    .getByRole("button", { name: new RegExp(`^${food}`) })
    .first()
    .click();
  return page.getByRole("region", { name: "Gescannt" });
}

test("each variety is its own row, and a linked barcode adds its variety", async ({ page }) => {
  const householdId = await signIn(page);
  const pudding = await foodId(page, householdId, "Proteinpudding");
  await sendCommands(page, householdId, [
    { type: "link_barcode", barcode: LINKED, food_id: pudding, variant: "Schoko" },
  ]);

  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await page.getByRole("button", { name: "Barcode", exact: true }).click();
  const list = page.getByRole("region", { name: "In diesem Einkauf gescannt" });
  await expect(
    list.getByRole("button", { name: /^Proteinpudding · Schoko .*gerade eben/ }),
  ).toBeVisible({ timeout: 20_000 });

  await stopBarcodeCamera(page);
  let sheet = await pick(page, "Proteinpudding");
  await sheet
    .getByRole("group", { name: "Sorten" })
    .getByRole("button", { name: "Schoko" })
    .click();
  await sheet.getByRole("button", { name: "Hinzufügen", exact: true }).click();

  sheet = await pick(page, "Proteinpudding");
  await sheet.getByLabel("Sorte", { exact: true }).fill("  Vanille ");
  await expect(sheet.locator('[data-tile] svg [fill="#ffd264"]').first()).toBeVisible();
  await sheet.getByRole("button", { name: "Hinzufügen", exact: true }).click();

  sheet = await pick(page, "Milch");
  await sheet.getByRole("group", { name: "Sorten" }).getByRole("button", { name: "3,5 %" }).click();
  await expect(sheet.locator("[data-tile] svg text")).toHaveText("3,5%");
  await sheet.getByRole("button", { name: "Hinzufügen", exact: true }).click();

  sheet = await pick(page, "Mehl");
  await sheet.getByRole("group", { name: "Sorten" }).getByRole("button", { name: "405" }).click();
  await expect(sheet.locator("[data-tile] svg text")).toHaveText("405");
  await sheet.getByRole("button", { name: "Hinzufügen", exact: true }).click();

  sheet = await pick(page, "Weintrauben");
  const colors = sheet.getByRole("group", { name: "Sorten" });
  await colors.getByRole("button", { name: "Grün" }).click();
  const berry = sheet.locator('[data-part="berry"]').first();
  await expect(berry).toHaveAttribute("fill", "#bcdb68");
  await colors.getByRole("button", { name: "Rot" }).click();
  await expect(berry).toHaveAttribute("fill", "#e56b79");
  await sheet.getByRole("button", { name: "Hinzufügen", exact: true }).click();

  await expect(list.getByRole("button", { name: /^Proteinpudding · Vanille ~ / })).toBeVisible();
  await expect(list.getByRole("button", { name: /^Mehl · 405 ~ / })).toBeVisible();
  await finishAndOpenInventory(page);
  await expect(page.getByRole("link", { name: /^×2 Proteinpudding · Schoko/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Proteinpudding · Vanille/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Mehl · 405/ })).toBeVisible();
  const grapes = page.getByRole("link", { name: /^Weintrauben · Rot/ });
  await expect(grapes.locator('[data-part="berry"]').first()).toHaveAttribute("fill", "#e56b79");
  await page.screenshot({ path: process.env.VARIANT_SCREENSHOT ?? "test-results/variants.png" });
});

test("the English grape chip adds to the German lot", async ({ page }) => {
  const id = await signIn(page);
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  const german = await pick(page, "Weintrauben");
  await german.getByRole("button", { name: "Rot", exact: true }).click();
  await german.getByRole("button", { name: "Hinzufügen", exact: true }).click();
  await finishAndOpenInventory(page);
  await expect(page.getByRole("link", { name: /^Weintrauben · Rot/ })).toBeVisible();

  await page.goto(`/h/${id}/settings`);
  await page.getByRole("button", { name: "English", exact: true }).click();
  await page.getByRole("link", { name: "Add or scan" }).click();
  await page.getByRole("searchbox", { name: "Search foods" }).fill("Grapes");
  await page
    .getByRole("button", { name: /^Grapes/ })
    .first()
    .click();
  const english = page.getByRole("region", { name: "Just scanned" });
  const colors = english.getByRole("group", { name: "Varieties" });
  await expect(colors.getByRole("button")).toHaveCount(2);
  const field = english.getByLabel("Variety", { exact: true });
  await field.pressSequentially("Rotisserie");
  await expect(field).toHaveValue("Rotisserie");
  await colors.getByRole("button", { name: "Red", exact: true }).click();
  await expect(field).toHaveValue("Red");
  await expect(english.locator('[data-part="berry"]').first()).toHaveAttribute("fill", "#e56b79");
  await english.getByRole("button", { name: "Add", exact: true }).click();
  await page.getByRole("button", { name: "Done unpacking" }).click();
  await page.getByRole("link", { name: "Inventory", exact: true }).click();
  await expect(page.getByRole("link", { name: /^×2 Grapes · Red/ })).toBeVisible();
  await expect
    .poll(async () => (await (await page.request.get(`/api/households/${id}/stock`)).json()).lots)
    .toEqual([expect.objectContaining({ variant: "Rot", units: 2 })]);
});
