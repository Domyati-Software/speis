import {
  type Browser,
  expect,
  type Locator,
  type Page,
  type Request,
  test,
} from "@playwright/test";
import { errorsFrom } from "./settingsSupport";
import {
  chooseLanguage,
  day,
  daysAgo,
  boxOf as exactBoxOf,
  foodId,
  forward,
  fridge,
  middleOf,
  receiptPdf,
  sendCommands,
  signIn,
} from "./support";
import { stopToasts } from "./toastSupport";

const CREAM = receiptPdf("SCHLAGSAHNE         0,99 B");
const CREAM_AND_BUTTER = receiptPdf("SCHLAGSAHNE         0,99 B\nBUTTER              1,99 B");

/** Cream opened last week, and a milk nobody has looked at for three weeks. */
async function lastWeeksFridge(page: Page, householdId: string, withButter = false) {
  const location_id = await fridge(page, householdId);
  const cream = {
    food_id: await foodId(page, householdId, "Sahne"),
    location_id,
    expires_on: null,
  };
  const milk = { ...cream, food_id: await foodId(page, householdId, "Milch") };
  const commands = [
    { type: "add", occurred_at: daysAgo(6), ...cream, date_kind: "best_before", units: 1 },
    { type: "open", occurred_at: daysAgo(5), lot: cream },
    { type: "add", occurred_at: daysAgo(20), ...milk, date_kind: "best_before", units: 1 },
  ];
  if (withButter) {
    const butter = { ...cream, food_id: await foodId(page, householdId, "Butter") };
    commands.push(
      { type: "add", occurred_at: daysAgo(7), ...butter, date_kind: "best_before", units: 1 },
      { type: "open", occurred_at: daysAgo(6), lot: butter },
    );
  }
  await sendCommands(page, householdId, commands);
}

/** A browser that receives this person's pushes, as far as the server knows. */
async function phoneSignedUp(page: Page) {
  const response = await page.request.put("/api/me/push-subscriptions", {
    headers: { origin: new URL(page.url()).origin },
    data: {
      endpoint: `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`,
      keys: { p256dh: "p", auth: "a" },
    },
  });
  expect(response.ok()).toBe(true);
  await page.reload();
}

async function addReceipt(page: Page, pdf = CREAM, count = 1) {
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await page.getByLabel("Kassenbon einlesen").setInputFiles({
    name: "ebon.pdf",
    mimeType: "application/pdf",
    buffer: pdf,
  });
  await page
    .getByRole("region", { name: "Kassenbon" })
    .getByRole("button", { name: `${count} hinzufügen` })
    .click();
}

/** A household whose mailed receipts go into the stock on their own, on a clock the test can move. */
async function signInWithAutomaticReceipts(page: Page) {
  const householdId = await signIn(page);
  await page.clock.install();
  await page.goto(`/h/${householdId}/settings/receipt-mail`);
  const toggle = page.getByRole("switch", { name: "Bekannte eBons automatisch hinzufügen" });
  await toggle.press("Space");
  await expect(toggle).toBeChecked();
  return householdId;
}

/** Where a control stands, in whole pixels. */
async function boxOf(control: Locator) {
  await expect(control).toBeVisible();
  const box = await control.boundingBox();
  if (!box) throw new Error("The control is not on screen");
  return { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width) };
}

/** Both reminders take a whole row each, as wide as the check above them. */
async function expectWholeRows(check: Locator, quick: Locator, pick: Locator) {
  const whole = await boxOf(check);
  const first = await boxOf(quick);
  const second = await boxOf(pick);
  expect(first).toEqual({ ...whole, y: first.y });
  expect(second).toEqual({ ...whole, y: second.y });
  expect(second.y).toBeGreaterThan(first.y);
}

const card = (page: Page) => page.getByRole("region", { name: "Nach dem Einkauf" });

