import { devices, expect, type Page, test } from "@playwright/test";
import {
  day,
  fakePush,
  foodId,
  fridge,
  sendCommands,
  signIn,
  signUp,
  skipDemo,
  stopClock,
} from "./support";

const SHOTS = process.env.E2E_SHOTS;

/** Saves the screen in both themes when E2E_SHOTS names a folder. */
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await page.evaluate(() => document.fonts.ready);
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await expect(page.locator("html")).toHaveAttribute("data-app-theme", colorScheme);
    await page.screenshot({ path: `${SHOTS}/${name}-${colorScheme}.png`, animations: "disabled" });
  }
}

const origin = (page: Page) => ({ origin: new URL(page.url()).origin });
const waitingPath = (householdId: string) => `/api/households/${householdId}/receipts/waiting`;

/** Milk and yoghurt that last well over a month, so nothing is urgent and nothing has expired. */
async function stockUp(page: Page, householdId: string) {
  const location_id = await fridge(page, householdId);
  const add = async (name: string) => ({
    type: "add",
    food_id: await foodId(page, householdId, name),
    location_id,
    expires_on: day(40),
    date_kind: "best_before",
  });
  await sendCommands(page, householdId, await Promise.all(["Milch", "Joghurt"].map(add)));
}

/** Leaves a receipt for later and returns its id. */
async function parkReceipt(page: Page, householdId: string): Promise<string> {
  const parked = await page.request.post(waitingPath(householdId), {
    headers: origin(page),
    data: { store: "rewe", lines: [{ name: "MILCH", text: "MILCH", units: 2 }] },
  });
  expect(parked.ok()).toBe(true);
  return (await parked.json()).id;
}

async function updateMe(page: Page, data: Record<string, unknown>) {
  expect((await page.request.put("/api/me", { headers: origin(page), data })).ok()).toBe(true);
}

test("Eat soon shows one secondary banner at a time and hands the place down", async ({ page }) => {
  // Tall enough to show everything under the food at once.
  await page.setViewportSize({ width: 390, height: 1100 });
  await fakePush(page, "default");
  const id = await signIn(page);
  await stockUp(page, id);
  const receipt = await parkReceipt(page, id);
  // The check has a deadline and does not wait for the slot. The next test covers it.
  await updateMe(page, { close_prompt: "first_check" });
  // Bread eaten now is what the household saved this month, for the recap and its card. Every month
  // below counts from this one moment, so a run may cross midnight into the next month.
  const eaten = Temporal.Now.zonedDateTimeISO("Europe/Berlin");
  const monthStart = eaten.toPlainDate().with({ day: 1 });
  const bread = {
    food_id: await foodId(page, id, "Brot"),
    location_id: await fridge(page, id),
    expires_on: eaten.toPlainDate().add({ days: 1 }).toString(),
  };
  const occurred_at = eaten.toString({ timeZoneName: "never", smallestUnit: "millisecond" });
  await sendCommands(page, id, [
    { type: "add", ...bread, date_kind: "best_before", unit_price_cents: 235, occurred_at },
    { type: "use_up", lot: bread, units: 1, occurred_at },
  ]);
  // The phone is in the first days of next month. At first the household is not, so what the
  // server calls last month is still the one before.
  const phone = eaten.with({ day: 2, hour: 12, minute: 0 }).add({ months: 1 });
  await page.clock.setFixedTime(phone.epochMilliseconds);
  let monthTurned = false;
  await page.route(`**/api/households/${id}/stats*`, async (route) => {
    const response = await route.fetch();
    const stats = await response.json();
    await route.fulfill({
      response,
      json: {
        ...stats,
        week_streak: 7,
        rescued_cents_last_month: 235,
        last_month_start: (monthTurned
          ? monthStart
          : monthStart.subtract({ months: 1 })
        ).toString(),
      },
    });
  });
  await page.reload();

  const banners = {
    receipts: page.getByRole("region", { name: "Kassenbons zum Ansehen" }),
    recap: page.getByRole("button", { name: "Rückblick ausblenden" }),
    reminders: page.getByRole("region", { name: "Erinnerungen" }),
    invite: page.getByRole("link", { name: "Jemanden einladen" }),
    assistant: page.getByRole("button", { name: "Hinweis zum KI-Assistenten ausblenden" }),
  };
  const expectOnly = async (shown: keyof typeof banners | null) => {
    await expect(page.getByRole("link", { name: /Milch/ })).toBeVisible();
    // The streak comes with the same answer as last month's total.
    await expect(page.getByText("Serie: 7 Wochen")).toBeVisible();
    if (shown) await expect(banners[shown]).toBeVisible();
    for (const [name, banner] of Object.entries(banners)) {
      if (name !== shown) await expect(banner).toBeHidden();
    }
  };

  await expectOnly("receipts");
  await shot(page, "eat-soon-one-banner");

  // While a receipt can still come back, nothing moves into its place.
  await banners.receipts.getByRole("button", { name: "Wegwerfen" }).click();
  await expectOnly(null);
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expectOnly("receipts");

  const gone = await page.request.delete(`${waitingPath(id)}/${receipt}`, {
    headers: origin(page),
  });
  expect(gone.ok()).toBe(true);
  await page.reload();
  await expectOnly("reminders");
  await shot(page, "eat-soon-recap-waits");

  monthTurned = true;
  await page.reload();
  await expectOnly("recap");
  const share = page.getByRole("button", { name: "Teilen", exact: true });
  await expect(share).toBeEnabled();
  await shot(page, "eat-soon-next-banner");

  // The next banner follows at once, also in a browser that does not let the page store that.
  await page.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException("Full", "QuotaExceededError");
    };
  });
  await banners.recap.click();
  await expectOnly("reminders");
  await expect(share).toBeHidden();
  await page.reload();
  await expectOnly("recap");
  await banners.recap.click();
  await expectOnly("reminders");
  await page.reload();
  await expectOnly("reminders");
  await shot(page, "reminder-card");

  await banners.reminders.getByRole("button", { name: "Erinnerungsangebot schließen" }).click();
  await expectOnly("invite");
  await shot(page, "eat-soon-invite");

  await page.getByRole("button", { name: "Einladungshinweis ausblenden" }).click();
  await expectOnly("assistant");

  await banners.assistant.click();
  await expectOnly(null);
  await page.reload();
  await expectOnly(null);
  await page.unrouteAll({ behavior: "wait" });
});

