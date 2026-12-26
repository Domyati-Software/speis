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

/** Doubles the size of all text, as someone does in the settings of their browser. */
export const doubleText = (page: Page) => setTextSize(page, 32);

/** The size that someone set as the default in their browser, in pixels. It starts at 16. */
export async function setTextSize(page: Page, standard: number) {
  const browser = await page.context().newCDPSession(page);
  const fixed = Math.round((standard * 13) / 16);
  await browser.send("Page.setFontSizes", { fontSizes: { standard, fixed } });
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

/** The German name of the month `months` before this one, as Home and the report write it. This
 * month is the one of `now`: pass the stopped clock where a test has one. */
export function monthName(
  months = 0,
  style: "long" | "short" = "long",
  now = Temporal.Now.zonedDateTimeISO(),
): string {
  return now
    .toPlainDate()
    .with({ day: 1 })
    .subtract({ months })
    .toLocaleString("de", { month: style })
    .replace(".", "");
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

/** A forwarded eBon mail as Cloudflare Email Routing hands it on: its results field first. */
function ebonMail(from: string, ...items: string[]): string {
  const domain = from.split("@")[1];
  const boundary = "speis-e2e";
  return [
    `Authentication-Results: mx.cloudflare.net; dkim=pass header.d=${domain}; dmarc=pass header.from=${domain}`,
    `From: ${from}`,
    "Subject: WG: Dein REWE eBon",
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Weitergeleitet.",
    `--${boundary}`,
    'Content-Type: application/pdf; name="eBon.pdf"',
    "Content-Transfer-Encoding: base64",
    'Content-Disposition: attachment; filename="eBon.pdf"',
    "",
    receiptPdf(...items).toString("base64"),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

/** Sends an eBon to the household's address the way the mail worker does, from the member's
 * own address unless `from` names another. */
export async function forward(page: Page, householdId: string, ...items: string[]) {
  await forwardFrom(page, householdId, undefined, ...items);
}

export async function forwardFrom(
  page: Page,
  householdId: string,
  from: string | undefined,
  ...items: string[]
) {
  const { email, address } = await page.evaluate(
    async ([id, from]) => {
      const me = await (await fetch("/api/me")).json();
      const mail = await (await fetch(`/api/households/${id}/receipt-address`)).json();
      return { email: (from ?? me.email) as string, address: mail.address as string };
    },
    [householdId, from] as const,
  );
  const response = await page.request.post("/api/inbound/receipts", {
    headers: {
      authorization: `Bearer ${process.env.EMAIL_INGEST_SECRET}`,
      "x-speis-to": address,
      "x-speis-from": email,
    },
    data: ebonMail(email, ...items),
  });
  expect(response.status()).toBe(204);
}

/**
 * Opens the add page from wherever the tabs show and reads a REWE receipt with these item lines.
 * Returns the list it opens as, which waits on Home for as long as nobody adds it.
 */
export async function readReceipt(page: Page, ...items: string[]): Promise<Locator> {
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  // The server starts its reader with the first receipt, and a busy machine takes long for that.
  const read = page.waitForResponse(
    (response) => response.request().method() === "POST" && /\/receipts\?/.test(response.url()),
  );
  await page.getByLabel("Kassenbon einlesen").setInputFiles({
    name: "ebon.pdf",
    mimeType: "application/pdf",
    buffer: receiptPdf(...items),
  });
  await read;
  const list = page.getByRole("region", { name: "Kassenbon", exact: true });
  await expect(list).toBeVisible();
  return list;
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

export const SHOTS = process.env.E2E_SHOTS;

/** Saves the screen in both themes when E2E_SHOTS names a folder. */
export async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await page.evaluate(() => document.fonts.ready);
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await expect(page.locator("html")).toHaveAttribute("data-app-theme", colorScheme);
    await page.screenshot({ path: `${SHOTS}/${name}-${colorScheme}.png`, animations: "disabled" });
  }
}

/** The household's places by their kind. */
export const placeIds = (page: Page, id: string): Promise<Record<string, string>> =>
  page.evaluate(async (id) => {
    const { locations } = await (await fetch(`/api/households/${id}`)).json();
    return Object.fromEntries(
      locations.map((l: { kind: string; id: string }) => [l.kind, l.id] as const),
    );
  }, id);

/** What a person cannot read or reach: what goes past the left or right edge of the phone, words that
 * reach out of the shape drawn behind them, as in the round corner of a pill, or lie on a button, or
 * stand one letter below the other, and a number, an amount or a date that its field cuts. The row
 * of places is left out, as it scrolls sideways on purpose, and so are folded parts, text that ends
 * in an ellipsis, and the number in the small circle on the corner of a tile. */
export const outside = (page: Page) =>
  page.evaluate(() => {
    const found: string[] = [];
    const past = ({ left, right }: DOMRect) => left < -0.5 || right > innerWidth + 0.5;
    // A sheet covers the page, so while one is open it is what has to fit.
    const main =
      document.querySelector('[role="dialog"]') ?? document.querySelector("main") ?? document.body;
    const skipped =
      "[inert], .storage-filters, .sr-only, .max-sm\\:sr-only, .truncate, .bg-brand.absolute, details:not([open]) > :not(summary)";
    const wide = document.documentElement.scrollWidth;
    if (wide > innerWidth) found.push(`the page is ${wide} px wide`);

    /** Whether all of `line` is on the rounded rectangle that `el` draws. */
    const covers = (el: Element, line: DOMRect) => {
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      const [tl, tr, br, bl] = [
        style.borderTopLeftRadius,
        style.borderTopRightRadius,
        style.borderBottomRightRadius,
        style.borderBottomLeftRadius,
      ].map(Number.parseFloat) as [number, number, number, number];
      // Corners that do not fit beside each other all shrink alike.
      const shrink = Math.min(
        1,
        box.width / Math.max(tl + tr, bl + br, 1),
        box.height / Math.max(tl + bl, tr + br, 1),
      );
      const corners = [
        [line.left - box.left, line.top - box.top, tl],
        [box.right - line.right, line.top - box.top, tr],
        [box.right - line.right, box.bottom - line.bottom, br],
        [line.left - box.left, box.bottom - line.bottom, bl],
      ] as const;
      return corners.every(([x, y, radius]) => {
        const r = radius * shrink;
        if (x < -0.5 || y < -0.5) return false;
        return x >= r || y >= r || Math.hypot(r - x, r - y) <= r + 0.5;
      });
    };
    const drawn = (el: Element) => {
      const { backgroundColor, borderTopWidth } = getComputedStyle(el);
      return backgroundColor !== "rgba(0, 0, 0, 0)" || borderTopWidth !== "0px";
    };

    for (const el of main.querySelectorAll("a, button, input, svg")) {
      if (!el.closest(skipped) && past(el.getBoundingClientRect()))
        found.push(`${el.tagName} in "${el.closest("a, button")?.textContent}"`);
    }
    for (const input of main.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      "input, textarea",
    )) {
      if (input.closest(skipped) || !input.value) continue;
      let cut =
        input.scrollWidth > input.clientWidth ||
        (input.type === "textarea" && input.scrollHeight > input.clientHeight);
      if (/date|time/.test(input.type)) {
        // These draw their value in parts of their own, which the field does not report as cut.
        const free = input.cloneNode() as HTMLInputElement;
        free.style.cssText =
          "position:absolute;width:max-content;min-width:0;max-width:none;flex:none";
        input.after(free);
        cut = free.offsetWidth > input.offsetWidth + 0.5;
        free.remove();
      }
      // The end of a long name may be missing while nobody types in it.
      const name = /^(text|textarea|search|email)$/.test(input.type) && !/^\d/.test(input.value);
      if (cut && !name) found.push(`"${input.value}" is cut in its field`);
    }
    /** Whether it stays where it is while the page scrolls under it. */
    const floats = (el: Element | null): boolean =>
      !!el &&
      el !== main &&
      (/fixed|sticky/.test(getComputedStyle(el).position) || floats(el.parentElement));
    const buttons = [...main.querySelectorAll("button, input:not([type=checkbox])")].filter(
      (button) => !button.closest(skipped) && !floats(button),
    );
    const texts = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
    for (let text = texts.nextNode(); text; text = texts.nextNode()) {
      if (text.parentElement?.closest(skipped)) continue;
      const range = document.createRange();
      range.selectNodeContents(text);
      const lines = [...range.getClientRects()];
      const words = text.textContent?.trim() ?? "";
      if (lines.some(past)) found.push(`"${words}"`);
      if (words.length > 7 && lines.length > words.length / 3)
        found.push(`"${words}" has ${lines.length} lines`);
      for (const button of buttons) {
        if (button.contains(text) || floats(text.parentElement)) continue;
        // The rows of a list can reach past the height that the list still guesses.
        const list = text.parentElement?.closest(".inventory-list");
        if (list && !list.contains(button)) continue;
        const at = button.getBoundingClientRect();
        const under = lines.some(
          (line) =>
            Math.min(line.right, at.right) - Math.max(line.left, at.left) > 1 &&
            Math.min(line.bottom, at.bottom) - Math.max(line.top, at.top) > 4,
        );
        if (under) found.push(`"${words}" lies on "${button.ariaLabel || button.textContent}"`);
      }
      for (let el = text.parentElement; el && el !== main; el = el.parentElement) {
        const shape = el;
        // Words further down in a part that scrolls are not cut.
        if (/auto|scroll/.test(getComputedStyle(shape).overflowY)) break;
        // A list guesses the height of the rows it has not drawn yet.
        if (!drawn(shape) || shape.matches(".inventory-list")) continue;
        const cut = lines.filter((line) => !covers(shape, line)).length;
        if (cut)
          found.push(
            `${cut} of ${lines.length} lines of "${text.textContent}" cut in "${shape.textContent}"`,
          );
      }
    }
    return found;
  });

/** Turns the wheel over the sheet until its end, as a finger would push it up. */
export async function toTheEnd(page: Page, sheet: Locator) {
  const box = await sheet.boundingBox();
  if (!box) throw new Error("The sheet is not on the page");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 20);
  await page.mouse.wheel(0, 5000);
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
    /** Lifts the first finger. The second one stays down until `up`. */
    liftFirst: (at: Point) => touch("touchEnd", { ...at, id: 0 }),
    up: () => touch("touchEnd"),
    cancel: () => touch("touchCancel"),
    /** Goes down, away and up within 50 ms, also on a busy machine: each touch says when it was. */
    flick: async (from: Point, by: Point) => {
      const start = Date.now() / 1000;
      const at = (part: number) => ({
        timestamp: start + part * 0.05,
        touchPoints: [{ x: from.x + by.x * part, y: from.y + by.y * part, id: 0 }],
      });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", ...at(0) });
      for (const part of [0.25, 0.5, 0.75, 1]) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", ...at(part) });
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", ...at(1), touchPoints: [] });
    },
  };
}

