import { expect, test } from "@playwright/test";
import { fakeCamera, stopBarcodeCamera } from "./camera";
import { finishAndOpenInventory, signIn } from "./support";

const JAR = "4002674044539";

test.use({ launchOptions: fakeCamera(JAR) });

test("a specific spice teaches the barcode and spices filter by category", async ({ page }) => {
  await signIn(page);
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await page.getByRole("button", { name: "Barcode", exact: true }).click();

  const product = page.getByRole("region", { name: "Neues Produkt" });
  await product.getByLabel("Name").fill("Zimt", { timeout: 20_000 });
  await product
    .getByRole("group", { name: "Oder ist es eins davon?" })
    .getByRole("button", { name: "Zimt", exact: true })
    .click();

  const sheet = page.getByRole("region", { name: "Gescannt" });
  await expect(sheet.getByText("Sorte fehlt")).toBeHidden();
  await sheet.getByRole("button", { name: "Hinzufügen & weiter", exact: true }).click();

  const list = page.getByRole("region", { name: "In diesem Einkauf gescannt" });
  await expect(list.getByRole("button", { name: /^Zimt ~ / })).toBeVisible();
  await page.getByRole("button", { name: "Fertig ausgepackt" }).click();

  // The second scan of the jar adds it as Zimt, without a question.
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await page.getByRole("button", { name: "Barcode", exact: true }).click();
  await expect(list.getByRole("button", { name: /^Zimt .*gerade eben/ })).toBeVisible({
    timeout: 20_000,
  });

  await stopBarcodeCamera(page);
  await page.getByRole("searchbox", { name: "Lebensmittel suchen" }).fill("Pfeffer");
  await page
    .getByRole("button", { name: /^Pfeffer/ })
    .first()
    .click();
  await sheet.getByRole("button", { name: "Hinzufügen", exact: true }).click();
  await page.getByRole("searchbox", { name: "Lebensmittel suchen" }).fill("Milch");
  await page
    .getByRole("button", { name: /^Milch/ })
    .first()
    .click();
  await sheet.getByRole("button", { name: "Hinzufügen", exact: true }).click();
  await finishAndOpenInventory(page);
  await expect(page.getByRole("link", { name: /^×2 Zimt/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Pfeffer/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Milch/ })).toBeVisible();

  const search = page.getByRole("searchbox");
  await search.fill("Zimt");
  await expect(page.getByRole("link", { name: /^×2 Zimt/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Pfeffer/ })).toBeHidden();
  await search.clear();

  // The category filter shows only the spices.
  await page.getByRole("button", { name: "Kategorie: Alle Kategorien" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Gewürze 2" }).click();
  await expect(page.getByRole("link", { name: /^Milch/ })).toBeHidden();
  await expect(page.getByRole("link", { name: /^Pfeffer/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Alle · 2" })).toBeVisible();
  if (process.env.SPICE_INVENTORY_SCREENSHOT) {
    await page.screenshot({ path: process.env.SPICE_INVENTORY_SCREENSHOT, animations: "disabled" });
  }
  await page.getByRole("button", { name: /Kühlschrank · 0/ }).click();
  await expect(page.getByRole("link", { name: /^Pfeffer/ })).toBeHidden();
  await page.getByRole("button", { name: "Filter zurücksetzen" }).click();
  await expect(page.getByRole("button", { name: "Kategorie: Alle Kategorien" })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Milch/ })).toBeVisible();

  // "Do I have …?" lists each spice by name under its category.
  await page.getByRole("link", { name: "Hab ich noch …?" }).click();
  await page.getByRole("link", { name: /^Gewürze/ }).click();
  await expect(page.getByText("Zimt", { exact: true })).toBeVisible();
  await expect(page.getByText("Pfeffer", { exact: true })).toBeVisible();
  if (process.env.SPICE_HAVE_SCREENSHOT) {
    await page.screenshot({ path: process.env.SPICE_HAVE_SCREENSHOT });
  }
});
