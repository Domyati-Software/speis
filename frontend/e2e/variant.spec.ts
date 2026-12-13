import { expect, type Page, test } from "@playwright/test";
import { fakeCamera } from "./camera";
import { foodId, sendCommands, signIn } from "./support";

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

  let sheet = await pick(page, "Proteinpudding");
  await sheet
    .getByRole("group", { name: "Sorten" })
    .getByRole("button", { name: "Schoko" })
    .click();
  await sheet.getByRole("button", { name: "Hinzufügen & weiter" }).click();

  sheet = await pick(page, "Proteinpudding");
  await sheet.getByLabel("Sorte", { exact: true }).fill("  Vanille ");
  await sheet.getByRole("button", { name: "Hinzufügen & weiter" }).click();

  sheet = await pick(page, "Mehl");
  await sheet.getByRole("group", { name: "Sorten" }).getByRole("button", { name: "405" }).click();
  await sheet.getByRole("button", { name: "Hinzufügen & weiter" }).click();

  await expect(list.getByRole("button", { name: /^Proteinpudding · Vanille ~ / })).toBeVisible();
  await expect(list.getByRole("button", { name: /^Mehl · 405 ~ / })).toBeVisible();
  await page.getByRole("button", { name: "Fertig ausgepackt" }).click();

  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  await expect(page.getByRole("link", { name: /^×2 Proteinpudding · Schoko/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Proteinpudding · Vanille/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Mehl · 405/ })).toBeVisible();
  await page.screenshot({ path: process.env.VARIANT_SCREENSHOT ?? "test-results/variants.png" });
});
