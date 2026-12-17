import { expect, test } from "@playwright/test";
import { fakeCamera } from "./camera";
import { finishAndOpenInventory, signIn } from "./support";

const UNKNOWN = "4001234567891";

test.use({ launchOptions: fakeCamera(UNKNOWN) });

test("a package nobody scanned yet asks for the food once, then knows it", async ({ page }) => {
  await signIn(page);
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await page.getByRole("button", { name: "Barcode", exact: true }).click();

  const product = page.getByRole("region", { name: "Neues Produkt" });
  await expect(product.getByText(`Den Barcode ${UNKNOWN} kennen wir noch nicht`)).toBeVisible({
    timeout: 20_000,
  });
  await product.getByLabel("Name").fill("Joghurt");
  await product
    .getByRole("group", { name: "Oder ist es eins davon?" })
    .getByRole("button", { name: "Joghurt", exact: true })
    .click();
  const sheet = page.getByRole("region", { name: "Gescannt" });
  await sheet.getByRole("button", { name: "Hinzufügen & weiter", exact: true }).click();
  await expect(page.getByRole("button", { name: /hinzugefügt$/ })).toBeVisible();

  await finishAndOpenInventory(page);
  await expect(page.getByRole("link", { name: /^Joghurt / })).toBeVisible();

  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await page.getByRole("button", { name: "Barcode", exact: true }).click();
  const list = page.getByRole("region", { name: "In diesem Einkauf gescannt" });
  await expect(list.getByRole("button", { name: /^Joghurt .*gerade eben/ })).toBeVisible({
    timeout: 20_000,
  });
});

test("a new product gets a name and a category, and its estimate comes from the category", async ({
  page,
}) => {
  await signIn(page);
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await page.getByRole("button", { name: "Barcode", exact: true }).click();

  const product = page.getByRole("region", { name: "Neues Produkt" });
  await product.getByLabel("Name").fill("Bio Feldsalat", { timeout: 20_000 });
  await product.getByLabel("Kategorie", { exact: true }).selectOption("vegetables");
  await expect(product.getByText("~ 4 Tage, prüfen")).toBeVisible();
  await product.getByRole("button", { name: "Hinzufügen & weiter", exact: true }).click();

  const list = page.getByRole("region", { name: "In diesem Einkauf gescannt" });
  await expect(
    list.getByRole("button", { name: /^Bio Feldsalat ~ 4 Tage · Kühlschrank/ }),
  ).toBeVisible();
  await finishAndOpenInventory(page);
  await expect(page.getByRole("link", { name: /^Bio Feldsalat / })).toBeVisible();
});
