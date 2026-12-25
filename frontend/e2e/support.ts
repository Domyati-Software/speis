/// <reference lib="esnext.temporal" />
import { type Browser, expect, type Locator, type Page, type Route } from "@playwright/test";

/** Signs in a new person and leaves them on the first welcome step. */
export async function signUp(page: Page, name = `E2E ${crypto.randomUUID().slice(0, 8)}`) {
  await page.goto("/login");
  await page.getByLabel("Dein Name").fill(name);
  const login = page.waitForResponse("/api/auth/dev-login");
  await page.getByRole("button", { name: "Dev-Anmeldung" }).click();
  expect((await login).status()).toBeLessThan(300);
  // Signing in loads the whole app again, which takes a busy machine more than 10 seconds.
  await expect(page).toHaveURL(/\/welcome\?step=intro/, { timeout: 30_000 });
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

/** Lets someone new join the households, each with a fresh invite code. */
export async function join(
  page: Page,
  browser: Browser,
  householdIds: string | string[],
  name: string,
) {
  const codes = await page.evaluate(
    (ids) =>
      Promise.all(
        ids.map(async (id) => {
          const response = await fetch(`/api/households/${id}/invites`, { method: "POST" });
          return (await response.json()).code as string;
        }),
      ),
    [householdIds].flat(),
  );
  const context = await browser.newContext({ locale: "de-DE" });
  const guest = await context.newPage();
  await signUp(guest, name);
  for (const code of codes) {
    const status = await guest.evaluate(
      async (code) => (await fetch(`/api/invites/${code}/accept`, { method: "POST" })).status,
      code,
    );
    expect(status).toBe(201);
  }
  await context.close();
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

/** Stops the phone's clock for the rest of the test and returns the moment it shows. Dates worked
 * out from that moment stay the ones the app shows, also when midnight falls inside the test. */
export async function stopClock(page: Page): Promise<Temporal.ZonedDateTime> {
  const now = Temporal.Now.zonedDateTimeISO();
  await page.clock.setFixedTime(now.epochMilliseconds);
  return now;
}

const monthOf = (now: Temporal.ZonedDateTime) => now.toPlainDate().with({ day: 1 }).toString();

/** Keeps the Impact page on the month of `now`. The page asks for the running month, and the
 * server's own clock can reach the next one during a test. */
export async function keepMonth(page: Page, now: Temporal.ZonedDateTime) {
  await page.route("**/impact?*", (route) => {
    const url = new URL(route.request().url());
    if (!url.searchParams.has("month")) url.searchParams.set("month", monthOf(now));
    return route.continue({ url: url.href });
  });
}

/** The same for the household's totals, as they are now. `/stats` takes no month, but once the
 * server is in the next one it has the same totals under last month. */
export async function keepStats(page: Page, householdId: string, now: Temporal.ZonedDateTime) {
  const stats = await (await page.request.get(`/api/households/${householdId}/stats`)).json();
  const { last_month_start, last_month, rescued_cents_last_month } = stats;
  const json =
    last_month_start === monthOf(now)
      ? { ...stats, this_month: last_month, rescued_cents_this_month: rescued_cents_last_month }
      : stats;
  await page.route("**/stats", (route) => route.fulfill({ json }));
}

/** Sends commands as the signed-in person, the way the app's outbox does: at the phone's time. */
export async function sendCommands(page: Page, householdId: string, commands: object[]) {
  const phone = Temporal.Instant.fromEpochMilliseconds(await page.evaluate(() => Date.now()));
  const occurred_at = daysAgo(0, phone.toZonedDateTimeISO(Temporal.Now.timeZoneId()));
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
export function daysAgo(days: number, now = Temporal.Now.zonedDateTimeISO()): string {
  return now.subtract({ days }).toString({ timeZoneName: "never", smallestUnit: "millisecond" });
}

/** The date `offset` days from today, as YYYY-MM-DD. Today is the date in the given zone (local by
 * default), or of the given moment. */
export function day(offset: number, from?: string | Temporal.ZonedDateTime): string {
  const today = typeof from === "object" ? from.toPlainDate() : Temporal.Now.plainDateISO(from);
  return today.add({ days: offset }).toString();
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

/**
 * Holds the server's answer to the next commands back until `answer`. `sent` lists every command
 * from then on, in the app's order: it sends the next one once the last is answered. Wait for
 * `arrived` before a finger goes down, because a finger held for long makes no click. With `reject`
 * the answer says that the server did not take the commands.
 */
export async function holdAnswer(page: Page, { reject = false } = {}) {
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  let answered = false;
  const sent: string[] = [];
  await page.route("**/commands", async (route) => {
    const first = sent.length === 0;
    const commands: { id: string; type: string }[] = route.request().postDataJSON();
    sent.push(...commands.map((command) => command.type));
    if (!first) return route.continue();
    const response = await route.fetch();
    answered = true;
    await held;
    if (!reject) return route.fulfill({ response });
    const results = commands.map(({ id }) => ({ id, status: "rejected", reason: "stock_changed" }));
    await route.fulfill({ response, json: results });
  });
  return { sent, answer, arrived: () => expect.poll(() => answered).toBe(true) };
}

export type Point = { x: number; y: number };

/** A finger on the screen. Its click goes to whatever is under it when it lifts, as on a phone. */
export async function finger(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  const touch = (
    type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel",
    ...touchPoints: (Point & { id: number })[]
  ) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
  return {
    /** Puts the finger down, and a second one if it says where. */
    down: async (at: Point, second?: Point) => {
      await touch("touchStart", { ...at, id: 0 });
      if (second) await touch("touchStart", { ...at, id: 0 }, { ...second, id: 1 });
    },
    move: (to: Point) => touch("touchMove", { ...to, id: 0 }),
    /** Lifts the second finger. The first one stays down. */
    liftSecond: (at: Point) => touch("touchEnd", { ...at, id: 1 }),
    up: () => touch("touchEnd"),
    cancel: () => touch("touchCancel"),
  };
}

export async function boxOf(target: Locator) {
  const box = await target.boundingBox();
  if (!box) throw new Error("nothing to measure");
  return box;
}

export function middleOf({ x, y, width, height }: Awaited<ReturnType<typeof boxOf>>): Point {
  return { x: x + width / 2, y: y + height / 2 };
}
