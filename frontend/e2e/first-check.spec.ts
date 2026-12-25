import { devices, expect, type Page, test } from "@playwright/test";
import { day, fakePush, foodId, fridge, sendCommands, signIn, signUp, skipDemo } from "./support";

// The API schedules checks and pauses in the new household’s zone, even on UTC runners.
const householdDay = (offset: number) => day(offset, "Europe/Berlin");

const WEEKDAYS = {
  de: ["So.", "Mo.", "Di.", "Mi.", "Do.", "Fr.", "Sa."],
  en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
};
const weekday = (date: string, language: "de" | "en") =>
  WEEKDAYS[language][new Date(`${date}T00:00:00Z`).getUTCDay()] ?? "";

const api = async (page: Page, path: string) => (await page.request.get(path)).json();
const check = (page: Page, householdId: string) =>
  api(page, `/api/households/${householdId}/first-check`);

type Lot = { food_id: string; location_id: string; expires_on: string; variant: null };

/** Skyr for three weeks and bread for a month in the fridge: nothing expires within a week. */
async function stock(page: Page, householdId: string): Promise<{ skyr: Lot; bread: Lot }> {
  const location = await fridge(page, householdId);
  const lot = async (name: string, days: number): Promise<Lot> => ({
    food_id: await foodId(page, householdId, name),
    location_id: location,
    expires_on: day(days),
    variant: null,
  });
  const skyr = await lot("Skyr", 20);
  const bread = await lot("Brot", 25);
  await sendCommands(
    page,
    householdId,
    [skyr, bread].map((key) => ({ type: "add", ...key, date_kind: "best_before", units: 1 })),
  );
  return { skyr, bread };
}

async function newHousehold(page: Page, english = false, name?: string) {
  await fakePush(page, "default");
  const earliest = householdDay(0);
  const householdId = await signIn(page, name);
  const latest = householdDay(0);
  const lots = await stock(page, householdId);
  // The days on offer count from the day the person joined, also after midnight.
  const [first] = (await check(page, householdId)).options.days;
  const joined = Temporal.PlainDate.from(first).subtract({ days: 3 });
  expect([earliest, latest]).toContain(joined.toString());
  const joinedPlus = (days: number) => joined.add({ days }).toString();
  if (english) {
    await page.request.put("/api/me", {
      headers: { origin: new URL(page.url()).origin },
      data: { locale: "en" },
    });
  }
  await page.reload();
  return { householdId, joinedPlus, ...lots };
}

const offer = (page: Page) => page.getByRole("region", { name: "Erinnerungen" });

/** Ticks the check in the reminder card and turns reminders on, which books it. */
async function bookFromCard(page: Page, householdId: string, name: RegExp | string) {
  const card = offer(page);
  await card.getByRole("checkbox", { name }).check();
  await expect(card.getByText("Gebucht, sobald Erinnerungen an sind.")).toBeVisible();
  // Nothing is booked before reminders can reach this person.
  expect((await check(page, householdId)).status).toBe("offered");
  await card.getByRole("button", { name: "Erinnerungen einschalten" }).click();
  await expect.poll(async () => (await check(page, householdId)).status).toBe("booked");
}

test("a new household books one check before its next shop and cancels it on Home", async ({
  page,
}) => {
  const { householdId, joinedPlus, skyr, bread } = await newHousehold(page);
  const card = offer(page);
  const tick = card.getByRole("checkbox", {
    name: `Vor dem Einkauf einmal nach Skyr fragen? ${weekday(joinedPlus(3), "de")}, 8 Uhr`,
  });
  await expect(tick).not.toBeChecked();
  await page.screenshot({ path: test.info().outputPath("offer-de.png") });

  await card.getByRole("checkbox", { name: /nach Skyr fragen/ }).check();
  await page.screenshot({ path: test.info().outputPath("waiting-de.png") });
  await card.getByRole("checkbox", { name: /nach Skyr fragen/ }).uncheck();
  await bookFromCard(page, householdId, /nach Skyr fragen/);
  await card.getByRole("group", { name: "Welches Lebensmittel" }).getByText("Brot").click();
  await card
    .getByRole("group", { name: "Welcher Tag" })
    .getByText(weekday(joinedPlus(5), "de"))
    .click();
  await expect
    .poll(async () => {
      return (await check(page, householdId)).booking;
    })
    .toEqual({ lot: bread, day: joinedPlus(5), time: "08:00" });
  await expect(card.getByRole("checkbox", { name: /nach Brot fragen/ })).toBeChecked();
  await page.screenshot({ path: test.info().outputPath("booked-de.png") });

  // Back on Home, reminders are on: the check takes the card's place and can still change.
  await page.reload();
  const home = page.getByRole("region", { name: "Check vor dem Einkauf" });
  const booked = home.getByRole("checkbox", {
    name: `Vor dem Einkauf einmal nach Brot fragen? ${weekday(joinedPlus(5), "de")}, 8 Uhr`,
  });
  await expect(booked).toBeChecked();
  await booked.uncheck();
  await expect.poll(async () => (await check(page, householdId)).status).toBe("none");
  // Unticked on this visit, it stays to tick again.
  await expect(booked).not.toBeChecked();
  expect(skyr.food_id).not.toBe(bread.food_id);
});

