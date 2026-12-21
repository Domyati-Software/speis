import { expect, type Page, test } from "@playwright/test";
import { day, fakePush, foodId, fridge, sendCommands, signIn } from "./support";

const WEEKDAYS = {
  de: ["So.", "Mo.", "Di.", "Mi.", "Do.", "Fr.", "Sa."],
  en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
};
const weekday = (offset: number, language: "de" | "en") =>
  WEEKDAYS[language][new Date(`${day(offset)}T00:00:00Z`).getUTCDay()] ?? "";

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

async function newHousehold(page: Page, english = false) {
  await fakePush(page, "default");
  const householdId = await signIn(page);
  const lots = await stock(page, householdId);
  if (english) {
    await page.request.put("/api/me", {
      headers: { origin: new URL(page.url()).origin },
      data: { locale: "en" },
    });
  }
  await page.reload();
  return { householdId, ...lots };
}

const offer = (page: Page) => page.getByRole("region", { name: "Erinnerungen" });

test("a new household books one check before its next shop and cancels it on Home", async ({
  page,
}) => {
  const { householdId, skyr, bread } = await newHousehold(page);
  const card = offer(page);
  const tick = card.getByRole("checkbox", {
    name: `Vor dem Einkauf einmal nach Skyr fragen? ${weekday(3, "de")}, 8 Uhr`,
  });
  await expect(tick).not.toBeChecked();
  await page.screenshot({ path: test.info().outputPath("offer-de.png") });

  await tick.check();

  await expect.poll(async () => (await check(page, householdId)).status).toBe("booked");
  await card.getByRole("group", { name: "Welches Lebensmittel" }).getByText("Brot").click();
  await card.getByRole("group", { name: "Welcher Tag" }).getByText(weekday(5, "de")).click();
  await expect
    .poll(async () => {
      const booked = await check(page, householdId);
      return [booked.lot, booked.day, booked.time];
    })
    .toEqual([bread, day(5), "08:00"]);
  await expect(card.getByRole("checkbox", { name: /nach Brot fragen/ })).toBeChecked();
  await page.screenshot({ path: test.info().outputPath("booked-de.png") });

  await page.reload();
  await expect(card).toContainText(`Check vor dem Einkauf: Brot, ${weekday(5, "de")}, 8 Uhr`);
  await card.getByRole("button", { name: "Check absagen" }).click();
  await expect.poll(async () => (await check(page, householdId)).status).toBe("none");
  await expect(card).not.toContainText("Check");
  expect(skyr.food_id).not.toBe(bread.food_id);
});

test("the check speaks English to an English account", async ({ page }) => {
  await newHousehold(page, true);
  const card = page.getByRole("region", { name: "Reminders" });
  await expect(
    card.getByRole("checkbox", {
      name: `Check Skyr once before shopping? ${weekday(3, "en")} at 8 AM.`,
    }),
  ).not.toBeChecked();
  await page.screenshot({ path: test.info().outputPath("offer-en.png") });
});

test("the household's reminder settings show the booking and pause every reminder", async ({
  page,
}) => {
  const { householdId, skyr } = await newHousehold(page);
  await offer(page)
    .getByRole("checkbox", { name: /nach Skyr fragen/ })
    .check();
  await expect.poll(async () => (await check(page, householdId)).lot).toEqual(skyr);

  await page.goto(`/h/${householdId}/settings/reminder`);
  await expect(
    page.getByText(`Check vor dem Einkauf: Skyr, ${weekday(3, "de")}, 8 Uhr`),
  ).toBeVisible();
  await page.getByRole("button", { name: "2 Wochen Pause" }).click();
  const until = new Intl.DateTimeFormat("de", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(`${day(13)}T00:00:00Z`));
  await expect(page.getByText(`Pausiert bis ${until}`)).toBeVisible();
  expect((await api(page, "/api/me")).reminders_paused_until).toBe(day(13));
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

test("gone puts the food on the list only when it goes there, and undo takes both back", async ({
  page,
}) => {
  const { householdId, skyr } = await newHousehold(page);
  await land(page, householdId, skyr);
  const stockNow = () => api(page, `/api/households/${householdId}/stock`);

  await page.getByRole("button", { name: "Weg" }).click();

  await expect(page.getByText("Skyr steht auf der Liste", { exact: true })).toBeVisible();
  const listed = await stockNow();
  expect(listed.shopping.map((e: { food_id: string }) => e.food_id)).toEqual([skyr.food_id]);
  expect(listed.lots.map((l: { food_id: string }) => l.food_id)).not.toContain(skyr.food_id);
  await page.screenshot({ path: test.info().outputPath("gone-listed-de.png") });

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

test("the landing speaks English", async ({ page }) => {
  const { householdId, skyr } = await newHousehold(page, true);
  await land(page, householdId, skyr);
  await expect(page.getByRole("heading", { name: "Any Skyr left?" })).toBeVisible();
  for (const name of ["Still here", "Less", "Gone", "Skip"]) {
    await expect(page.getByRole("button", { name })).toBeVisible();
  }
  await page.getByRole("button", { name: "Gone" }).click();
  await expect(page.getByText("Skyr is on the list", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("gone-listed-en.png") });
});