test("a waiting receipt never hides the check before the next shop while it has a deadline", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 1100 });
  await fakePush(page, "default");
  const id = await signIn(page);
  await stockUp(page, id);
  await parkReceipt(page, id);
  await page.reload();
  const receipts = page.getByRole("region", { name: "Kassenbons zum Ansehen" });
  const invite = page.getByRole("link", { name: "Jemanden einladen" });
  const tick = { name: /^Vor dem Einkauf einmal nach .+ fragen\?/ };
  const status = async () => {
    const check = await (await page.request.get(`/api/households/${id}/first-check`)).json();
    return `${check.status} ${check.booking?.time} ${check.stale}`;
  };

  // Not booked yet: the reminder card carries the offer.
  const card = page.getByRole("region", { name: "Erinnerungen" });
  await expect(card.getByRole("checkbox", tick)).not.toBeChecked();
  await expect(receipts).toBeVisible();
  await expect(invite).toBeHidden();
  await shot(page, "eat-soon-check-beside-receipt");
  await card.getByRole("checkbox", tick).check();
  await card.getByRole("button", { name: "Erinnerungen einschalten" }).click();
  await expect.poll(status).toBe("booked 08:00 false");

  // Booked and still open to change: the check has a card of its own.
  await page.reload();
  const check = page.getByRole("region", { name: "Check vor dem Einkauf" });
  await expect(check.getByRole("checkbox", tick)).toBeChecked();
  await expect(receipts).toBeVisible();
  await shot(page, "check-card");

  // Its time is no longer a reminder time: it would be dropped without a new one.
  await updateMe(page, { digest_times: ["12:00"] });
  await page.reload();
  await expect(check).toContainText("Um 08:00 gibt es keine Erinnerung mehr.");
  await expect(receipts).toBeVisible();
  await shot(page, "check-card-stale");
  await check.getByRole("group", { name: "Welche Uhrzeit" }).getByText("12:00").click();
  await expect.poll(status).toBe("booked 12:00 false");
});