test("the household's reminder settings show the booking and pause every reminder", async ({
  page,
}) => {
  const { householdId, joinedPlus, skyr } = await newHousehold(page);
  await bookFromCard(page, householdId, /nach Skyr fragen/);
  expect((await check(page, householdId)).booking.lot).toEqual(skyr);

  await page.goto(`/h/${householdId}/settings/reminder`);
  await expect(
    page.getByText(`Check vor dem Einkauf: Skyr, ${weekday(joinedPlus(3), "de")}, 8 Uhr`),
  ).toBeVisible();
  const earliest = householdDay(13);
  await page.getByRole("button", { name: "2 Wochen Pause" }).click();
  await expect(page.getByText(/^Pausiert bis /)).toBeVisible();
  const paused = (await api(page, "/api/me")).reminders_paused_until;
  expect([earliest, householdDay(13)]).toContain(paused);
  const until = new Intl.DateTimeFormat("de", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(`${paused}T00:00:00Z`));
  await expect(page.getByText(`Pausiert bis ${until}`)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("paused-de.png") });

  await page.getByRole("button", { name: "Check absagen" }).click();
  await expect.poll(async () => (await check(page, householdId)).status).toBe("none");
  await page.getByRole("button", { name: "Fortsetzen" }).click();
  await expect(page.getByRole("button", { name: "2 Wochen Pause" })).toBeVisible();
  expect((await api(page, "/api/me")).reminders_paused_until).toBeNull();

  await page.request.put("/api/me", {
    headers: { origin: new URL(page.url()).origin },
    data: { locale: "en", pause_reminders: true },
  });
  await page.reload();
  await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();
  await expect(page.getByText(/^Paused until/)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("paused-en.png") });
});

/**
 * Opens the check as its push would. Sending it needs the reminder loop's clock, which pytest
 * covers, so the server's answer for this one booking stands in for it here.
 */
async function land(page: Page, householdId: string, lot: Lot): Promise<string[]> {
  const opened: string[] = [];
  await page.route("**/first-check/landed", async (route) => {
    opened.push(route.request().postDataJSON().nudge_id);
    await route.fulfill({ json: { lot } });
  });
  await page.goto(`/h/${householdId}/check-one?nudge=nudge-1`);
  return opened;
}

test("still here confirms the one lot the check asks about", async ({ page }) => {
  const { householdId, skyr } = await newHousehold(page);
  const opened = await land(page, householdId, skyr);

  await expect(page.getByRole("heading", { name: "Noch Skyr da?" })).toBeVisible();
  expect(opened).toEqual(["nudge-1"]);
  await page.screenshot({ path: test.info().outputPath("landing-de.png") });
  await page.getByRole("button", { name: "Noch da" }).click();

  await expect(page.getByText("Danke! Skyr ist noch da.", { exact: true })).toBeVisible();
  await expect
    .poll(async () => (await api(page, `/api/households/${householdId}/stock`)).shopping)
    .toEqual([]);
});

test("gone removes stock without restocking and undo brings it back", async ({ page }) => {
  const { householdId, skyr } = await newHousehold(page);
  await land(page, householdId, skyr);
  const stockNow = () => api(page, `/api/households/${householdId}/stock`);

  await page.getByRole("button", { name: "Weg" }).click();

  await expect(page.getByText("Skyr ist weg.", { exact: true })).toBeVisible();
  await expect
    .poll(async () => {
      const stock = await stockNow();
      return [stock.shopping.length, stock.lots.some((lot: Lot) => lot.food_id === skyr.food_id)];
    })
    .toEqual([0, false]);
  await page.screenshot({ path: test.info().outputPath("gone-de.png") });

  await page.getByRole("button", { name: "Rückgängig" }).click();

  await expect(page.getByRole("heading", { name: "Noch Skyr da?" })).toBeVisible();
  await expect
    .poll(async () => {
      const back = await stockNow();
      return [back.shopping.length, back.lots.some((l: Lot) => l.food_id === skyr.food_id)];
    })
    .toEqual([0, true]);

  // With Skyr already on the list, gone says only that it is gone.
  await sendCommands(page, householdId, [{ type: "shopping_add", food_id: skyr.food_id }]);
  await page.reload();
  await page.getByRole("button", { name: "Weg" }).click();
  await expect(page.getByText("Skyr ist weg.", { exact: true })).toBeVisible();
});

