/// <reference lib="esnext.temporal" />
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, type Page, test } from "@playwright/test";
import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";
import type { ShareCard } from "../src/share/cards";
import { day, foodId, fridge, sendCommands, signIn } from "./support";

const wasm = readFileSync(
  createRequire(import.meta.url).resolve("zxing-wasm/reader/zxing_reader.wasm"),
);
prepareZXingModule({ overrides: { wasmBinary: new Uint8Array(wasm).buffer } });

async function qrText(png: Buffer): Promise<string[]> {
  const codes = await readBarcodes(new Uint8Array(png), { formats: ["QRCode"] });
  return codes.map((code) => code.text);
}

/** Width and height from the header every PNG starts with. */
function pngSize(png: Buffer) {
  expect(png.subarray(1, 4).toString("latin1")).toBe("PNG");
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

type Shared = { name: string; type: string; bytes: number[]; text?: string };

/** Gives the page a share sheet that takes files, as a phone has. It keeps what it was handed, or
 * is closed without sending. */
async function phoneShareSheet(page: Page, answer: "sends" | "closes") {
  await page.addInitScript((answer) => {
    const shared: Shared[] = [];
    Object.assign(window, { shared });
    navigator.canShare = () => true;
    navigator.share = async ({ files = [], text } = {}) => {
      if (!navigator.userActivation.isActive) throw new DOMException("", "NotAllowedError");
      for (const file of files) {
        const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
        shared.push({ name: file.name, type: file.type, bytes, text });
      }
      if (answer === "closes") throw new DOMException("", "AbortError");
    };
  }, answer);
}

async function sharedFiles(page: Page): Promise<Shared[]> {
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { shared: unknown[] }).shared.length))
    .toBeGreaterThan(0);
  return page.evaluate(() => (window as unknown as { shared: Shared[] }).shared);
}

