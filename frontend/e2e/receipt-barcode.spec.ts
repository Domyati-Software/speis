import { expect, test } from "@playwright/test";
import { fakeCamera } from "./camera";
import { receiptPdf, routeOnce, signIn } from "./support";

const CEREAL = "4000521040727";

test.use({ launchOptions: fakeCamera(CEREAL) });

test("a confirmed barcode teaches a receipt line only when added", async ({ page }) => {
  const household = await signIn(page);
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  const upload = () =>
    page.getByLabel("Kassenbon einlesen").setInputFiles({
      name: "ebon.pdf",
      mimeType: "application/pdf",
      buffer: receiptPdf("XQZJ VWKY           1,00 B"),
    });
  await upload();
  const list = page.getByRole("region", { name: "Kassenbon" });
  await list.getByRole("button", { name: /^XQZJ VWKY/ }).click();
  await routeOnce(page, `**/barcodes/${CEREAL}/resolve`, (route) => route.abort());
  await page.getByRole("button", { name: "Barcode der Packung scannen" }).click();
  const dialog = page.getByRole("dialog", { name: "Barcode der Packung scannen" });
  await expect(dialog.getByText("Auf dem Bon: XQZJ VWKY")).toBeVisible();
  await expect(dialog.getByText(/Kein Lebensmittel gefunden/)).toBeVisible({ timeout: 20_000 });
  await expect(dialog.getByRole("button", { name: "Für Bon verwenden" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Noch mal versuchen" }).click();
  await expect(dialog.getByText(/Müsli/)).toBeVisible({ timeout: 20_000 });
  await dialog.getByRole("button", { name: "Für Bon verwenden" }).click();
  const cereal = list.getByRole("checkbox", { name: /^Müsli .*XQZJ VWKY/ });
  await expect(cereal).toBeChecked();
  const codes = () =>
    page.evaluate(async (id) => {
      const links = await (await fetch(`/api/households/${id}/barcodes`)).json();
      return links.map((l: { barcode: string }) => l.barcode);
    }, household);
  expect(await codes()).toEqual([]);
  await list.getByRole("button", { name: "1 hinzufügen" }).click();
  await expect.poll(codes).toEqual([CEREAL]);
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await upload();
  await list.getByRole("button", { name: "Schon hinzugefügt · 1" }).click();
  await expect(cereal).toBeVisible();
  await expect(cereal).not.toBeChecked();
});