test("steps through questions one at a time and books a quick reminder", async ({ page }) => {
  const householdId = await signIn(page);
  await lastWeeksFridge(page, householdId, true);
  await phoneSignedUp(page);
  await addReceipt(page, CREAM_AND_BUTTER, 2);

  await expect(card(page).getByText("1 / 2")).toBeVisible();
  const questions = card(page).locator("fieldset");
  await expect(questions).toHaveCount(1);
  // The question leads with the picture of the food it is about.
  await expect(questions.locator("[data-tile] svg")).toBeVisible();

  await questions.getByRole("button", { name: "Aufgebraucht" }).click();
  await expect(card(page).getByText("1 / 2")).toBeHidden();
  await expect(questions).toHaveCount(1);
  await questions.getByRole("button", { name: "Noch da" }).click();
  await expect(questions).toHaveCount(0);

  await card(page).getByRole("button", { name: "In 1 Std. erinnern" }).click();
  await expect(
    card(page).getByText(/^Check-Erinnerung (?:um \d\d:\d\d|· .+, \d\d:\d\d)$/),
  ).toBeVisible();
  await expect(card(page).getByRole("button", { name: "In 1 Std. erinnern" })).toBeHidden();

  // The booking is the server's: it is still there after a reload, and can be cancelled.
  await page.reload();
  await card(page).getByRole("button", { name: "Absagen" }).click();
  await expect(card(page)).toBeHidden();
});

test("the answers to the next question are free at once, and undo stays put, 320 px", async ({
  page,
}) => {
  await stopToasts(page);
  await page.setViewportSize({ width: 320, height: 568 });
  const householdId = await signIn(page);
  await lastWeeksFridge(page, householdId, true);
  await page.reload();
  await addReceipt(page, CREAM_AND_BUTTER, 2);
  const question = card(page).locator("fieldset");
  const undo = page.getByRole("button", { name: "Rückgängig" });
  const message = page.getByRole("status").filter({ has: undo });
  await expect(question).toContainText("Butter");
  await page.getByRole("button", { name: "Meldung schließen" }).tap();
  await question.getByRole("button", { name: "Noch da" }).tap();
  await expect(question).toContainText("Sahne");
  await expect(message).toContainText("Butter");
  const place = await exactBoxOf(undo);
  const top = (await exactBoxOf(message)).y;
  for (const name of ["Noch da", "Aufgebraucht", "Weggeworfen"]) {
    const { y, height } = await exactBoxOf(question.getByRole("button", { name }));
    expect(y).toBeGreaterThanOrEqual(0);
    expect(y + height).toBeLessThanOrEqual(top);
  }
  // Where the answer stands now, without the scrolling that a tap by name would do first.
  const thrown = middleOf(await exactBoxOf(question.getByRole("button", { name: "Weggeworfen" })));
  await page.touchscreen.tap(thrown.x, thrown.y);
  await expect(message).toContainText("Sahne");
  await expect(question).toHaveCount(0);
  expect(await exactBoxOf(undo)).toEqual(place);
});

test("books a custom time via the sheet even when weekly fridge checks are muted", async ({
  page,
}) => {
  const householdId = await signIn(page);
  await lastWeeksFridge(page, householdId);
  await phoneSignedUp(page);

  // Turn off automatic weekly fridge checks — one-shot reminders still work.
  const muted = await page.request.patch(`/api/households/${householdId}/membership`, {
    headers: { origin: new URL(page.url()).origin },
    data: { notify_check: false },
  });
  expect(muted.ok()).toBe(true);
  await page.reload();

  await addReceipt(page);
  await card(page).getByRole("button", { name: "Zeit wählen" }).click();

  const sheet = page.getByRole("dialog", { name: "Erinnerung wählen" });
  await expect(sheet).toBeVisible();
  const target = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  const localValue = `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}T09:15`;
  await sheet.getByLabel("Datum und Uhrzeit").fill(localValue);
  await sheet.getByRole("button", { name: "Erinnerung setzen" }).click();

  await expect(sheet).toBeHidden();
  await expect(card(page).getByText(/^Check-Erinnerung · .+, 09:15$/)).toBeVisible();
});