/** Opens the household's members and makes an invite. Returns its link. */
async function invite(page: Page, householdId: string): Promise<string> {
  await page.goto(`/h/${householdId}/settings/members`);
  const created = page.waitForResponse(
    (response) => response.url().endsWith("/invites") && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Jemanden einladen" }).click();
  return (await (await created).json()).url;
}

const food = (id: string, icon: "milk" | "carrot" | null, tile: "blue" | "peach" | "cream") => ({
  food: {
    id,
    names: { de: id, en: id },
    short: { de: "Ab", en: "Ab" },
    icon,
    tile,
    homemade: false,
  },
  variant: null,
  units: 3,
});

const CARDS: ShareCard[] = [
  {
    kind: "monthly",
    savedCents: 2340,
    currency: "EUR",
    estimated: true,
    usedPercent: 92,
    rescued: {
      kind: "breakdown",
      range: "month",
      month: "2026-12-01",
      eaten: 7,
      frozen: 2,
      avoided: 1,
      foods: [food("a", "milk", "blue"), food("b", "carrot", "peach"), food("c", null, "cream")],
    },
  },
  { kind: "milestone", milestone: 1000 },
  {
    kind: "invite",
    url: "https://speis.example/invite/4KQ7-M2XD-9HBF-T3WC",
    code: "4KQ7-M2XD-9HBF-T3WC",
    lastDay: "2026-12-26",
  },
];

for (const card of CARDS)
  test(`the ${card.kind} card is a 1080 × 1350 PNG file in German and in English`, async ({
    page,
  }) => {
    await page.goto("/login");
    const draw = (language: "de" | "en") =>
      page.evaluate(
        async ({ card, language }) => {
          const paths = ["/src/share/drawCard.ts", "/src/i18n/index.ts"];
          const [{ drawCard }, { createI18n }] = await Promise.all(paths.map((p) => import(p)));
          const file = await drawCard(card, { t: createI18n(language).t, language });
          const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
          return { isFile: file instanceof File, type: file.type, name: file.name, bytes };
        },
        { card, language },
      );
    const [de, en] = [await draw("de"), await draw("en")];
    for (const file of [de, en]) {
      expect(file).toMatchObject({ isFile: true, type: "image/png" });
      expect(file.name).toMatch(/^speis-.+\.png$/);
      const png = Buffer.from(file.bytes);
      expect(pngSize(png)).toEqual({ width: 1080, height: 1350 });
      expect(await qrText(png)).toEqual(card.kind === "invite" ? [card.url] : []);
    }
    expect(de.bytes).not.toEqual(en.bytes);
  });

test("an invite goes to the share sheet as a card whose code opens the invite", async ({
  page,
}) => {
  await phoneShareSheet(page, "sends");
  const url = await invite(page, await signIn(page));
  await page.getByRole("button", { name: "QR-Code zeigen" }).click();
  const sheet = page.getByRole("dialog", { name: "Einladung als Karte" });
  await expect(sheet.getByRole("img", { name: /^Komm in unseren Haushalt/ })).toBeVisible();
  await sheet.getByRole("button", { name: "Teilen", exact: true }).click();

  const [file] = await sharedFiles(page);
  expect(file).toMatchObject({ name: "speis-qr.png", type: "image/png" });
  expect(await qrText(Buffer.from(file?.bytes ?? []))).toEqual([url]);
  // Nobody can scan the phone in their own hand, so the link goes along as text.
  expect(file?.text).toContain(url);
});

test("closing the share sheet without sending is not an error", async ({ page }) => {
  await phoneShareSheet(page, "closes");
  await invite(page, await signIn(page));
  await page.getByRole("button", { name: "QR-Code zeigen" }).click();
  const sheet = page.getByRole("dialog", { name: "Einladung als Karte" });
  await sheet.getByRole("button", { name: "Teilen", exact: true }).click();
  await sharedFiles(page);
  await expect(sheet.getByRole("button", { name: "Teilen", exact: true })).toBeEnabled();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("without a share sheet the invite card is saved or copied", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const url = await invite(page, await signIn(page));
  await page.getByRole("button", { name: "QR-Code zeigen" }).click();
  const sheet = page.getByRole("dialog", { name: "Einladung als Karte" });
  await expect(sheet.getByRole("img", { name: /^Komm in unseren Haushalt/ })).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Teilen", exact: true })).toBeHidden();

  const download = page.waitForEvent("download");
  await sheet.getByRole("button", { name: "Bild speichern" }).click();
  const saved = await download;
  expect(saved.suggestedFilename()).toBe("speis-qr.png");
  expect(await qrText(readFileSync(await saved.path()))).toEqual([url]);

  await sheet.getByRole("button", { name: "Bild kopieren" }).click();
  await expect(page.getByText("Bild kopiert")).toBeVisible();
  const copied = await page.evaluate(async () => (await navigator.clipboard.read())[0]?.types);
  expect(copied).toEqual(["image/png"]);
});

test("a milestone is shared from its celebration", async ({ page }) => {
  await phoneShareSheet(page, "sends");
  const householdId = await signIn(page);
  const stats = await (await page.request.get(`/api/households/${householdId}/stats`)).json();
  await page.route("**/stats", (route) => route.fulfill({ json: { ...stats, total_added: 104 } }));
  await page.reload();
  const celebration = page.getByRole("dialog", { name: "100 Dinge im Blick!" });
  await celebration.getByRole("button", { name: "Teilen" }).click();
  const sheet = page.getByRole("dialog", { name: "Meilenstein teilen" });
  await expect(celebration).toBeHidden();
  await sheet.getByRole("button", { name: "Teilen", exact: true }).click();
  const [file] = await sharedFiles(page);
  expect(file).toMatchObject({ name: "speis-100.png", type: "image/png" });
  expect(file?.text).toBeUndefined();

  // It has been celebrated: closing the card does not bring the celebration back.
  await sheet.getByRole("button", { name: "Schließen" }).click();
  await expect(sheet).toBeHidden();
  await expect(celebration).toBeHidden();
  const counted = page.waitForResponse("**/stats");
  await page.reload();
  await counted;
  await expect(page.getByRole("link", { name: "Vorrat", exact: true })).toBeVisible();
  await expect(celebration).toBeHidden();
});

/** Eats three things in time and throws one away, so nothing is left to ask about later. */
async function rescueFood(page: Page, householdId: string) {
  const location_id = await fridge(page, householdId);
  const [milk, bread] = [
    await foodId(page, householdId, "Milch"),
    await foodId(page, householdId, "Brot"),
  ];
  const lot = (food_id: string) => ({ food_id, location_id, expires_on: day(1) });
  const add = { type: "add", date_kind: "best_before", unit_price_cents: 189 };
  await sendCommands(page, householdId, [
    { ...add, ...lot(milk), units: 3 },
    { ...add, ...lot(bread), units: 1 },
    { type: "use_up", lot: lot(milk), units: 2 },
    { type: "use_up", lot: lot(bread), units: 1 },
    { type: "discard", lot: lot(milk), units: 1 },
  ]);
}

const MONTH = new Intl.DateTimeFormat("de", { month: "long", year: "numeric" });

test("a month's savings are shared from the balance with the figures it shows", async ({
  page,
}) => {
  await phoneShareSheet(page, "sends");
  const householdId = await signIn(page);
  await rescueFood(page, householdId);
  await page.goto(`/h/${householdId}/waste`);
  const hero = page.locator("section", { hasText: "Eure Ersparnis" });
  await expect(hero).toContainText("5,67 €");
  await expect(page.getByText("75 % gegessen oder eingefroren")).toBeVisible();
  await hero.getByRole("button", { name: "Teilen" }).click();

  const sheet = page.getByRole("dialog", { name: "Ersparnis teilen" });
  await expect(sheet.getByRole("img")).toHaveAccessibleName(
    `${MONTH.format(new Date())}: 5,67 € gespart, 3 Artikel gerettet, 75 % gegessen oder eingefroren`,
  );
  await sheet.getByRole("button", { name: "Teilen", exact: true }).click();
  const [file] = await sharedFiles(page);
  expect(file).toMatchObject({ name: `speis-${day(0).slice(0, 7)}.png`, type: "image/png" });
  expect(file?.text).toBeUndefined();
});

test("the recap at the start of a month shares the month before", async ({ page }) => {
  const householdId = await signIn(page);
  await rescueFood(page, householdId);
  const stats = await (await page.request.get(`/api/households/${householdId}/stats`)).json();
  await page.route("**/stats", (route) =>
    route.fulfill({
      json: { ...stats, rescued_cents_last_month: stats.rescued_cents_this_month },
    }),
  );
  // The browser is in the next month, so the report it asks for is the one of the rescues above.
  const now = Temporal.Now.zonedDateTimeISO();
  await page.clock.setFixedTime(now.with({ day: 1 }).add({ months: 1 }).epochMilliseconds);
  await page.goto(`/h/${householdId}`);
  const recap = page.locator(".surface-report", { hasText: "-Rückblick" });
  await expect(recap).toContainText("5,67 €");
  await recap.getByRole("button", { name: "Teilen" }).click();
  const sheet = page.getByRole("dialog", { name: "Ersparnis teilen" });
  await expect(sheet.getByRole("img")).toHaveAccessibleName(
    `${MONTH.format(now.epochMilliseconds)}: 5,67 € gespart, 3 Artikel gerettet, 75 % gegessen oder eingefroren`,
  );
});
