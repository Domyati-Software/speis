/// <reference lib="esnext.temporal" />
import { expect, type Locator, type Page, type Route } from "@playwright/test";

/** Signs in a new person and leaves them on the first welcome step. */
export async function signUp(page: Page, name = `E2E ${crypto.randomUUID().slice(0, 8)}`) {
  await page.goto("/login");
  await page.getByLabel("Dein Name").fill(name);
  const login = page.waitForResponse("/api/auth/dev-login");
  await page.getByRole("button", { name: "Dev-Anmeldung" }).click();
  expect((await login).status()).toBeLessThan(300);
  // Dev login first loads the public site, which routes to the intro after reading the account.
  await page.waitForURL(/\/welcome\?step=intro/);
}

export async function skipDemo(page: Page) {
  await page.getByRole("button", { name: "Zeig mir, wie’s geht" }).click();
  await page.getByRole("button", { name: "Überspringen" }).click();
}

/** Reminders are offered on Home once there is food, so the demo leads straight to setup. */
export async function toHousehold(page: Page) {
  await skipDemo(page);
}

/** Signs in a new person who went through the welcome steps; returns their household id. */
export async function signIn(page: Page, name?: string): Promise<string> {
  await signUp(page, name);
  await toHousehold(page);
  await page.getByRole("button", { name: "Haushalt erstellen" }).click();
  await page.getByRole("button", { name: "Überspringen" }).click();
  await expect(page).toHaveURL(/\/h\/[0-9a-f-]+$/);
  return new URL(page.url()).pathname.split("/")[2] as string;
}

/** Shows the page the signed-in person's address at gmail.com instead of dev.localhost, the only
 * domain dev sign-in makes; the server keeps the real address. */
export async function asGmail(page: Page) {
  await page.route(/\/api\/(me|households\/[^/]+\/forwarding-confirmations)$/, async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replaceAll("@dev.localhost", "@gmail.com");
    await route.fulfill({ response, body });
  });
}

/** Sends commands as the signed-in person, the way the app's outbox does. */
export async function sendCommands(page: Page, householdId: string, commands: object[]) {
  const occurred_at = daysAgo(0);
  const results = await page.evaluate(
    async ({ householdId, commands }) => {
      const response = await fetch(`/api/households/${householdId}/commands`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(commands),
      });
      return response.json();
    },
    {
      householdId,
      commands: commands.map((c) => ({ id: crypto.randomUUID(), occurred_at, ...c })),
    },
  );
  expect(results).toEqual(commands.map(() => expect.objectContaining({ status: "applied" })));
}

export async function foodId(page: Page, householdId: string, name: string): Promise<string> {
  return page.evaluate(
    async ({ householdId, name }) => {
      const catalog = await (await fetch(`/api/households/${householdId}/foods`)).json();
      return catalog.foods.find((f: { name: { de: string } }) => f.name.de === name).id;
    },
    { householdId, name },
  );
}

/** This time of day `days` ago, with the local offset as the app sends it: the server reads the
 * day from it. */
export function daysAgo(days: number): string {
  return Temporal.Now.zonedDateTimeISO()
    .subtract({ days })
    .toString({ timeZoneName: "never", smallestUnit: "millisecond" });
}

/** The date `offset` days from today in the given zone (local by default), as YYYY-MM-DD. */
export function day(offset: number, timeZone?: string): string {
  return Temporal.Now.plainDateISO(timeZone).add({ days: offset }).toString();
}

export async function fridge(page: Page, householdId: string): Promise<string> {
  return page.evaluate(async (householdId) => {
    const detail = await (await fetch(`/api/households/${householdId}`)).json();
    return detail.locations.find((l: { kind: string }) => l.kind === "fridge").id;
  }, householdId);
}

/** Keep a card clear of the fixed bottom navigation for pointer gestures. */
export async function centerCard(card: Locator) {
  await card.evaluate((element) =>
    element.scrollIntoView({ block: "center", behavior: "instant" }),
  );
  const box = await card.boundingBox();
  if (!box) throw new Error("card not visible");
  return box;
}