test("a booking no device would receive says so beside a waiting receipt", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 1100 });
  await fakePush(page, "default");
  const name = `E2E ${crypto.randomUUID().slice(0, 8)}`;
  const id = await signIn(page, name);
  await stockUp(page, id);
  await parkReceipt(page, id);
  await page.reload();
  const card = page.getByRole("region", { name: "Erinnerungen" });
  const receipts = page.getByRole("region", { name: "Kassenbons zum Ansehen" });
  await card.getByRole("checkbox").check();
  await card.getByRole("button", { name: "Erinnerungen einschalten" }).click();
  const path = `/api/households/${id}/first-check`;
  const status = async () => (await (await page.request.get(path)).json()).status;
  await expect.poll(status).toBe("booked");

  // Signing out takes the account's only device away.
  await page.getByRole("link", { name: "Haushalt und Einstellungen" }).click();
  await page.getByRole("button", { name: "Abmelden" }).click();
  await expect(page).toHaveURL(/\/login/);
  // Past the days it could be changed on, the server sends no choices any more.
  await page.route(`**${path}`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), options: null } });
  });
  await page.getByLabel("Dein Name").fill(name);
  await page.getByRole("button", { name: "Dev-Anmeldung" }).click();
  await expect(page).toHaveURL(new RegExp(`/h/${id}$`));

  const warning = card.getByText("Gerade bekommt keins deiner Geräte Erinnerungen");
  await expect(warning).toBeVisible();
  await expect(card).toContainText("Check vor dem Einkauf: ");
  await expect(card.getByRole("button", { name: "Check absagen" })).toBeVisible();
  await expect(receipts).toBeVisible();
  await shot(page, "check-no-device");

  // The answer to the tap stays, and once it is closed the settled booking makes way.
  await card.getByRole("button", { name: "Erinnerungen einschalten" }).click();
  await expect(card).toContainText(/Erinnerungen um .* sind an/);
  await expect(warning).toBeHidden();
  await expect(receipts).toBeVisible();
  await card.getByRole("button", { name: "Erinnerungsangebot schließen" }).click();
  await expect(card).toBeHidden();
  await expect(receipts).toBeVisible();
  expect(await status()).toBe("booked");

  // Expiry reminders follow the main household. The check needs them, so it says which are off.
  const added = await page.request.post("/api/households", {
    headers: origin(page),
    data: { name: "Ferienwohnung" },
  });
  expect(added.ok()).toBe(true);
  await updateMe(page, { main_household_id: (await added.json()).id });
  await page.reload();
  const check = page.getByRole("region", { name: "Check vor dem Einkauf" });
  await expect(check).toContainText("Für diesen Haushalt sind die Ablauferinnerungen aus");
  await expect(receipts).toBeVisible();
  await shot(page, "check-expiry-off");
  await updateMe(page, { main_household_id: id });

  // A pause past the check's day would drop it too, and the way to end it is one tap away.
  await updateMe(page, { pause_reminders: true });
  await page.reload();
  await expect(check).toContainText("Bis dahin pausieren deine Erinnerungen");
  await expect(receipts).toBeVisible();
  await shot(page, "check-paused");
  await check.getByRole("link", { name: "Erinnerungen ändern" }).click();
  await expect(page.getByRole("button", { name: "Fortsetzen" })).toBeVisible();
  // The settings ask for the check again, and the test may end before that answer.
  await page.unrouteAll({ behavior: "wait" });
});