test("settings control quick delay preset and can hide the after-shop card", async ({ page }) => {
  const householdId = await signIn(page);
  await lastWeeksFridge(page, householdId);
  await phoneSignedUp(page);

  await page.goto(`/h/${householdId}/settings/reminder`);
  await page.getByRole("button", { name: "2 Std." }).click();
  await expect(page.getByRole("button", { name: "2 Std." })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await page.goto(`/h/${householdId}`);
  await addReceipt(page);
  await expect(card(page).getByRole("button", { name: "In 2 Std. erinnern" })).toBeVisible();

  await page.goto(`/h/${householdId}/settings/reminder`);
  await page.getByText("Nach dem Einkauf", { exact: true }).click();
  await expect(page.getByRole("switch", { name: /Nach dem Einkauf/ })).not.toBeChecked();

  await page.goto(`/h/${householdId}`);
  await addReceipt(page, receiptPdf("BUTTER              1,99 B"));
  await expect(card(page)).toBeHidden();
});

test("the check and the reminders stand in even rows on a phone", async ({ page }) => {
  const householdId = await signIn(page);
  await lastWeeksFridge(page, householdId);
  await phoneSignedUp(page);
  await addReceipt(page);

  const check = card(page).getByRole("link", { name: "Jetzt prüfen" });
  const pick = card(page).getByRole("button", { name: "Zeit wählen" });
  const quick = await boxOf(card(page).getByRole("button", { name: "In 1 Std. erinnern" }));
  const row = await boxOf(check);
  const half = await boxOf(pick);
  expect(half.y).toBe(quick.y);
  expect(Math.abs(half.width - quick.width)).toBeLessThanOrEqual(1);
  expect(quick.x).toBe(row.x);
  expect(Math.abs(half.x + half.width - (row.x + row.width))).toBeLessThanOrEqual(1);

  // The longest delay does not fit in half the card, so each reminder takes a whole row.
  const saved = await page.request.patch(`/api/households/${householdId}/membership`, {
    headers: { origin: new URL(page.url()).origin },
    data: { check_reminder_delay_minutes: 1439 },
  });
  expect(saved.ok()).toBe(true);
  await page.reload();
  await addReceipt(page, receiptPdf("BUTTER              1,99 B"));

  await expectWholeRows(
    check,
    card(page).getByRole("button", { name: "In 23 Std. 59 Min. erinnern" }),
    pick,
  );

  // The English label is shorter, yet still wider than half the card.
  await page.getByRole("link", { name: "Einstellungen" }).click();
  await chooseLanguage(page, "English");
  const english = page.getByRole("region", { name: "After your shop" });
  await expectWholeRows(
    english.getByRole("link", { name: "Check now" }),
    english.getByRole("button", { name: "Remind in 23 hr 59 min" }),
    english.getByRole("button", { name: "Pick time" }),
  );
});

test("without a phone signed up, the card offers the check but no reminder", async ({ page }) => {
  const householdId = await signIn(page);
  await lastWeeksFridge(page, householdId);
  await addReceipt(page);

  await expect(card(page).getByRole("link", { name: "Jetzt prüfen" })).toBeVisible();
  await expect(card(page).getByRole("button", { name: "In 1 Std. erinnern" })).toBeHidden();
  // Home offers the same check on its own only once the card is closed.
  const notice = page.getByRole("link", { name: /^Kühlschrank-Check · / });
  await expect(page.getByRole("heading", { name: "Bald essen" })).toBeVisible();
  await expect(notice).toBeHidden();

  await card(page).getByRole("button", { name: "Schließen" }).click();
  await expect(card(page)).toBeHidden();
  await expect(notice).toBeVisible();
});

test("the card stands under the household's name on Home, in the first column on a desk", async ({
  page,
}) => {
  const householdId = await signIn(page);
  await lastWeeksFridge(page, householdId);
  await addReceipt(page);
  const name = page.getByRole("heading", { level: 1 });
  const food = page.getByRole("heading", { name: "Bald essen" });

  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(card(page)).toHaveCount(1);
    await expect
      .poll(async () => (await boxOf(card(page))).y)
      .toBeGreaterThan((await boxOf(name)).y);
    const own = await boxOf(card(page));
    const below = await boxOf(food);
    expect(below.y).toBeGreaterThan(own.y);
    // One column: Eat soon starts inside the card's left edge, not beside the card.
    expect(below.x - own.x).toBeGreaterThanOrEqual(0);
    expect(below.x - own.x).toBeLessThan(32);
  }

  // Another tab still shows it once, so an open question is not lost on the way.
  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  await expect(page).toHaveURL(/\/inventory/);
  await expect(card(page)).toHaveCount(1);
});