/** Moves a finger in small steps, as a hand does. It rests before it lifts, because Chromium drops
 * a tap that follows a flick faster than a hand could. */
export async function drag(touch: Awaited<ReturnType<typeof finger>>, from: Point, by: Point) {
  await touch.down(from);
  for (const part of [0.25, 0.5, 0.75, 1]) {
    await touch.move({ x: from.x + by.x * part, y: from.y + by.y * part });
  }
  await new Promise((resolve) => setTimeout(resolve, 200));
}

export async function boxOf(target: Locator) {
  const box = await target.boundingBox();
  if (!box) throw new Error("nothing to measure");
  return box;
}

/** Presses at `part` of the width of a control, wherever it stands at that moment. */
export async function press(page: Page, by: "finger" | "mouse", control: Locator, part = 0.5) {
  const { x, y, width, height } = await boxOf(control);
  const at = [x + width * part, y + height / 2] as const;
  if (by === "finger") await page.touchscreen.tap(...at);
  // As long as a real click takes, so the page can redraw in between.
  else await page.mouse.click(...at, { delay: 60 });
}

export function middleOf({ x, y, width, height }: Awaited<ReturnType<typeof boxOf>>): Point {
  return { x: x + width / 2, y: y + height / 2 };
}

type Place = "fridge" | "freezer" | "pantry";

