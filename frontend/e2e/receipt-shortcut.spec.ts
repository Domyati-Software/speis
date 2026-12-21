import { expect, test } from "@playwright/test";
import { signIn } from "./support";

const SAMPLE_SHORTCUT_RECEIPT = {
  is_receipt: true,
  store: "REWE",
  lines: [
    { text: "H-MILCH MINUS L", units: 1, amount: 1.89 },
    { text: "SCHLAGSAHNE", units: 1, amount: 0.99 },
  ],
};

test("the iPhone shortcut page shows the link and a posted receipt waits for review", async ({
  page,
}) => {
  const householdId = await signIn(page);

  await page.goto(`/h/${householdId}/settings`);
  await page.getByRole("link", { name: /^iPhone-Kurzbefehl/ }).click();
  await expect(page).toHaveURL(`/h/${householdId}/settings/receipt-shortcut`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("iPhone-Kurzbefehl");

  const info = await (
    await page.request.get(`/api/households/${householdId}/receipt-address`)
  ).json();
  const shortcutUrl = info.shortcut_url as string;
  const shortcutPath = new URL(shortcutUrl).pathname;

  await expect(page.getByText(shortcutUrl, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Link kopieren" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Neuer Link" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Prompt kopieren" })).toBeVisible();

  const steps = page.getByRole("list", { name: "iPhone-Kurzbefehl einrichten" });
  await expect(steps.getByRole("listitem")).toHaveCount(4);

  const posted = await page.request.post(shortcutPath, {
    headers: { "accept-language": "de-DE" },
    data: SAMPLE_SHORTCUT_RECEIPT,
  });
  expect(posted.status()).toBe(201);
  await expect(posted.json()).resolves.toMatchObject({
    store: "rewe",
    lines: 2,
    message: "2 Zeilen warten in Speis zur Prüfung.",
  });

  await page.goto(`/h/${householdId}`);
  const card = page.getByRole("article", { name: "REWE-Kassenbon" });
  await expect(card.getByText("heute angekommen · 2 Artikel")).toBeVisible();

  await card.getByRole("button", { name: "Ansehen" }).click();
  const list = page.getByRole("region", { name: "Kassenbon" });
  await expect(list.getByText("2 Zeilen")).toBeVisible();
  await list.getByRole("button", { name: "2 hinzufügen" }).click();

  await expect(page).toHaveURL(`/h/${householdId}`);
  await expect(page.getByText("2 Teile dazu")).toBeVisible();
  await expect(card).toHaveCount(0);

  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  await expect(page.getByRole("link", { name: /^H-Milch · MINUS L/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Sahne · SCHLAGSAHNE/ })).toBeVisible();
});

test("rotating the shortcut link replaces it and rejects the old link", async ({ page }) => {
  const householdId = await signIn(page);
  await page.goto(`/h/${householdId}/settings/receipt-shortcut`);

  const before = await (
    await page.request.get(`/api/households/${householdId}/receipt-address`)
  ).json();
  const oldUrl = before.shortcut_url as string;
  const oldPath = new URL(oldUrl).pathname;
  await expect(page.getByText(oldUrl, { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Neuer Link" }).click();
  await expect(page.getByText(/^Neuer Link\./)).toBeVisible();

  let newUrl = oldUrl;
  await expect
    .poll(
      async () => {
        const current = await (
          await page.request.get(`/api/households/${householdId}/receipt-address`)
        ).json();
        newUrl = current.shortcut_url as string;
        return newUrl !== oldUrl;
      },
      { timeout: 10_000 },
    )
    .toBe(true);

  await expect(page.getByText(newUrl, { exact: true })).toBeVisible();

  const oldResponse = await page.request.post(oldPath, { data: SAMPLE_SHORTCUT_RECEIPT });
  expect(oldResponse.status()).toBe(404);

  const newResponse = await page.request.post(new URL(newUrl).pathname, {
    data: SAMPLE_SHORTCUT_RECEIPT,
  });
  expect(newResponse.status()).toBe(201);
});