test("the check and its landing speak English to an English account", async ({ page }) => {
  const { householdId, joinedPlus, skyr } = await newHousehold(page, true);
  await expect(
    page.getByRole("region", { name: "Reminders" }).getByRole("checkbox", {
      name: `Check Skyr once before shopping? ${weekday(joinedPlus(3), "en")} at 8 AM.`,
    }),
  ).not.toBeChecked();
  await page.screenshot({ path: test.info().outputPath("offer-en.png") });

  await land(page, householdId, skyr);
  await expect(page.getByRole("heading", { name: "Any Skyr left?" })).toBeVisible();
  for (const name of ["Still here", "Less", "Gone", "Skip"]) {
    await expect(page.getByRole("button", { name })).toBeVisible();
  }
  await page.getByRole("button", { name: "Gone" }).click();
  await expect(page.getByText("Skyr is gone.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("gone-en.png") });
});

test("unticking before reminders are on books nothing", async ({ page }) => {
  const { householdId } = await newHousehold(page);
  const card = offer(page);
  const tick = card.getByRole("checkbox", { name: /nach Skyr fragen/ });
  await tick.check();
  await tick.uncheck();
  await expect(card.getByText("Gebucht, sobald Erinnerungen an sind.")).toBeHidden();

  await card.getByRole("button", { name: "Erinnerungen einschalten" }).click();
  await expect(card).toContainText(/Erinnerungen um .* sind an/);
  expect((await check(page, householdId)).status).toBe("offered");
});

test("the check's push still opens its lot after signing in again", async ({ page }) => {
  const name = `E2E ${crypto.randomUUID().slice(0, 8)}`;
  const { householdId, skyr } = await newHousehold(page, false, name);
  await page.context().clearCookies();

  const opened = await land(page, householdId, skyr);
  await expect(page).toHaveURL(/\/login\?redirect=.*nudge%3Dnudge-1/);
  await page.getByLabel("Dein Name").fill(name);
  await page.getByRole("button", { name: "Dev-Anmeldung" }).click();

  await expect(page).toHaveURL(`/h/${householdId}/check-one?nudge=nudge-1`);
  await expect(page.getByRole("heading", { name: "Noch Skyr da?" })).toBeVisible();
  expect(opened).toEqual(["nudge-1"]);
});

test("a nearly empty last pack offers still here and gone, not less", async ({ page }) => {
  const { householdId, skyr } = await newHousehold(page);
  await sendCommands(page, householdId, [{ type: "set_level", lot: skyr, level: "low" }]);
  await land(page, householdId, skyr);

  await expect(page.getByRole("button", { name: "Noch da" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Weg" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Weniger" })).toBeHidden();
});

test("Safari on an iPhone shows the way to the Home Screen and offers no check", async ({
  browser,
}) => {
  const phone = await browser.newContext({ ...devices["iPhone 13"], locale: "de-DE" });
  const page = await phone.newPage();
  await signUp(page);
  await skipDemo(page);
  await page.getByRole("button", { name: "Später, im Browser weiter" }).click();
  await page.getByRole("button", { name: "Haushalt erstellen" }).click();
  await page.getByRole("button", { name: "Überspringen" }).click();
  await expect(page).toHaveURL(/\/h\/[0-9a-f-]+$/);
  const householdId = new URL(page.url()).pathname.split("/")[2] as string;
  await stock(page, householdId);
  await page.reload();

  const card = offer(page);
  await expect(card).toContainText("Auf dem iPhone kommen Erinnerungen nur vom Home-Bildschirm");
  await expect(card.getByText("Tippe auf Teilen")).toBeVisible();
  await expect(card.getByRole("button", { name: "Erinnerungen einschalten" })).toBeHidden();
  // The server offers it, but a tick here could never be booked.
  expect((await check(page, householdId)).status).toBe("offered");
  await expect(card.getByRole("checkbox")).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("iphone-de.png") });
  await phone.close();
});

test("a booking whose time left the reminder times asks for a new one", async ({ page }) => {
  const { householdId } = await newHousehold(page);
  await bookFromCard(page, householdId, /nach Skyr fragen/);
  await page.request.put("/api/me", {
    headers: { origin: new URL(page.url()).origin },
    data: { digest_times: ["12:00"] },
  });
  await page.reload();

  const home = page.getByRole("region", { name: "Check vor dem Einkauf" });
  await expect(home).toContainText("Um 08:00 gibt es keine Erinnerung mehr.");
  await page.screenshot({ path: test.info().outputPath("stale-de.png") });
  await home.getByRole("group", { name: "Welche Uhrzeit" }).getByText("12:00").click();

  await expect.poll(async () => (await check(page, householdId)).booking.time).toBe("12:00");
  await expect(home).not.toContainText("keine Erinnerung mehr");
  await expect(home.getByRole("checkbox", { name: /nach Skyr fragen\? .*, 12 Uhr/ })).toBeChecked();
});