test("the count of questions is the same on every tab, and a new receipt starts a new one", async ({
  page,
}) => {
  const householdId = await signIn(page);
  await lastWeeksFridge(page, householdId, true);
  const milk = {
    food_id: await foodId(page, householdId, "Milch"),
    location_id: await fridge(page, householdId),
    expires_on: day(1),
  };
  await sendCommands(page, householdId, [
    { type: "link_receipt_text", text: "MILCH", food_id: milk.food_id },
    { type: "link_receipt_text", text: "BROT", food_id: await foodId(page, householdId, "Brot") },
    { type: "add", occurred_at: daysAgo(6), ...milk, date_kind: "best_before", units: 1 },
    { type: "open", occurred_at: daysAgo(5), lot: milk },
  ]);
  await page.reload();
  await addReceipt(
    page,
    receiptPdf(
      "MILCH               1,89 B\nBUTTER              1,99 B\nSCHLAGSAHNE         0,99 B",
    ),
    3,
  );
  await expect(card(page).getByText("1 / 3", { exact: true })).toBeVisible();
  await card(page).getByRole("button", { name: "Noch da" }).click();
  await expect(card(page).getByText("2 / 3", { exact: true })).toBeVisible();
  // Undo brings the question back, and the count with it.
  await expect(page.getByText(/ ist noch da$/)).toBeVisible();
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(card(page).getByText("1 / 3", { exact: true })).toBeVisible();
  await card(page).getByRole("button", { name: "Noch da" }).click();
  await expect(card(page).getByText("2 / 3", { exact: true })).toBeVisible();

  const question = await card(page).locator("legend").textContent();

  const home = await page.getByRole("heading", { level: 1 }).textContent();
  for (const [tab, title] of [
    ["Vorrat", "Vorrat"],
    ["Rezepte", "Rezepte"],
    ["Einkaufen", "Einkaufen"],
    ["Zuhause", home],
  ] as const) {
    await page.getByRole("link", { name: tab, exact: true }).click();
    // The page before this one, and its card, are gone once the new title is there.
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(title ?? "");
    await expect(card(page).locator("legend")).toHaveText(question ?? "");
    await expect(card(page).getByText("2 / 3", { exact: true })).toBeVisible();
  }

  await addReceipt(page, receiptPdf("BROT                2,09 B"));
  await expect(card(page).getByText("1 / 2", { exact: true })).toBeVisible();
});

/** Foods opened last week, each with the receipt line that buys it again. */
async function openedLastWeek(page: Page, householdId: string, foods: Record<string, string>) {
  const location_id = await fridge(page, householdId);
  const lots = [];
  for (const [text, name] of Object.entries(foods)) {
    const lot = { food_id: await foodId(page, householdId, name), location_id, expires_on: day(1) };
    lots.push(lot);
    await sendCommands(page, householdId, [
      { type: "link_receipt_text", text, food_id: lot.food_id },
      { type: "add", occurred_at: daysAgo(6), ...lot, date_kind: "best_before", units: 1 },
      { type: "open", occurred_at: daysAgo(5), lot },
    ]);
  }
  return lots;
}

test("a question settled from its row on Home leaves the count, and the one on screen keeps its number", async ({
  page,
}) => {
  const householdId = await signIn(page);
  await openedLastWeek(page, householdId, { MILCH: "Milch", BUTTER: "Butter", SAHNE: "Sahne" });
  await page.reload();
  await addReceipt(
    page,
    receiptPdf(
      "MILCH               1,89 B\nBUTTER              1,99 B\nSAHNE               0,99 B",
    ),
    3,
  );
  await expect(card(page).getByText("1 / 3", { exact: true })).toBeVisible();
  const question = await card(page).locator("legend").textContent();
  const other = question?.includes("Butter") ? "Sahne" : "Butter";

  await page
    .getByRole("button", { name: `Aufessen · ${other}` })
    .first()
    .click();

  await expect(card(page).getByText("1 / 2", { exact: true })).toBeVisible();
  await expect(card(page).locator("legend")).toHaveText(question ?? "");
});

