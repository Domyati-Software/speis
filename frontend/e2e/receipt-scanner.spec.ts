import { expect, test } from "@playwright/test";
import { fakeReceiptCamera } from "./camera";
import { signIn } from "./support";

test.use({ launchOptions: fakeReceiptCamera() });

test("the receipt scanner outlines the receipt, and its corners can be moved before reading", async ({
  page,
}) => {
  await signIn(page);
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await page.getByRole("button", { name: "Bon-Foto" }).click();

  const scanner = page.getByRole("dialog", { name: "Kassenbon fotografieren" });
  await expect(scanner.getByText("Bon erkannt. Foto aufnehmen.")).toBeVisible();
  if (process.env.RECEIPT_SCANNER_LIVE_SCREENSHOT) {
    await page.screenshot({ path: process.env.RECEIPT_SCANNER_LIVE_SCREENSHOT });
  }
  let uploaded = 0;
  await page.route("**/receipts/photo", (route) => {
    uploaded += 1;
    return route.continue();
  });
  await scanner.getByRole("button", { name: "Foto aufnehmen" }).click();

  await expect(scanner.getByRole("heading", { name: "Ecken prüfen" })).toBeVisible();
  await expect(
    scanner.getByRole("button", { name: "Kamera für den Kassenbon schließen" }),
  ).toBeFocused();
  const corner = scanner.getByRole("button", { name: "Ecke oben links" });
  await expect(corner).toBeVisible();
  await corner.focus();
  await page.keyboard.press("ArrowLeft");
  if (process.env.RECEIPT_SCANNER_SCREENSHOT) {
    await page.screenshot({ path: process.env.RECEIPT_SCANNER_SCREENSHOT });
  }
  await scanner.getByRole("button", { name: "Bon lesen" }).click();

  // The drawn receipt is no store's, so the server reads it and says whose it reads.
  await expect(
    page.getByText(
      /Speis findet auf diesem Foto keine Artikel.*Aldi, Lidl, Netto, REWE, Nahkauf, EDEKA, dm, Rossmann, BILLA, SPAR und HOFER/,
    ),
  ).toBeVisible({ timeout: 30_000 });
  expect(uploaded).toBe(1);
  await expect(scanner).toBeHidden();
});

test("closing the receipt scanner returns to the barcode camera", async ({ page }) => {
  await signIn(page);
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await page.getByRole("button", { name: "Barcode", exact: true }).click();
  await page.getByRole("button", { name: "Bon-Foto" }).click();

  const scanner = page.getByRole("dialog", { name: "Kassenbon fotografieren" });
  await scanner.getByRole("button", { name: "Kamera für den Kassenbon schließen" }).click();

  await expect(scanner).toBeHidden();
  await expect(page.getByText("Auf einen Barcode richten. Scannt automatisch.")).toBeVisible();
});