/** Drags a card on Eat soon far enough to reveal its actions by default. */
export async function swipeLeft(page: Page, name: string, distance = 280) {
  const card = page.getByRole("link").filter({ has: page.getByText(name, { exact: true }) });
  const box = await centerCard(card);
  const x = box.x + box.width - 20;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - distance, y, { steps: 10 });
  await page.mouse.up();
}

/** A one-page PDF whose text is a REWE receipt with these item lines. */
export function receiptPdf(...items: string[]): Buffer {
  return textPdf("REWE Markt GmbH", "EUR", ...items, "-".repeat(20), "SUMME EUR 0,00");
}

/** A one-page PDF with one line of text for each of these. */
export function textPdf(...lines: string[]): Buffer {
  const stream = `BT /F1 9 Tf 11 TL 20 800 Td ${lines.map((line) => `(${line}) '`).join(" ")} ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 842] /Contents 4 0 R" +
      " /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

/** Signs in a new person and opens the page that adds what they bought; returns their household
 * id. */
export async function openAdd(page: Page): Promise<string> {
  const householdId = await signIn(page);
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  return householdId;
}

/** New households see setup progress at home. Inventory shows every unpacked item. */
export async function finishAndOpenInventory(page: Page) {
  await page.getByRole("button", { name: "Fertig ausgepackt" }).click();
  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
}

/** Picks a category from the searchable category sheet on the New product form. */
export async function pickCategory(page: Page, product: Locator, label: string) {
  await product.getByLabel("Kategorie", { exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Kategorie auswählen" });
  await sheet.getByRole("searchbox").fill(label);
  await sheet.getByRole("button", { name: label, exact: true }).click();
}

/** Picks the JPEG photos via the unified receipt file button on the add screen. */
export async function openGallery(page: Page, ...buffers: Buffer[]) {
  await page
    .getByLabel("Kassenbon einlesen")
    .setInputFiles(
      buffers.map((buffer, i) => ({ name: `bon-${i + 1}.jpg`, mimeType: "image/jpeg", buffer })),
    );
}

/** Saves a screenshot of the settled page as `name` in the folder E2E_SHOTS, if that is set. */
export async function settledShot(page: Page, name: string, options?: { fullPage: boolean }) {
  if (!process.env.E2E_SHOTS) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png`, ...options });
}

/** Signs in, picks a receipt photo from the gallery and waits for the corner check, which can be
 * saved as the screenshot `shot`. Returns the scanner. */
export async function openCornerCheck(page: Page, photo: Buffer, shot: string) {
  await openAdd(page);
  await openGallery(page, photo);
  const scanner = page.getByRole("dialog", { name: "Kassenbon fotografieren" });
  await expect(scanner.getByRole("heading", { name: "Ecken prüfen" })).toBeVisible();
  await settledShot(page, shot);
  return scanner;
}

/** Presses "Bon lesen" with the corners as found, and returns the photo route's answer. */
export async function readWithCorners(page: Page, scanner: Locator) {
  const answer = page.waitForResponse("**/receipts/photo?*", { timeout: 60_000 });
  await scanner.getByRole("button", { name: "Bon lesen" }).click();
  return answer;
}

/**
 * Handles the first request to `url` and passes the rest on. The route stays in place: a route
 * with `times: 1` removes itself, and a request the app sends at that moment can get no answer.
 */
export async function routeOnce(
  page: Page,
  url: string,
  handler: (route: Route) => Promise<void> | void,
) {
  let handled = false;
  await page.route(url, async (route) => {
    if (handled) return route.fallback();
    handled = true;
    await handler(route);
  });
}

/**
 * A browser that can receive pushes without a push service: the permission prompt answers
 * `answer`, and subscribing hands out an endpoint on a reserved host that never resolves. Like a
 * real browser, it keeps the permission and the subscription across reloads.
 */
export async function fakePush(page: Page, permission: NotificationPermission, answer = "granted") {
  await page.addInitScript(
    ({ permission, answer }) => {
      const kept = sessionStorage.getItem("e2e.push.permission") as NotificationPermission | null;
      const state = {
        permission: kept ?? permission,
        asked: 0,
        subscription: null as PushSubscription | null,
      };
      (window as unknown as { pushState: typeof state }).pushState = state;
      Object.defineProperty(Notification, "permission", { get: () => state.permission });
      Notification.requestPermission = async () => {
        state.asked += 1;
        state.permission = answer as NotificationPermission;
        sessionStorage.setItem("e2e.push.permission", state.permission);
        return state.permission;
      };
      const subscribed = (endpoint: string) =>
        ({
          endpoint,
          toJSON: () => ({ endpoint, keys: { p256dh: "p256dh", auth: "auth" } }),
          unsubscribe: async () => {
            state.subscription = null;
            sessionStorage.removeItem("e2e.push.endpoint");
            return true;
          },
        }) as unknown as PushSubscription;
      const saved = sessionStorage.getItem("e2e.push.endpoint");
      if (saved) state.subscription = subscribed(saved);
      const pushManager = {
        getSubscription: async () => state.subscription,
        subscribe: async () => {
          const endpoint =
            state.subscription?.endpoint ?? `https://push.invalid/e2e/${crypto.randomUUID()}`;
          sessionStorage.setItem("e2e.push.endpoint", endpoint);
          state.subscription = subscribed(endpoint);
          return state.subscription;
        },
      };
      const registration = { pushManager } as unknown as ServiceWorkerRegistration;
      Object.defineProperty(navigator.serviceWorker, "ready", {
        get: () => Promise.resolve(registration),
      });
      navigator.serviceWorker.getRegistration = async () => registration;
    },
    { permission, answer },
  );
}

