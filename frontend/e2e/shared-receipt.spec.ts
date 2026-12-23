import { expect, type Page, test } from "@playwright/test";
import { receiptPdf, signIn, toHousehold } from "./support";

async function savePdf(page: Page): Promise<string> {
  // Vite has no installed share target. Start at its IndexedDB handoff.
  return page.evaluate(
    async (bytes) => {
      const modulePath = "/src/pwa/sharedReceipt.ts";
      const { saveShare } = await import(modulePath);
      return saveShare([
        new File([new Uint8Array(bytes)], "receipt.pdf", { type: "application/pdf" }),
      ]);
    },
    Array.from(receiptPdf("H-MILCH MINUS L     1,89 B", "SCHLAGSAHNE         0,99 B")),
  );
}

test("a shared PDF survives login and setup and can be parked while reading", async ({ page }) => {
  await page.goto("/login");
  const shareId = await savePdf(page);
  let release!: () => void;
  const reading = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    (url) => url.pathname.endsWith("/receipts"),
    async (route) => {
      await reading;
      await route.continue();
    },
  );
  await page.goto(`/open/add?shared=1&shareId=${shareId}`);
  await page.getByLabel("Dein Name").fill(`Share ${crypto.randomUUID().slice(0, 8)}`);
  await page.getByRole("button", { name: "Dev-Anmeldung" }).click();
  await toHousehold(page);
  await page.getByRole("button", { name: "Haushalt erstellen" }).click();
  await page.getByRole("button", { name: "Überspringen" }).click();
  await expect(page.getByRole("heading", { name: "Geteilter Bon" })).toBeFocused();
  await expect(page.getByText("receipt.pdf")).toBeVisible();
  await page.getByRole("button", { name: "Später prüfen" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Wird gespeichert …" })).toBeVisible();
  await expect(page.getByText("Kassenbon für später gespeichert")).toHaveCount(0);
  release();
  await expect(page.getByText("Kassenbon für später gespeichert")).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Kassenbons zum Ansehen" }).getByText("REWE-Kassenbon"),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/add$/);
  await page.goto(`/open/add?shared=1&shareId=${shareId}`);
  await expect(page.getByText("Bon nicht verfügbar")).toBeVisible();
});

test("upload waits for household selection and retries the same PDF after a network error", async ({
  page,
}) => {
  await signIn(page);
  const id = await page.evaluate(async () => {
    const response = await fetch("/api/households", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Ferienhaus" }),
    });
    return (await response.json()).id;
  });
  const shareId = await savePdf(page);
  const uploads: string[] = [];
  await page.route(
    (url) => url.pathname.endsWith("/receipts"),
    async (route) => {
      uploads.push(new URL(route.request().url()).pathname);
      if (uploads.length === 1) await route.abort();
      else await route.continue();
    },
  );
  await page.goto(`/open/add?shared=1&shareId=${shareId}`);
  await expect(page.getByText("Für welchen Haushalt?")).toBeVisible();
  expect(uploads).toEqual([]);
  await page.getByRole("button", { name: "Ferienhaus" }).click();
  await expect(page.getByRole("alert")).toHaveText("Offline");
  await page.getByRole("button", { name: "Erneut versuchen" }).click();
  const list = page.getByRole("region", { name: "Kassenbon", exact: true });
  await expect(list.getByText("2 Zeilen")).toBeVisible();
  expect(uploads).toEqual(Array(2).fill(`/api/households/${id}/receipts`));
  await list.getByRole("button", { name: "Später prüfen" }).click();
  await expect(page.getByText("REWE-Kassenbon")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/h/${id}/add$`));
});
