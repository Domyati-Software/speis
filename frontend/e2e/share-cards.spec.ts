/// <reference lib="esnext.temporal" />
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, type Page, test } from "@playwright/test";
import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";
import type { ShareCard } from "../src/share/cards";
import { foodId, fridge, keepMonth, sendCommands, signIn, signUp, toHousehold } from "./support";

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

/** Opens the household's members and makes an invite. */
async function invite(
  page: Page,
  householdId: string,
): Promise<{ url: string; expires_at: string }> {
  await page.goto(`/h/${householdId}/settings/members`);
  const created = page.waitForResponse(
    (response) => response.url().endsWith("/invites") && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Jemanden einladen" }).click();
  return (await created).json();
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
  const { url } = await invite(page, await signIn(page));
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

test("the keyboard stays in the sheet while the card is drawn", async ({ page }) => {
  let draw = () => {};
  const waiting = new Promise<void>((resolve) => {
    draw = resolve;
  });
  await page.route("**/share/drawCard.ts*", async (route) => {
    await waiting;
    await route.continue();
  });
  await phoneShareSheet(page, "sends");
  await invite(page, await signIn(page));
  const opener = page.getByRole("button", { name: "QR-Code zeigen" });
  await opener.click();
  const sheet = page.getByRole("dialog", { name: "Einladung als Karte" });
  const close = sheet.getByRole("button", { name: "Schließen" });
  await expect(sheet.getByRole("button", { name: "Teilen", exact: true })).toBeDisabled();
  await expect(close).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(close).toBeFocused();

  draw();
  await expect(sheet.getByRole("img")).toBeVisible();
  await expect(close).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(sheet.getByRole("button", { name: "Teilen", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
});

/** Moves the phone's installed clock on to `time`. */
const phoneAt = async (page: Page, time: number) =>
  page.clock.fastForward(time - (await page.evaluate(() => Date.now())));

test("an invite that expires while its card is open is replaced, not sent", async ({ page }) => {
  await phoneShareSheet(page, "sends");
  const householdId = await signIn(page);
  await page.clock.install();
  const first = await invite(page, householdId);
  await page.getByRole("button", { name: "QR-Code zeigen" }).click();
  const sheet = page.getByRole("dialog", { name: "Einladung als Karte" });
  await expect(sheet.getByRole("img")).toBeVisible();

  const end = Date.parse(first.expires_at);
  await phoneAt(page, end - 60_000);
  await expect(sheet.getByRole("button", { name: "Teilen", exact: true })).toBeEnabled();
  await phoneAt(page, end + 1000);
  await expect(sheet.getByText("Diese Einladung ist abgelaufen.")).toBeVisible();
  await expect(sheet.getByRole("img")).toBeHidden();
  await expect(page.getByRole("button", { name: /Teilen|teilen|kopieren|speichern/ })).toHaveCount(
    0,
  );

  await page.route("**/invites", async (route) => {
    const response = await route.fetch();
    // The server is still in the day of the first invite, the phone is past its end.
    const expires_at = new Date(end + 86_400_000).toISOString();
    await route.fulfill({ response, json: { ...(await response.json()), expires_at } });
  });
  await sheet.getByRole("button", { name: "Neue Einladung erstellen" }).click();
  await sheet.getByRole("button", { name: "Teilen", exact: true }).click();
  const [file] = await sharedFiles(page);
  const [sent] = await qrText(Buffer.from(file?.bytes ?? []));
  expect(sent).toContain("/invite/");
  expect(sent).not.toBe(first.url);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(page.getByRole("button", { name: "QR-Code zeigen" })).toBeFocused();
});

for (const [place, makeInvite] of [
  ["settings", async (page: Page) => void (await invite(page, await signIn(page)))],
  [
    "the welcome",
    async (page: Page) => {
      await signUp(page);
      await toHousehold(page);
      await page.getByRole("button", { name: "Haushalt erstellen" }).click();
      await page.getByRole("button", { name: "Jemanden einladen" }).click();
    },
  ],
] as const) {
  test(`in ${place}, closing the card of an expired or renewed invite puts focus on its button`, async ({
    page,
  }) => {
    await page.clock.install();
    let end = Date.now();
    await page.route("**/invites", async (route) => {
      const response = await route.fetch();
      end += 86_400_000;
      const expires_at = new Date(end).toISOString();
      await route.fulfill({ response, json: { ...(await response.json()), expires_at } });
    });
    await makeInvite(page);
    const show = page.getByRole("button", { name: "QR-Code zeigen" });
    const renew = page.getByRole("button", { name: "Neue Einladung erstellen" });
    const sheet = page.getByRole("dialog", { name: "Einladung als Karte" });
    const expireWithCardOpen = async () => {
      await show.click();
      await expect(sheet.getByRole("img")).toBeVisible();
      await phoneAt(page, end + 1000);
      await expect(sheet.getByText("Diese Einladung ist abgelaufen.")).toBeVisible();
    };

    await expireWithCardOpen();
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(renew).toBeFocused();

    await page.keyboard.press("Enter");
    await expireWithCardOpen();
    await sheet.getByRole("button", { name: "Neue Einladung erstellen" }).click();
    await expect(sheet.getByRole("img")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(show).toBeFocused();
  });
}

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
  const { url } = await invite(page, await signIn(page));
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

test("closing a milestone card gives the keyboard its place on the page back", async ({ page }) => {
  await phoneShareSheet(page, "sends");
  const householdId = await signIn(page);
  await expect(page.getByRole("link", { name: "Vorrat", exact: true })).toBeVisible();
  const stats = await (await page.request.get(`/api/households/${householdId}/stats`)).json();
  let count = () => {};
  const counted = new Promise<void>((resolve) => {
    count = resolve;
  });
  await page.route("**/stats", async (route) => {
    await counted;
    await route.fulfill({ json: { ...stats, total_added: 104 } });
  });
  await page.reload();
  const place = page.getByRole("link", { name: "Vorrat", exact: true });
  await place.focus();
  count();
  await page
    .getByRole("dialog", { name: "100 Dinge im Blick!" })
    .getByRole("button", { name: "Teilen" })
    .click();
  const sheet = page.getByRole("dialog", { name: "Meilenstein teilen" });
  await expect(sheet.getByRole("img")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(place).toBeFocused();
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

/** The month the household is in, read once. Every date of a test comes from it, so midnight at the
 * end of a month can fall anywhere in the test. */
async function householdMonth(page: Page, householdId: string): Promise<Temporal.PlainDate> {
  const response = await page.request.get(`/api/households/${householdId}/stats`);
  const { last_month_start }: { last_month_start: string } = await response.json();
  return Temporal.PlainDate.from(last_month_start).add({ months: 1 });
}

/** Sets the phone to the start of `month`, eats three things in time and throws one away, so
 * nothing is left to ask about later. */
async function rescueFood(page: Page, householdId: string, month: Temporal.PlainDate) {
  const start = month.toZonedDateTime("Europe/Berlin");
  await page.clock.setFixedTime(start.epochMilliseconds);
  const location_id = await fridge(page, householdId);
  const expires_on = month.add({ days: 1 }).toString();
  const milk = { food_id: await foodId(page, householdId, "Milch"), location_id, expires_on };
  const bread = { food_id: await foodId(page, householdId, "Brot"), location_id, expires_on };
  const occurred_at = start.toString({ timeZoneName: "never" });
  const add = { type: "add", occurred_at, date_kind: "best_before", unit_price_cents: 189 };
  await sendCommands(page, householdId, [
    { ...add, ...milk, units: 3 },
    { ...add, ...bread, units: 1 },
    { type: "use_up", occurred_at, lot: milk, units: 2 },
    { type: "use_up", occurred_at, lot: bread, units: 1 },
    { type: "discard", occurred_at, lot: milk, units: 1 },
  ]);
}

/** What the server counts once `month` is the household's last month. */
async function statsAfter(page: Page, householdId: string, month: Temporal.PlainDate) {
  const household = `/api/households/${householdId}`;
  const stats = await (await page.request.get(`${household}/stats`)).json();
  const report = await (await page.request.get(`${household}/impact?month=${month}`)).json();
  return {
    ...stats,
    rescued_cents_last_month: report.rescued_cents,
    last_month_start: month.toString(),
  };
}

/** Whether an address asks for the Impact report of one month. Home asks for three months too, for
 * its statistics. */
const monthReport = (address: string) =>
  address.includes("/impact?") && new URL(address).searchParams.get("range") === "month";

/** The month the next report of one month is asked for. Without one the server reports on its own
 * month, which here has the same figures. */
const askedMonth = async (page: Page) =>
  new URL(
    (await page.waitForRequest((request) => monthReport(request.url()))).url(),
  ).searchParams.get("month");

const monthName = (month: Temporal.PlainDate) =>
  month.toLocaleString("de", { month: "long", year: "numeric" });

test("a month's savings are shared from the balance with the figures it shows", async ({
  page,
}) => {
  await phoneShareSheet(page, "sends");
  const householdId = await signIn(page);
  const month = await householdMonth(page, householdId);
  await rescueFood(page, householdId, month);
  await keepMonth(page, month.toZonedDateTime("Europe/Berlin"));
  await page.goto(`/h/${householdId}/waste`);
  const hero = page.locator("section", { hasText: "Eure Ersparnis" });
  await expect(hero).toContainText("5,67 €");
  await expect(page.getByText("75 % gegessen oder eingefroren")).toBeVisible();
  await hero.getByRole("button", { name: "Teilen" }).click();

  const sheet = page.getByRole("dialog", { name: "Ersparnis teilen" });
  await expect(sheet.getByRole("img")).toHaveAccessibleName(
    `${monthName(month)}: 5,67 € gespart, 3 Artikel gerettet, 75 % gegessen oder eingefroren`,
  );
  // The picture shows the foods, so a screen reader hears them before they are sent.
  await expect(sheet.getByRole("listitem")).toHaveText(["Milch ×2", "Brot ×1"]);
  await sheet.getByRole("button", { name: "Teilen", exact: true }).click();
  const [file] = await sharedFiles(page);
  expect(file).toMatchObject({
    name: `speis-${month.toString().slice(0, 7)}.png`,
    type: "image/png",
  });
  expect(file?.text).toBeUndefined();
});

/** An hour of the first day after `month` on a phone in this zone. */
const firstDayAfter = (month: Temporal.PlainDate, timeZone: string, hour: number) =>
  month.add({ months: 1 }).toZonedDateTime({ timeZone, plainTime: { hour } }).epochMilliseconds;

test("the recap at the start of a month shares the month before", async ({ page }) => {
  const householdId = await signIn(page);
  const month = await householdMonth(page, householdId);
  await rescueFood(page, householdId, month);
  const turned = await statsAfter(page, householdId, month);
  await page.route("**/stats", (route) => route.fulfill({ json: turned }));
  await page.clock.setFixedTime(firstDayAfter(month, "Europe/Berlin", 12));
  const asked = askedMonth(page);
  await page.goto(`/h/${householdId}`);
  const recap = page.locator(".surface-report", { hasText: "-Rückblick" });
  await expect(recap).toContainText("5,67 €");
  expect(await asked).toBe(month.toString());
  await recap.getByRole("button", { name: "Teilen" }).click();
  const sheet = page.getByRole("dialog", { name: "Ersparnis teilen" });
  await expect(sheet.getByRole("img")).toHaveAccessibleName(
    `${monthName(month)}: 5,67 € gespart, 3 Artikel gerettet, 75 % gegessen oder eingefroren`,
  );
});

test("the recap is Home's one offer, under the food, and stays gone once it is dismissed", async ({
  page,
}) => {
  const householdId = await signIn(page);
  const month = await householdMonth(page, householdId);
  await rescueFood(page, householdId, month);
  // A yogurt that is due the day after the month turns, so Home has food to show.
  await sendCommands(page, householdId, [
    {
      type: "add",
      food_id: await foodId(page, householdId, "Joghurt"),
      location_id: await fridge(page, householdId),
      date_kind: "best_before",
      expires_on: month.add({ months: 1, days: 1 }).toString(),
    },
  ]);
  const turned = await statsAfter(page, householdId, month);
  // Once the month has turned, the server counts all of it as last month.
  const stats = {
    ...turned,
    last_month: turned.this_month,
    this_month: { eaten: 0, frozen: 0, thrown_away: 0 },
    rescued_cents_this_month: 0,
  };
  await page.route("**/stats", (route) => route.fulfill({ json: stats }));
  await page.clock.setFixedTime(firstDayAfter(month, "Europe/Berlin", 12));
  await page.goto(`/h/${householdId}`);

  const name = (of: Temporal.PlainDate) => of.toLocaleString("de", { month: "long" });
  const recap = page.getByRole("region", { name: `${name(month)}-Rückblick`, exact: true });
  await expect(recap.getByRole("link")).toHaveText(
    "~5,67 € gespart durch rechtzeitiges Aufbrauchen oder vermiedene Doppelkäufe",
  );
  const tile = page.getByRole("link", {
    name: `${name(month)} ~5,67 € gespart 3 gegessen 1 weggeworfen ${name(month.add({ months: 1 }))}: noch nichts erfasst`,
    exact: true,
  });
  const food = page.getByRole("button", { name: "Aufessen · Joghurt", exact: true });
  const invite = page.getByRole("link", { name: "Jemanden einladen", exact: true });
  await expect(invite).toBeHidden();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const [offer, ...above] = await Promise.all(
      [recap, food, tile].map((part) => part.boundingBox()),
    );
    if (!offer) throw new Error("Home shows no recap");
    for (const part of above) expect(part && part.y + part.height).toBeLessThanOrEqual(offer.y);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }

  // Last month is not the report's own month, so the sentence opens the range that holds it.
  await recap.getByRole("link").click();
  await expect(page).toHaveURL(`/h/${householdId}/waste?range=3m`);
  await expect(
    page.getByRole("group", { name: "Zeitraum" }).getByRole("button", { name: "3 Monate" }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.goBack();
  await recap.getByRole("button", { name: "Rückblick ausblenden", exact: true }).click();
  await expect(recap).toBeHidden();
  // Closing an offer leaves its place empty for this visit.
  await page.waitForLoadState("networkidle");
  await expect(invite).toBeHidden();
  await page.reload();
  await expect(invite).toBeVisible();
  await expect(recap).toBeHidden();
});

test.describe("on a phone in Tokyo with a household in Berlin", () => {
  test.use({ timezoneId: "Asia/Tokyo" });

  test("the recap waits until the household's month has turned", async ({ page }) => {
    const householdId = await signIn(page);
    const month = await householdMonth(page, householdId);
    await rescueFood(page, householdId, month);
    const turned = await statsAfter(page, householdId, month);
    // Until midnight in Berlin the server's last month is the one before the month that just ended.
    let answer: object = {
      ...turned,
      rescued_cents_last_month: 1000,
      last_month_start: month.subtract({ months: 1 }).toString(),
      week_streak: 7,
    };
    await page.route("**/stats", (route) => route.fulfill({ json: answer }));
    // 5:00 in Tokyo is 21:00 or 22:00 of the day before in Berlin, and 12:00 is past its midnight.
    await page.clock.setFixedTime(firstDayAfter(month, "Asia/Tokyo", 5));
    await page.goto(`/h/${householdId}`);
    // The streak comes with the same answer as the total.
    await expect(page.getByText("Serie: 7 Wochen")).toBeVisible();
    const recap = page.locator(".surface-report", { hasText: "-Rückblick" });
    await expect(recap).toHaveCount(0);

    answer = turned;
    await page.clock.setFixedTime(firstDayAfter(month, "Asia/Tokyo", 12));
    const asked = askedMonth(page);
    await page.reload();
    await expect(recap).toContainText(`${month.toLocaleString("de", { month: "long" })}-Rückblick`);
    await expect(recap).toContainText("5,67 €");
    expect(await asked).toBe(month.toString());
    await recap.getByRole("button", { name: "Teilen" }).click();
    await expect(
      page.getByRole("dialog", { name: "Ersparnis teilen" }).getByRole("img"),
    ).toHaveAccessibleName(
      `${monthName(month)}: 5,67 € gespart, 3 Artikel gerettet, 75 % gegessen oder eingefroren`,
    );
  });
});

test("the recap offers no card when its month has nothing to show", async ({ page }) => {
  const householdId = await signIn(page);
  const month = await householdMonth(page, householdId);
  const stats = await statsAfter(page, householdId, month);
  const turned = { ...stats, rescued_cents_last_month: 567 };
  await page.route("**/stats", (route) => route.fulfill({ json: turned }));
  await page.clock.setFixedTime(firstDayAfter(month, "Europe/Berlin", 12));
  const answered = page.waitForResponse((response) => monthReport(response.url()));
  await page.goto(`/h/${householdId}`);
  await answered;
  const recap = page.locator(".surface-report", { hasText: "-Rückblick" });
  await expect(recap).toContainText("5,67 €");
  await expect(recap.getByRole("button", { name: "Teilen" })).toHaveCount(0);
});