/** Opens a lot's date on its food page: the date opens the lot's sheet, whose date row opens the
 * date sheet. */
export async function openLotDate(page: Page, date: Locator): Promise<Locator> {
  await date.click();
  await page
    .getByRole("dialog", { name: "Menge ändern" })
    .getByRole("button", { name: /^Datum ändern/ })
    .click();
  return page.getByRole("dialog", { name: "Was steht auf der Packung?" });
}

/** Takes the picked date back into the lot's sheet and saves it. */
export async function saveLotDate(page: Page) {
  await page
    .getByRole("dialog", { name: "Was steht auf der Packung?" })
    .getByRole("button", { name: "Datum übernehmen" })
    .click();
  await page
    .getByRole("dialog", { name: "Menge ändern" })
    .getByRole("button", { name: "Speichern" })
    .click();
}

/** Expands a food's settings and waits until the panel stops sliding open: a tap during its
 * transition can land where a row was a moment ago and miss. */
export async function openSettings(page: Page) {
  const toggle = page.getByRole("button", { name: /^Einstellungen/ });
  await toggle.click();
  const panel = toggle.locator("xpath=following-sibling::*[1]");
  await expect
    .poll(() => panel.evaluate((el) => el.getAnimations({ subtree: true }).length))
    .toBe(0);
}

/** Switches the app's language on the open page and waits until the account has it: the screen
 * changes at once, and leaving the page before the answer would cancel the save. */
export async function chooseLanguage(page: Page, language: "Deutsch" | "English") {
  const saved = page.waitForResponse(
    (response) => response.url().endsWith("/api/me") && response.request().method() === "PUT",
  );
  await page.getByRole("button", { name: language, exact: true }).click();
  expect((await saved).ok()).toBe(true);
}

type Place = "fridge" | "freezer" | "pantry";

