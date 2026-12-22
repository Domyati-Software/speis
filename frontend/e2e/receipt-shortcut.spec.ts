import { expect, test } from "@playwright/test";
import type { ApiReceiptShortcutLink } from "../src/data/speis";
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

  const { url: shortcutUrl }: ApiReceiptShortcutLink = await (
    await page.request.get(`/api/households/${householdId}/receipt-shortcut`)
  ).json();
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

  const endpoint = `/api/households/${householdId}/receipt-shortcut`;
  const { url: oldUrl }: ApiReceiptShortcutLink = await (await page.request.get(endpoint)).json();
  const oldPath = new URL(oldUrl).pathname;
  await expect(page.getByText(oldUrl, { exact: true })).toBeVisible();

  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const rotation = page.waitForResponse(
    (response) => response.url().endsWith(endpoint) && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Neuer Link" }).click();
  await expect(page.getByText(/^Neuer Link\./)).toBeVisible();

  await page.getByRole("button", { name: "Zurück zum Haushalt" }).click();
  await page.getByRole("link", { name: /^iPhone-Kurzbefehl/ }).click();
  const copy = page.getByRole("button", { name: "Link kopieren" });
  await expect(copy).toBeDisabled();

  const response = await rotation;
  expect(response.status()).toBe(200);
  const { url: newUrl }: ApiReceiptShortcutLink = await response.json();
  expect(newUrl).not.toBe(oldUrl);
  await expect(page.getByText(newUrl, { exact: true })).toBeVisible();

  await copy.click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(newUrl);

  const oldResponse = await page.request.post(oldPath, { data: SAMPLE_SHORTCUT_RECEIPT });
  expect(oldResponse.status()).toBe(404);

  const newResponse = await page.request.post(new URL(newUrl).pathname, {
    data: SAMPLE_SHORTCUT_RECEIPT,
  });
  expect(newResponse.status()).toBe(201);
});

const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

test("the Apple Intelligence shortcut card appears on Speis Intelligence only on Apple devices", async ({
  page,
  browser,
}) => {
  const householdId = await signIn(page);

  await page.goto(`/h/${householdId}/intelligence`);
  await expect(
    page.getByRole("heading", { name: "Kassenbons direkt aus Fotos scannen" }),
  ).toHaveCount(0);
  await expect(page.getByRole("link", { name: "iPhone-Kurzbefehl einrichten" })).toHaveCount(0);

  const storageState = await page.context().storageState();
  const iphoneContext = await browser.newContext({
    userAgent: IPHONE_UA,
    storageState,
  });
  try {
    const iphonePage = await iphoneContext.newPage();
    // An iPhone's first visit explains the Home Screen before anything else.
    await iphonePage.goto(`/h/${householdId}`);
    await iphonePage.getByRole("button", { name: "Später, im Browser weiter" }).click();
    await expect(iphonePage).toHaveURL(`/h/${householdId}`);
    await iphonePage.goto(`/h/${householdId}/intelligence`);
    await expect(
      iphonePage.getByRole("heading", { name: "Kassenbons direkt aus Fotos scannen" }),
    ).toBeVisible();
    await iphonePage.getByRole("link", { name: "iPhone-Kurzbefehl einrichten" }).click();
    await expect(iphonePage).toHaveURL(`/h/${householdId}/settings/receipt-shortcut`);
    await expect(iphonePage.getByRole("heading", { level: 1 })).toHaveText("iPhone-Kurzbefehl");
  } finally {
    await iphoneContext.close();
  }
});

test("the narrow setup guide copies the prompt and personal link and offers both tips", async ({
  page,
  context,
}) => {
  const householdId = await signIn(page);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  const iCloudUrl = "https://www.icloud.com/shortcuts/abcd";
  const shortcutUrl =
    "https://kueche.familienhaushalt.example.com/api/inbound/sh-0123456789abcdefghjkmnpqrs/receipt";
  const link: ApiReceiptShortcutLink = { url: shortcutUrl, icloud_url: iCloudUrl };
  await page.route(`**/api/households/${householdId}/receipt-shortcut`, (route) =>
    route.fulfill({ json: link }),
  );
  await page.goto(`/h/${householdId}/settings/receipt-shortcut`);
  const add = page.getByRole("link", { name: "Zu Kurzbefehlen hinzufügen" });
  await expect(add).toHaveAttribute("href", iCloudUrl);
  await expect(add).toHaveAttribute("target", "_blank");
  await expect(add).toHaveAttribute("rel", "noreferrer");
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  await page.getByRole("button", { name: "Link kopieren" }).click();
  await expect.poll(clipboard).toBe(shortcutUrl);
  await expect(page.getByText("Link kopiert", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Neuer Link" }).click();
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(page.getByRole("button", { name: "Link kopieren" })).toBeEnabled();

  const share = page.getByText(/„Im Share-Sheet anzeigen“/);
  await expect(share).toBeHidden();
  await page.getByText("Direkt aus Fotos teilen").click();
  await expect(share).toBeVisible();
  const prompt = page.getByRole("region", { name: "Prompt" });
  expect(await prompt.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await page.getByRole("button", { name: "Prompt kopieren" }).click();
  await expect.poll(clipboard).toBe(await prompt.textContent());
  await expect(page.getByText("Prompt kopiert", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "URL kopieren" }).click();
  await expect.poll(clipboard).toBe(shortcutUrl);
  await page.getByText("Bestätigung erhalten").click();
  await expect(page.getByText(/„Wörterbuchwert abrufen“.*„message“/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});
