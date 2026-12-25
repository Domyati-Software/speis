import { expect, type Page, test } from "@playwright/test";
import { day, fakePush, foodId, fridge, sendCommands, signIn } from "./support";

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
  // The first days of a month, after one in which the household saved something.
  const [year = 0, month = 0] = day(0).split("-").map(Number);
  await page.clock.setFixedTime(new Date(year, month, 2, 12));
  await page.route(`**/api/households/${id}/stats*`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), rescued_cents_last_month: 2350 },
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
  await expectOnly("recap");
  await shot(page, "eat-soon-next-banner");

  // The next banner follows at once, also in a browser that does not let the page store that.
  await page.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException("Full", "QuotaExceededError");
    };
  });
  await banners.recap.click();
  await expectOnly("reminders");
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

/** A fridge, a pantry and a freezer with something in each. */
async function stockedPlaces(page: Page): Promise<string> {
  const id = await signIn(page);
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
    expires_on: day(days),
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
  return id;
}

const row = (page: Page, name: string) =>
  page.getByRole("link", { name: new RegExp(`^${name}\\b`) });

test("a place in Inventory folds away, stays folded, and still answers a search", async ({
  page,
}) => {
  await stockedPlaces(page);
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
  await page.clock.setFixedTime(new Date(`${day(5)}T12:00:00`));
  await page.reload();
  await expect(shelf).toHaveAccessibleName("Kühlschrank · 5 · 2 fällig");
  await shot(page, "inventory-folded-due");
  await shelf.click();
  await expect(shelf).toHaveAccessibleName("Kühlschrank · 5");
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