/** Another person joins the household through an invite code, on a phone of their own. */
export async function addMember(browser: Browser, owner: Page, householdId: string, name: string) {
  const code = await owner.evaluate(async (id) => {
    const response = await fetch(`/api/households/${id}/invites`, { method: "POST" });
    return (await response.json()).code as string;
  }, householdId);
  const phone = await browser.newContext({
    locale: "de-DE",
    viewport: { width: 390, height: 844 },
  });
  const member = await phone.newPage();
  await signUp(member, name);
  await toHousehold(member);
  await member.getByLabel("Mit Einladungscode beitreten").fill(code);
  await member.getByRole("button", { name: "Beitreten" }).click();
  await expect(member).toHaveURL(`/invite/${code}`);
  // The address changes before the invite shows, and the step before it has a button of the same
  // name. A click before the invite shows lands on that one and joins nothing.
  await expect(member.getByText("Einladung in den Haushalt")).toBeVisible();
  await member.getByRole("button", { name: "Beitreten" }).click();
  await expect(member).toHaveURL(`/h/${householdId}`);
  await phone.close();
}

/**
 * A household five months in: stock in three places, a shopping list, and a result for each of
 * the four months before this one. `urgent: false` moves the pressing food a week out, and
 * `thisMonth: false` leaves this month without anything eaten, frozen or thrown away.
 *
 * The earlier months hang on the tenth of each month and this month on today, so every figure is
 * the same on any day of a month. Today is the day of `now`: pass the phone's clock where a test
 * has set it. Each week of the last six has something unpacked, for the streak.
 *
 * | Month | Saved   | Wasted  | Eaten | Frozen | Thrown away |
 * | ----- | ------- | ------- | ----- | ------ | ----------- |
 * | -4    | 2,87 €  | 0,89 €  | 3     | 0      | 1           |
 * | -3    | 5,49 €  | 1,79 €  | 1     | 0      | 1           |
 * | -2    | 5,98 €  | 6,97 €  | 2     | 0      | 3           |
 * | -1    | 3,88 €  | 7,47 €  | 2     | 0      | 3           |
 * | this  | 14,44 € | 0,89 €  | 5     | 1      | 1           |
 */