/** A household a few weeks in: stock in three places, a month of outcomes and a shopping list. */
export async function seedLivedInHousehold(
  page: Page,
  householdId: string,
  { urgent = true }: { urgent?: boolean } = {},
) {
  /** Days until a date that presses, or the same food a week later for a calm household. */
  const soon = (days: number) => (urgent ? days : days + 7);
  const { foods, places } = await page.evaluate(async (householdId) => {
    const catalog = await (await fetch(`/api/households/${householdId}/foods`)).json();
    const detail = await (await fetch(`/api/households/${householdId}`)).json();
    return {
      foods: Object.fromEntries(
        catalog.foods.map((f: { id: string; name: { de: string } }) => [f.name.de, f.id]),
      ) as Record<string, string>,
      places: Object.fromEntries(
        detail.locations.map((l: { id: string; kind: string }) => [l.kind, l.id]),
      ) as Record<string, string>,
    };
  }, householdId);
  const lot = (name: string, place: Place, expires: number) => {
    const food_id = foods[name];
    const location_id = places[place];
    if (!food_id || !location_id) throw new Error(`no ${name} or no ${place}`);
    return { food_id, location_id, expires_on: day(expires) };
  };
  const add = (
    name: string,
    place: Place,
    expires: number,
    { ago = 2, units = 1, cents }: { ago?: number; units?: number; cents?: number } = {},
  ) => ({
    type: "add",
    occurred_at: daysAgo(ago),
    ...lot(name, place, expires),
    date_kind: "best_before",
    units,
    ...(cents ? { unit_price_cents: cents } : {}),
  });

  await sendCommands(page, householdId, [
    // Last month: bought, and three thrown away.
    add("Tomaten", "fridge", -30, { ago: 40, units: 3, cents: 249 }),
    add("Toastbrot", "pantry", -28, { ago: 34, cents: 139 }),
    // Earlier this month: what was eaten, frozen and thrown away since.
    add("Bananen", "pantry", -8, { ago: 20, cents: 179 }),
    add("Äpfel", "pantry", -4, { ago: 14, cents: 299 }),
    add("Gurke", "fridge", -6, { ago: 12, cents: 89 }),
    add("Brot", "pantry", -5, { ago: 12, cents: 329 }),
    add("Schinken", "fridge", 1, { ago: 6, units: 2, cents: 219 }),
    add("Spinat", "fridge", 0, { ago: 5, cents: 199 }),
    // What is at home now.
    add("Joghurt", "fridge", soon(0), { units: 2, cents: 79 }),
    add("Hähnchenbrust", "fridge", soon(0), { cents: 549 }),
    add("Milch", "fridge", soon(1), { cents: 129 }),
    add("Paprika", "fridge", soon(2), { units: 2, cents: 99 }),
    add("Sahne", "fridge", soon(3), { cents: 89 }),
    add("Gouda", "fridge", 6, { cents: 249 }),
    add("Eier", "fridge", 12, { cents: 299 }),
    add("Butter", "fridge", 18, { cents: 229 }),
    add("Lachs", "freezer", 80, { ago: 9, units: 2, cents: 499 }),
    add("Hackfleisch", "freezer", 45, { ago: 9, cents: 399 }),
    add("Brötchen", "freezer", 60, { ago: 9 }),
    add("Nudeln", "pantry", 300, { ago: 27, units: 3, cents: 99 }),
    add("Reis", "pantry", 400, { ago: 27, cents: 249 }),
    add("Linsen", "pantry", 350, { ago: 27, cents: 189 }),
    add("Mehl", "pantry", 200, { ago: 27, cents: 79 }),
    add("Haferflocken", "pantry", 150, { ago: 27, cents: 119 }),
    add("Kichererbsen", "pantry", 500, { ago: 27, units: 2, cents: 99 }),
    add("Zwiebeln", "pantry", 14, { ago: 6, cents: 149 }),
    add("Kartoffeln", "pantry", 10, { ago: 6, cents: 249 }),
  ]);
  await sendCommands(page, householdId, [
    { type: "discard", occurred_at: daysAgo(32), lot: lot("Tomaten", "fridge", -30), units: 3 },
    { type: "use_up", occurred_at: daysAgo(31), lot: lot("Toastbrot", "pantry", -28), units: 1 },
    { type: "use_up", occurred_at: daysAgo(15), lot: lot("Bananen", "pantry", -8), units: 1 },
    { type: "use_up", occurred_at: daysAgo(10), lot: lot("Äpfel", "pantry", -4), units: 1 },
    { type: "discard", occurred_at: daysAgo(5), lot: lot("Gurke", "fridge", -6), units: 1 },
    {
      type: "freeze",
      occurred_at: daysAgo(6),
      lot: lot("Brot", "pantry", -5),
      to_location_id: places.freezer,
      expires_on: day(60),
    },
    { type: "use_up", occurred_at: daysAgo(1), lot: lot("Schinken", "fridge", 1), units: 2 },
    { type: "use_up", occurred_at: daysAgo(0), lot: lot("Spinat", "fridge", 0), units: 1 },
    { type: "shopping_add", food_id: foods.Tomaten },
    { type: "shopping_add", food_id: foods.Bananen },
    { type: "shopping_add", food_id: foods.Brot },
    { type: "shopping_add", text: "Spülmittel" },
  ]);
}