/**
 * Follows the page's requests from here on. The function it returns waits until the page's next
 * change is saved, the stock was read after that, and no request is still under way.
 */
function untilSaved(page: Page) {
  const open = new Set<Request>();
  const after = new Set<Request>();
  let saved = false;
  let current = false;
  let last = Date.now();
  const path = (request: Request) => new URL(request.url()).pathname;
  const began = (request: Request) => {
    if (!path(request).startsWith("/api/")) return;
    last = Date.now();
    open.add(request);
    if (saved && path(request).endsWith("/stock")) after.add(request);
  };
  const ended = (request: Request) => {
    if (!open.delete(request)) return;
    last = Date.now();
    if (path(request).endsWith("/commands")) saved = true;
    if (after.has(request)) current = true;
  };
  page.on("request", began);
  page.on("requestfinished", ended);
  page.on("requestfailed", ended);
  return async () => {
    await expect
      .poll(() => current && open.size === 0 && Date.now() - last > 500, { timeout: 20_000 })
      .toBe(true);
    page.off("request", began);
    page.off("requestfinished", ended);
    page.off("requestfailed", ended);
  };
}

/** The same person's second device, open on Home. */
async function secondDevice(browser: Browser, page: Page, householdId: string) {
  const device = await browser.newContext({
    locale: "de-DE",
    storageState: await page.context().storageState(),
  });
  const second = await device.newPage();
  await second.goto(`/h/${householdId}`);
  return second;
}

// The last line is asked about first: milk, butter, cream.
const THREE = receiptPdf(
  "SAHNE               0,99 B\nBUTTER              1,99 B\nMILCH               1,89 B",
);
const STOCK_CHANGED = "Der Vorrat oder die Liste hat sich geändert.";

test("an answer whose undo the server refuses still counts", async ({ page, browser }) => {
  const householdId = await signIn(page);
  const [milk] = await openedLastWeek(page, householdId, {
    MILCH: "Milch",
    BUTTER: "Butter",
    SAHNE: "Sahne",
  });
  await page.reload();
  const second = await secondDevice(browser, page, householdId);
  const added = untilSaved(page);
  await addReceipt(page, THREE, 3);
  await added();
  await expect(card(page).getByRole("group", { name: /^Noch Milch vom / })).toBeVisible();
  await expect(card(page).getByText("1 / 3", { exact: true })).toBeVisible();

  const answered = untilSaved(page);
  await card(page).getByRole("button", { name: "Noch da" }).click();
  // The focus keeps the message on screen for as long as it takes.
  const undo = page.getByRole("button", { name: "Rückgängig" });
  await undo.focus();
  await answered();
  await expect(card(page).getByText("2 / 3", { exact: true })).toBeVisible();

  await sendCommands(second, householdId, [
    { type: "add", ...milk, date_kind: "best_before", units: 1 },
  ]);
  const errors = await errorsFrom(page);
  const refused = untilSaved(page);
  await undo.click();

  await expect(page.getByText(STOCK_CHANGED)).toBeVisible();
  await refused();
  await expect(card(page).getByRole("group", { name: /^Noch Butter vom / })).toBeVisible();
  await expect(card(page).getByText("2 / 3", { exact: true })).toBeVisible();
  expect(await errors()).toEqual([expect.stringContaining(STOCK_CHANGED)]);
  await second.context().close();
});

test("an answer the server refuses does not count", async ({ page, browser }) => {
  const householdId = await signIn(page);
  const [milk] = await openedLastWeek(page, householdId, {
    MILCH: "Milch",
    BUTTER: "Butter",
    SAHNE: "Sahne",
  });
  // With this many, "used up" names the count it saw, so the server refuses an outdated one.
  await sendCommands(page, householdId, [
    { type: "add", occurred_at: daysAgo(6), ...milk, date_kind: "best_before", units: 999 },
  ]);
  await page.reload();
  const second = await secondDevice(browser, page, householdId);
  const added = untilSaved(page);
  await addReceipt(page, THREE, 3);
  await added();
  await expect(card(page).getByRole("group", { name: /^Noch Milch vom / })).toBeVisible();
  await expect(card(page).getByText("1 / 3", { exact: true })).toBeVisible();

  await sendCommands(second, householdId, [{ type: "use_up", lot: milk, units: 1 }]);
  const errors = await errorsFrom(page);
  const refused = untilSaved(page);
  await card(page).getByRole("button", { name: "Aufgebraucht" }).click();

  await expect(page.getByText(STOCK_CHANGED)).toBeVisible();
  await refused();
  await expect(card(page).getByRole("group", { name: /^Noch Butter vom / })).toBeVisible();
  await expect(card(page).getByText("1 / 2", { exact: true })).toBeVisible();
  expect(await errors()).toEqual([expect.stringContaining(STOCK_CHANGED)]);
  await second.context().close();
});