test("Safari on an iPhone warns of a booking that would be dropped, beside a waiting receipt", async ({
  browser,
}) => {
  const phone = await browser.newContext({
    ...devices["iPhone 13"],
    viewport: { width: 390, height: 1100 },
    deviceScaleFactor: 1,
    locale: "de-DE",
  });
  const page = await phone.newPage();
  await signUp(page);
  await skipDemo(page);
  await page.getByRole("button", { name: "Später, im Browser weiter" }).click();
  await page.getByRole("button", { name: "Haushalt erstellen" }).click();
  await page.getByRole("button", { name: "Überspringen" }).click();
  await expect(page).toHaveURL(/\/h\/[0-9a-f-]+$/);
  const id = new URL(page.url()).pathname.split("/")[2] as string;
  await stockUp(page, id);
  await parkReceipt(page, id);

  // Booked while another device received reminders. That one is gone, and so is the check's time.
  const headers = origin(page);
  const endpoint = `https://push.invalid/e2e/${crypto.randomUUID()}`;
  const subscriptions = "/api/me/push-subscriptions";
  const keys = { p256dh: "p256dh", auth: "auth" };
  const added = await page.request.put(subscriptions, { headers, data: { endpoint, keys } });
  expect(added.ok()).toBe(true);
  const path = `/api/households/${id}/first-check`;
  const { options } = await (await page.request.get(path)).json();
  const booking = { lot: options.lots[0], day: options.days[0], time: options.times[0] };
  expect((await page.request.put(path, { headers, data: booking })).ok()).toBe(true);
  const removed = await page.request.delete(subscriptions, { headers, data: { endpoint } });
  expect(removed.ok()).toBe(true);
  await updateMe(page, { digest_times: ["12:00"] });
  await page.reload();

  const card = page.getByRole("region", { name: "Erinnerungen" });
  await expect(card).toContainText("Auf dem iPhone kommen Erinnerungen nur vom Home-Bildschirm");
  await expect(card).toContainText(
    "Um 08:00 gibt es keine Erinnerung mehr, so entfällt der Check.",
  );
  await expect(card.getByRole("button", { name: "Check absagen" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Kassenbons zum Ansehen" })).toBeVisible();
  await shot(page, "check-iphone-stale");
  await phone.close();
});

/** A fridge, a pantry and a freezer with something in each. Returns the moment its dates count
 * from, which the phone's clock shows. */
async function stockedPlaces(page: Page): Promise<Temporal.ZonedDateTime> {
  const id = await signIn(page);
  const now = await stopClock(page);
  const places: Record<string, string> = await page.evaluate(async (id) => {
    const { locations } = await (await fetch(`/api/households/${id}`)).json();
    return Object.fromEntries(
      locations.map((l: { kind: string; id: string }) => [l.kind, l.id] as const),
    );
  }, id);
  const add = async (name: string, kind: string, days: number) => ({
    type: "add",
    food_id: await foodId(page, id, name),
    location_id: places[kind],
    expires_on: day(days, now),
    date_kind: "best_before",
  });
  const foods: [string, string, number][] = [
    ["Milch", "fridge", 6],
    ["Joghurt", "fridge", 9],
    ["Butter", "fridge", 21],
    ["Gurke", "fridge", 4],
    ["Tomaten", "fridge", 5],
    ["Hackfleisch", "freezer", 60],
    ["Brot", "freezer", 45],
    ["Reis", "pantry", 300],
    ["Nudeln", "pantry", 320],
    ["Mehl", "pantry", 200],
    ["Honig", "pantry", 400],
    ["Bananen", "pantry", 3],
  ];
  await sendCommands(page, id, await Promise.all(foods.map((food) => add(...food))));
  await page.goto(`/h/${id}/inventory`);
  return now;
}

const row = (page: Page, name: string) =>
  page.getByRole("link", { name: new RegExp(`^${name}\\b`) });

test("a place in Inventory folds away, stays folded, and still answers a search", async ({
  page,
}) => {
  const now = await stockedPlaces(page);
  const shelf = page
    .getByRole("heading", { name: "Kühlschrank" })
    .getByRole("button", { name: "Kühlschrank · 5" });
  await expect(shelf).toHaveAttribute("aria-expanded", "true");

  await shelf.focus();
  await page.keyboard.press("Enter");
  await expect(shelf).toHaveAttribute("aria-expanded", "false");
  await expect(row(page, "Milch")).toBeHidden();
  await expect(row(page, "Reis")).toBeVisible();
  await shot(page, "inventory-place-folded");

  // Opening a food and coming back keeps it folded.
  await row(page, "Reis").click();
  await expect(page.getByRole("heading", { name: "Reis" })).toBeVisible();
  await page.goBack();
  await expect(shelf).toHaveAttribute("aria-expanded", "false");
  await page.reload();
  await expect(shelf).toHaveAttribute("aria-expanded", "false");

  await page.getByRole("searchbox").fill("Milch");
  await expect(row(page, "Milch")).toBeVisible();
  await page.getByRole("searchbox").clear();
  await expect(row(page, "Milch")).toBeHidden();

  // Choosing the place itself opens it too.
  const places = page.getByRole("group", { name: "Ort", exact: true });
  await places.getByRole("button", { name: "Kühlschrank · 5" }).click();
  await expect(row(page, "Milch")).toBeVisible();
  await places.getByRole("button", { name: /^Alle / }).click();
  await expect(shelf).toHaveAttribute("aria-expanded", "false");

  await shelf.focus();
  await page.keyboard.press("Space");
  await expect(shelf).toHaveAttribute("aria-expanded", "true");
  await expect(row(page, "Milch")).toBeVisible();

  // Days later the cucumber is past its date and the tomatoes are due: the folded place says so.
  await page.keyboard.press("Space");
  await expect(shelf).toHaveAccessibleName("Kühlschrank · 5");
  await page.clock.setFixedTime(new Date(`${day(5, now)}T12:00:00`));
  await page.reload();
  await expect(shelf).toHaveAccessibleName("Kühlschrank · 5 · 2 fällig");
  await shot(page, "inventory-folded-due");
  // Once only best-before dates have passed, there is something to check, not to eat today.
  await page.clock.setFixedTime(new Date(`${day(7, now)}T12:00:00`));
  await page.reload();
  await expect(shelf).toHaveAccessibleName("Kühlschrank · 5 · 3 prüfen");
  await shot(page, "inventory-folded-to-check");
  await shelf.click();
  await expect(shelf).toHaveAccessibleName("Kühlschrank · 5");
});

test("a place that folds has the same heading as any other group, in light and dark", async ({
  page,
}) => {
  await stockedPlaces(page);
  const heading = page.getByRole("heading", { name: "Kühlschrank" });
  const fold = heading.getByRole("button");
  /** How the words themselves are drawn, whatever element holds them. */
  const text = () =>
    heading.evaluate((el) => {
      const words = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
      const { color, fontSize, fontWeight } = getComputedStyle(words?.parentElement as Element);
      return { color, fontSize, fontWeight };
    });
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await expect(page.locator("html")).toHaveAttribute("data-app-theme", colorScheme);
    // What a search finds never folds, so the same place has a plain heading.
    await page.getByRole("searchbox").fill("Milch");
    await expect(fold).toBeHidden();
    const plain = await text();
    await page.getByRole("searchbox").clear();
    await expect(fold).toBeVisible();
    await expect.poll(text).toEqual(plain);
  }
});

test("Inventory's categories open on demand, and the chosen one stays in view and clears alone", async ({
  page,
}) => {
  await stockedPlaces(page);
  const toggle = page.getByRole("button", { name: "Nach Kategorie filtern" });
  const choices = page.getByRole("group", { name: "Kategorie", exact: true });
  const shelf = page.getByRole("heading", { name: "Kühlschrank" }).getByRole("button");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(choices).toBeHidden();
  await shot(page, "inventory-filters-collapsed");

  await shelf.click();
  await expect(row(page, "Milch")).toBeHidden();
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await shot(page, "inventory-filters-open");
  await choices.getByRole("button", { name: /^Milchprodukte/ }).click();

  // The choices make way for the food, also food in a folded place.
  await expect(choices).toBeHidden();
  await expect(toggle).toBeFocused();
  await expect(row(page, "Milch")).toBeVisible();
  await expect(row(page, "Reis")).toBeHidden();
  const active = page.getByRole("button", { name: /^Filter „Milchprodukte.*“ entfernen$/ });
  await expect(active).toBeVisible();
  await shot(page, "inventory-category-active");

  // Clearing the category leaves the chosen place alone.
  const place = page
    .getByRole("group", { name: "Ort", exact: true })
    .getByRole("button", { name: /^Kühlschrank/ });
  await place.click();
  await active.click();
  await expect(active).toBeHidden();
  await expect(place).toHaveAttribute("aria-pressed", "true");
  await expect(row(page, "Gurke")).toBeVisible();
});
