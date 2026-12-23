import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { fakeReceiptCamera } from "./camera";
import { openGallery, signIn } from "./support";

const ALDI_PHOTO = readFileSync(
  new URL("../../backend/tests/receipts/corpus/aldi-sued/1.jpg", import.meta.url),
);

test.use({ launchOptions: fakeReceiptCamera() });

test("the receipt scanner outlines the receipt, and its corners can be moved before reading", async ({
  page,
}) => {
  await signIn(page);
  await page.getByRole("link", { name: /^Bon fotografieren/ }).click();

  const scanner = page.getByRole("dialog", { name: "Kassenbon fotografieren" });
  await expect(scanner.getByText("Bon erkannt. Foto aufnehmen.")).toBeVisible();
  if (process.env.RECEIPT_SCANNER_LIVE_SCREENSHOT) {
    await page.screenshot({ path: process.env.RECEIPT_SCANNER_LIVE_SCREENSHOT });
  }
  let uploaded = 0;
  await page.route("**/receipts/photo?*", (route) => {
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
  // A failure is an alert, red with a warning sign, never the green check of a success.
  await expect(
    page
      .getByRole("alert")
      .getByText(
        "Speis findet auf diesem Foto keine Artikel, die die Summe ergeben. Es liest Fotos und Screenshots von Kassenbons von Aldi, Lidl, Netto, REWE, Nahkauf, EDEKA, dm, Rossmann, BILLA, SPAR und HOFER, von anderen Läden, wenn jeder Preis scharf ist.",
      ),
  ).toBeVisible({ timeout: 30_000 });
  expect(uploaded).toBe(1);
  await expect(scanner).toBeHidden();
});

test("closing the receipt scanner returns to the barcode camera", async ({ page }) => {
  await signIn(page);
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await page.getByRole("button", { name: "Barcode", exact: true }).click();
  await openGallery(page, ALDI_PHOTO);

  const scanner = page.getByRole("dialog", { name: "Kassenbon fotografieren" });
  await expect(scanner.getByRole("heading", { name: "Ecken prüfen" })).toBeVisible();
  await scanner.getByRole("button", { name: "Kamera für den Kassenbon schließen" }).click();

  await expect(scanner).toBeHidden();
  await expect(page.getByText("Auf einen Barcode richten. Scannt automatisch.")).toBeVisible();
});