const imported = (page: Page) =>
  page.getByRole("article").filter({ hasText: "automatisch hinzugefügt" });

/**
 * Settles `lots` on another device, mails `items`, and lets Home's next look find the receipt.
 * The page still has the stock from before, read to the end. With `late`, the current one reaches
 * it only once the receipt is on screen.
 */
async function settledElsewhereThenMailed(
  page: Page,
  householdId: string,
  lots: object[],
  late: boolean,
  items: string[],
) {
  let release = () => {};
  const shown = new Promise<void>((resolve) => {
    release = resolve;
  });
  if (late) {
    await page.route("**/api/households/*/stock", async (route) => {
      await shown;
      await route.continue();
    });
  }
  await sendCommands(
    page,
    householdId,
    lots.map((lot) => ({ type: "confirm", lot })),
  );
  await forward(page, householdId, ...items);
  await page.clock.fastForward(31_000);
  await expect(imported(page)).toBeVisible();
  release();
}

for (const late of [false, true]) {
  const when = late ? ", also when the stock is late" : "";

  test(`a mailed receipt counts its own questions${when}`, async ({ page }) => {
    const householdId = await signInWithAutomaticReceipts(page);
    const [milk] = await openedLastWeek(page, householdId, {
      MILCH: "Milch",
      BUTTER: "Butter",
      SAHNE: "Sahne",
    });
    await page.goto(`/h/${householdId}`);
    const added = untilSaved(page);
    await addReceipt(page, receiptPdf("MILCH               1,89 B"));
    await added();
    await expect(card(page).getByRole("group", { name: /^Noch Milch vom / })).toBeVisible();

    await settledElsewhereThenMailed(page, householdId, [milk ?? {}], late, [
      "BUTTER    1,99 B",
      "SAHNE     0,99 B",
    ]);

    await expect(
      card(page).getByRole("group", { name: /^Noch (Butter|Sahne) vom / }),
    ).toBeVisible();
    await expect(card(page).getByText("1 / 2", { exact: true })).toBeVisible();
  });

  test(`a mailed receipt asks its question after three settled elsewhere${when}`, async ({
    page,
  }) => {
    const householdId = await signInWithAutomaticReceipts(page);
    const lots = await openedLastWeek(page, householdId, {
      MILCH: "Milch",
      BUTTER: "Butter",
      SAHNE: "Sahne",
      JOGHURT: "Joghurt",
    });
    await page.goto(`/h/${householdId}`);
    const added = untilSaved(page);
    await addReceipt(page, THREE, 3);
    await added();
    await expect(card(page).getByText("1 / 3", { exact: true })).toBeVisible();

    await settledElsewhereThenMailed(page, householdId, lots.slice(0, 3), late, [
      "JOGHURT   0,79 B",
    ]);

    await expect(card(page).getByRole("group", { name: /^Noch Joghurt vom / })).toBeVisible();
  });
}

test("a receipt with nothing to ask about shows no card", async ({ page }) => {
  await signIn(page);
  await addReceipt(page);

  await expect(page.getByText("1 Teil dazu")).toBeVisible();
  await expect(card(page)).toBeHidden();
});

test("undoing the receipt takes the card away", async ({ page }) => {
  const householdId = await signIn(page);
  await lastWeeksFridge(page, householdId);
  await addReceipt(page);
  await expect(card(page)).toBeVisible();

  await page.getByRole("button", { name: "Rückgängig" }).click();

  await expect(card(page)).toBeHidden();
});