export async function seedLivedInHousehold(
  page: Page,
  householdId: string,
  {
    urgent = true,
    thisMonth = true,
    now = Temporal.Now.zonedDateTimeISO(),
  }: { urgent?: boolean; thisMonth?: boolean; now?: Temporal.ZonedDateTime } = {},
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
  const lot = (name: string, place: Place, expires_on: string) => {
    const food_id = foods[name];
    const location_id = places[place];
    if (!food_id || !location_id) throw new Error(`no ${name} or no ${place}`);
    return { food_id, location_id, expires_on };
  };
  const add = (
    name: string,
    place: Place,
    expires: number,
    { ago = 0, units = 1, cents }: { ago?: number; units?: number; cents?: number } = {},
  ) => ({
    type: "add",
    occurred_at: daysAgo(ago, now),
    ...lot(name, place, day(expires, now)),
    date_kind: "best_before",
    units,
    ...(cents ? { unit_price_cents: cents } : {}),
  });
  /** A lot bought on the eighth of an earlier month and gone on the tenth: eaten a day before its
   * date, or thrown away a day after it. */
  const gone = (
    months: number,
    name: string,
    cents: number,
    outcome: "use_up" | "discard",
    units = 1,
  ) => {
    const tenth = now.with({ day: 10, hour: 12 }).subtract({ months });
    const at = (when: Temporal.ZonedDateTime) =>
      when.toString({ timeZoneName: "never", smallestUnit: "millisecond" });
    const bought = lot(
      name,
      "fridge",
      tenth
        .toPlainDate()
        .add({ days: outcome === "use_up" ? 1 : -1 })
        .toString(),
    );
    return [
      {
        type: "add",
        occurred_at: at(tenth.subtract({ days: 2 })),
        ...bought,
        date_kind: "best_before",
        units,
        unit_price_cents: cents,
      },
      { type: outcome, occurred_at: at(tenth), lot: bought, units },
    ];
  };

  await sendCommands(page, householdId, [
    ...gone(4, "Joghurt", 79, "use_up", 2),
    ...gone(4, "Milch", 129, "use_up"),
    ...gone(4, "Gurke", 89, "discard"),
    ...gone(3, "Hähnchenbrust", 549, "use_up"),
    ...gone(3, "Bananen", 179, "discard"),
    ...gone(2, "Lachs", 499, "use_up"),
    ...gone(2, "Paprika", 99, "use_up"),
    ...gone(2, "Tomaten", 249, "discard", 2),
    ...gone(2, "Spinat", 199, "discard"),
    ...gone(1, "Toastbrot", 139, "use_up"),
    ...gone(1, "Gouda", 249, "use_up"),
    ...gone(1, "Tomaten", 249, "discard", 3),
    // What is at home now. The pantry and the freezer filled up week by week.
    add("Nudeln", "pantry", 300, { ago: 42, units: 3 }),
    add("Reis", "pantry", 400, { ago: 35 }),
    add("Linsen", "pantry", 350, { ago: 35 }),
    add("Mehl", "pantry", 200, { ago: 28 }),
    add("Haferflocken", "pantry", 150, { ago: 28 }),
    add("Lachs", "freezer", 80, { ago: 21, units: 2 }),
    add("Hackfleisch", "freezer", 45, { ago: 21 }),
    add("Kichererbsen", "pantry", 500, { ago: 14, units: 2 }),
    add("Brötchen", "freezer", 60, { ago: 7 }),
    add("Zwiebeln", "pantry", 14, { cents: 149 }),
    add("Kartoffeln", "pantry", 10, { cents: 249 }),
    add("Joghurt", "fridge", soon(0), { units: 2, cents: 79 }),
    add("Hähnchenbrust", "fridge", soon(0), { cents: 549 }),
    add("Milch", "fridge", soon(1), { cents: 129 }),
    add("Paprika", "fridge", soon(2), { units: 2, cents: 99 }),
    add("Sahne", "fridge", soon(3), { cents: 89 }),
    add("Gouda", "fridge", 6, { cents: 249 }),
    add("Eier", "fridge", 12, { cents: 299 }),
    add("Butter", "fridge", 18, { cents: 229 }),
    { type: "shopping_add", food_id: foods.Tomaten },
    { type: "shopping_add", food_id: foods.Bananen },
    { type: "shopping_add", text: "Spülmittel" },
  ]);
  if (!thisMonth) return;
  await sendCommands(page, householdId, [
    add("Bananen", "pantry", 0, { cents: 179 }),
    add("Äpfel", "pantry", 1, { cents: 299 }),
    add("Schinken", "fridge", 1, { units: 2, cents: 219 }),
    add("Spinat", "fridge", 0, { cents: 199 }),
    add("Gurke", "fridge", -1, { cents: 89 }),
    add("Brot", "pantry", 1, { cents: 329 }),
  ]);
  await sendCommands(page, householdId, [
    { type: "use_up", lot: lot("Bananen", "pantry", day(0, now)), units: 1 },
    { type: "use_up", lot: lot("Äpfel", "pantry", day(1, now)), units: 1 },
    { type: "use_up", lot: lot("Schinken", "fridge", day(1, now)), units: 2 },
    { type: "use_up", lot: lot("Spinat", "fridge", day(0, now)), units: 1 },
    { type: "open", lot: lot("Gurke", "fridge", day(-1, now)), opened_expires_on: null },
    { type: "discard", lot: lot("Gurke", "fridge", day(-1, now)), units: 1 },
    {
      type: "freeze",
      lot: lot("Brot", "pantry", day(1, now)),
      to_location_id: places.freezer,
      expires_on: day(60, now),
    },
  ]);
}
