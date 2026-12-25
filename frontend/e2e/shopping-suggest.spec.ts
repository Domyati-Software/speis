import { expect, type Page, test } from "@playwright/test";
import {
  day,
  foodId,
  fridge,
  keepMonth,
  keepStats,
  monthName,
  receiptPdf,
  sendCommands,
  signIn,
  stopClock,
} from "./support";

function quantity(page: Page, name: string) {
  return page.getByRole("group", { name: `Wie viele ${name}`, exact: true }).locator("[aria-live]");
}

async function openShopping(page: Page) {
  const id = await signIn(page);
  await page.getByRole("link", { name: "Einkaufen", exact: true }).click();
  return {
    id,
    field: page.getByRole("combobox", { name: "Etwas hinzufügen" }),
    suggestions: page.getByRole("listbox", { name: "Vorschläge" }),
    entry: (name: string) => page.getByRole("checkbox", { name, exact: true }),
  };
}

test("the shopping list suggests foods while typing", async ({ page }) => {
  const { field, suggestions, entry } = await openShopping(page);

  // A tap on a suggestion puts that food on the list once and leaves the field ready for the next.
  await field.fill("zwieb");
  await suggestions.getByRole("option", { name: /^Zwiebeln/ }).click();
  await expect(entry("Zwiebeln")).toBeVisible();
  await expect(field).toHaveValue("");
  await expect(field).toBeFocused();
  await expect(suggestions).toBeHidden();

  // A food already on the list says what a tap does.
  await field.fill("zwi");
  await expect(
    suggestions.getByRole("option", { name: /Zwiebeln.*Steht drauf · \+1/ }),
  ).toBeVisible();

  // Escape hides the suggestions, and typing brings them back.
  await field.press("Escape");
  await expect(suggestions).toBeHidden();
  await field.fill("milch");
  // The exact name comes first, then a name containing the whole word.
  await expect(suggestions.getByRole("option").nth(0)).toHaveAccessibleName("Milch");
  await expect(suggestions.getByRole("option").nth(1)).toHaveAccessibleName("H-Milch");

  // With the keyboard: the arrow picks a suggestion, Enter adds it.
  await field.press("ArrowDown");
  await field.press("ArrowDown");
  await expect(suggestions.getByRole("option", { name: /H-Milch/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await field.press("Enter");
  await expect(entry("H-Milch")).toBeVisible();

  // ArrowUp from nothing goes to the last option, ArrowDown wraps to the first, and + adds the
  // highlighted one too.
  await field.fill("milch");
  await field.press("ArrowUp");
  await expect(suggestions.getByRole("option").last()).toHaveAttribute("aria-selected", "true");
  await field.press("ArrowDown");
  await field.press("ArrowDown");
  await expect(suggestions.getByRole("option", { name: /^H-Milch/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.getByRole("button", { name: "Zur Liste hinzufügen" }).click();
  await expect(quantity(page, "H-Milch")).toHaveText("2");
  await expect(entry("Milch")).toBeHidden();
  await expect(field).toBeFocused();

  // Text that names no food exactly can still go on the list as written.
  await field.fill("Milch vom Bauern");
  await expect(
    suggestions.getByRole("option", { name: "„Milch vom Bauern“ so notieren" }),
  ).toBeVisible();
  await field.press("Enter");
  await expect(entry("Milch vom Bauern")).toBeVisible();
  await expect(entry("Milch")).toBeHidden();
});

test("former and current milk names submit the same foods", async ({ page }) => {
  const { id, field, suggestions } = await openShopping(page);
  const fresh = await foodId(page, id, "Milch");
  const long = await foodId(page, id, "H-Milch");
  const plus = page.getByRole("button", { name: "Zur Liste hinzufügen" });
  for (const [name, food, submit] of [
    ["Milk", fresh, "Enter"],
    ["UHT milk", long, "+"],
    ["Fresh milk", fresh, "+"],
    ["Long milk", long, "Enter"],
  ] as const) {
    await field.fill(name);
    await expect(suggestions).toBeVisible();
    await expect(suggestions.getByRole("option", { name: /so notieren/ })).toHaveCount(0);
    const sent = page.waitForRequest((request) => request.url().endsWith("/commands"));
    if (submit === "Enter") await field.press("Enter");
    else await plus.click();
    expect((await sent).postDataJSON()).toMatchObject([{ type: "shopping_add", food_id: food }]);
  }

  await field.fill("UHT");
  const sent = page.waitForRequest((request) => request.url().endsWith("/commands"));
  await suggestions.getByRole("option", { name: "„UHT“ so notieren" }).click();
  expect((await sent).postDataJSON()).toMatchObject([{ type: "shopping_add", text: "UHT" }]);
});

test("a number in front or behind says how many to buy", async ({ page }) => {
  const { field, suggestions } = await openShopping(page);

  await field.fill("2x zwieb");
  await expect(suggestions.getByRole("option", { name: /^Zwiebeln×2/ })).toBeVisible();
  await suggestions.getByRole("option", { name: /^Zwiebeln/ }).click();
  await expect(quantity(page, "Zwiebeln")).toHaveText("2");

  await field.fill("Eier 3x");
  await field.press("Enter");
  await expect(quantity(page, "Eier")).toHaveText("3");

  await field.fill("2 Zwiebeln");
  await field.press("Enter");
  await expect(quantity(page, "Zwiebeln")).toHaveText("4");
});

test("editing a variety offline keeps the item in place through sync", async ({
  page,
  context,
}) => {
  const id = await signIn(page);
  const yogurt = await foodId(page, id, "Joghurt");
  await sendCommands(page, id, [
    {
      type: "shopping_add",
      food_id: yogurt,
      occurred_at: new Date(Date.now() - 1000).toISOString(),
    },
    { type: "shopping_add", text: "Brot" },
  ]);
  await page.getByRole("link", { name: "Einkaufen", exact: true }).click();
  const first = page.getByRole("checkbox").first();
  await expect(first).toHaveAccessibleName("Joghurt");
  await page.getByText("Joghurt", { exact: true }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Sorte", { exact: true }).fill("Mango");
  await context.setOffline(true);
  await sheet.getByRole("button", { name: "Sorte speichern" }).click();
  await expect(page.getByText("1 noch nicht gesendet")).toBeVisible();
  await expect(first).toHaveAccessibleName("Joghurt · Mango");

  await context.setOffline(false);
  await expect(page.getByText("1 noch nicht gesendet")).toBeHidden({ timeout: 35_000 });
  await page.reload();
  await expect(first).toHaveAccessibleName("Joghurt · Mango");
});

test("a food in the basket goes back on the list with a tap", async ({ page }) => {
  // The catalog arrives only after Zwiebeln is typed, as on a slow phone. The entry is still the
  // food, not a note that only reads the same.
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/\/api\/households\/[^/]+\/foods$/, async (route) => {
    await held;
    await route.continue();
  });
  const { field, suggestions, entry } = await openShopping(page);

  await field.fill("Zwiebeln");
  await field.press("Enter");
  release();
  await entry("Zwiebeln").click();
  await expect(entry("Zwiebeln")).toBeChecked();

  await field.fill("zwi");
  const option = suggestions.getByRole("option", {
    name: /Zwiebeln.*Im Korb · zurück auf die Liste/,
  });
  await option.click();
  await expect(quantity(page, "Zwiebeln")).toHaveText("2");
  await expect(entry("Zwiebeln×2")).not.toBeChecked();
});

async function openBasket(page: Page) {
  const { id, field, suggestions, entry } = await openShopping(page);
  await field.fill("zwieb");
  await suggestions.getByRole("option", { name: /^Zwiebeln/ }).click();
  const checked = page.waitForResponse(
    (r) =>
      r.url().endsWith("/commands") && (r.request().postData() ?? "").includes('"shopping_check"'),
  );
  await entry("Zwiebeln").check();
  await checked;
  const unpack = page.getByRole("link", { name: "Jetzt auspacken" });
  await unpack.click();
  const finish = page.getByRole("button", { name: "1 Teil in den Vorrat" });
  await expect(finish).toBeVisible();
  return { id, field, entry, unpack, finish };
}

for (const exit of ["Close", "Back"]) {
  test(`discarding a basket via ${exit} leaves the open draft unsaved`, async ({ page }) => {
    const { id, entry } = await openBasket(page);
    await page.getByRole("group", { name: "Häufig" }).getByRole("button", { name: "Brot" }).click();
    await expect(page.getByRole("button", { name: "Nicht das?" })).toBeVisible();
    const writes: string[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith("/commands")) writes.push(request.postData() ?? "");
    });
    if (exit === "Close") await page.getByRole("button", { name: "Auspacken beenden" }).click();
    else await page.goBack();
    await page.getByRole("button", { name: "Verlassen und Änderungen verwerfen" }).click();
    await expect(entry("Zwiebeln")).toBeChecked();
    const stock = await page.request.get(`/api/households/${id}/stock`);
    expect(await stock.json()).toMatchObject({
      lots: [],
      shopping: [{ checked_at: expect.any(String) }],
    });
    expect(writes).toEqual([]);
  });
}

test("discard ignores edits to previously added food and keeps it in stock", async ({ page }) => {
  const { id, entry } = await openBasket(page);
  const bread = await foodId(page, id, "Brot");
  await page.getByRole("group", { name: "Häufig" }).getByRole("button", { name: "Brot" }).click();
  await page.getByRole("button", { name: "Hinzufügen", exact: true }).click();
  await page.getByRole("listitem").getByText("Brot", { exact: true }).click();
  await page.getByRole("button", { name: "Eins mehr" }).click();
  await page.getByRole("button", { name: "Auspacken beenden" }).click();
  await page.getByRole("button", { name: "Verlassen und Änderungen verwerfen" }).click();
  await expect(entry("Zwiebeln")).toBeChecked();
  const stock = async () => (await page.request.get(`/api/households/${id}/stock`)).json();
  await expect.poll(stock).toMatchObject({ lots: [{ food_id: bread, units: 1 }] });
});

test("leaving staged items warns before discarding changes, finishing saves without a warning", async ({
  page,
}) => {
  const { id, field, entry, unpack, finish } = await openBasket(page);

  const warning = page.getByRole("dialog", { name: "Auspacken abbrechen?" });
  await page.getByRole("listitem").getByText("Zwiebeln", { exact: true }).click();
  await page.getByRole("button", { name: "Eins mehr" }).click();
  await page.getByRole("button", { name: "Auspacken beenden" }).click();
  await expect(warning).toContainText("Die Artikel bleiben im Korb");
  const keep = warning.getByRole("button", { name: "Weiter auspacken" });
  await expect(keep).toBeFocused();
  await keep.click();
  await expect(warning).toBeHidden();
  await expect(page.getByRole("group", { name: "Anzahl" })).toContainText("2");
  await page.goBack();
  await warning.getByRole("button", { name: "Verlassen und Änderungen verwerfen" }).click();
  await expect(entry("Zwiebeln")).toBeChecked();
  await unpack.click();
  await page.getByLabel("Kassenbon einlesen").setInputFiles({
    name: "ebon.pdf",
    mimeType: "application/pdf",
    buffer: receiptPdf("SCHLAGSAHNE         0,99 B"),
  });
  await page.getByRole("button", { name: "Kassenbon schließen" }).click();
  await page.getByRole("button", { name: "Kassenbon wegwerfen" }).click();
  await finish.click();
  await expect(field).toBeVisible();
  await expect(entry("Zwiebeln")).toBeHidden();
  await expect(warning).toBeHidden();
  const onions = await foodId(page, id, "Zwiebeln");
  const stock = async () => (await page.request.get(`/api/households/${id}/stock`)).json();
  await expect.poll(stock).toMatchObject({ lots: [{ food_id: onions, units: 1 }], shopping: [] });
});

test.describe("on a phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("a tap on a suggestion adds it and keeps the keyboard up", async ({ page }) => {
    const { field, suggestions, entry } = await openShopping(page);
    await field.tap();
    await field.pressSequentially("zwieb");
    await suggestions.getByRole("option", { name: /^Zwiebeln/ }).tap();
    await expect(entry("Zwiebeln")).toBeVisible();
    await expect(field).toBeFocused();

    await field.pressSequentially("eier");
    await page.getByRole("button", { name: "Zur Liste hinzufügen" }).tap();
    await expect(entry("Eier")).toBeVisible();
    await expect(field).toBeFocused();
  });
});

async function withCream(page: Page, lots: number[]) {
  const id = await signIn(page);
  const now = await stopClock(page);
  const food_id = await foodId(page, id, "Sahne");
  const location_id = await fridge(page, id);
  await sendCommands(page, id, [
    ...lots.map((units, index) => ({
      type: "add",
      food_id,
      location_id,
      expires_on: day(10 + index, now),
      date_kind: "best_before",
      units,
      unit_price_cents: 159,
    })),
  ]);
  await page.goto(`/h/${id}/shopping`);
  const field = page.getByRole("combobox", { name: "Etwas hinzufügen" });
  await field.fill("Sahne");
  const count = lots.reduce((total, units) => total + units, 0);
  const suggestion = page.getByRole("option", { name: `Sahne ${count} zu Hause` });
  await expect(suggestion).toBeVisible();
  return { id, now, field, suggestion, dialog: page.getByRole("dialog") };
}

test("editing a shopping variety leaves matching stock unchanged", async ({ page }) => {
  await page.setViewportSize({ width: 338, height: 648 });
  const id = await signIn(page);
  const food_id = await foodId(page, id, "Joghurt");
  const location_id = await fridge(page, id);
  const add = { type: "add", food_id, location_id, date_kind: "best_before", expires_on: day(5) };
  await sendCommands(page, id, [
    { ...add, units: 1, variant: "Mango" },
    { ...add, units: 3, variant: "Kirsch" },
    { type: "shopping_add", food_id, quantity: 2, variant: "Kirsch" },
  ]);
  await page.goto(`/h/${id}/shopping`);
  const item = page.getByText("Joghurt · Kirsch", { exact: true });
  await item.click();
  const dialog = page.getByRole("dialog");
  const variety = dialog.getByLabel("Sorte", { exact: true });
  await expect(variety).toHaveValue("Kirsch");
  await variety.fill("Vanille");
  await dialog.getByRole("button", { name: "Sorte speichern" }).click();
  await expect(page.getByRole("button", { name: "Joghurt · Vanille", exact: true })).toBeVisible();
  const stock = async () => (await page.request.get(`/api/households/${id}/stock`)).json();
  await expect.poll(stock).toMatchObject({
    lots: expect.arrayContaining([
      expect.objectContaining({ variant: "Mango", units: 1 }),
      expect.objectContaining({ variant: "Kirsch", units: 3 }),
    ]),
    shopping: [{ quantity: 2, variant: "Vanille" }],
  });
});

test("replacing a spoiled last unit records waste once and can be undone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 520 });
  const { field, suggestion, dialog } = await withCream(page, [1]);
  await suggestion.click();
  await expect(dialog).toBeInViewport({ ratio: 1 });
  const spoiled = dialog.getByRole("button", { name: "Verdorben Nachkaufen" });
  const ranOut = dialog.getByRole("button", { name: "Ja, ist alle" });
  expect(await spoiled.evaluate((button: HTMLButtonElement) => button.offsetTop)).toBe(
    await ranOut.evaluate((button: HTMLButtonElement) => button.offsetTop),
  );
  await expect(dialog.getByRole("button", { name: "1 reicht" })).toBeInViewport({ ratio: 1 });
  const response = page.waitForResponse((r) => r.url().endsWith("/commands"));
  await spoiled.click();
  await expect(quantity(page, "Sahne")).toHaveText("1");
  expect((await response).request().postDataJSON()).toMatchObject([
    { type: "check_stock", edits: [{ discarded: 1 }], purchase: { action: "buy" } },
  ]);
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(page.getByRole("checkbox", { name: "Sahne" })).toHaveCount(0);
  await field.fill("Sahne");
  await expect(suggestion).toBeVisible();
});

test("cancelling leaves the last unit alone, running out restocks once, undo restores it", async ({
  page,
}) => {
  const { field, suggestion, dialog } = await withCream(page, [1]);
  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/commands")) sent.push(request.postData() ?? "");
  });
  await suggestion.click();
  await expect(dialog).toBeVisible();
  if (process.env.E2E_SHOTS)
    await page.screenshot({ animations: "disabled", path: `${process.env.E2E_SHOTS}/last.png` });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(sent).toHaveLength(0);
  await field.fill("Sahne");
  await field.press("Enter");
  await dialog.getByRole("button", { name: "Ja, ist alle" }).click();
  await expect(quantity(page, "Sahne")).toHaveText("1");
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(page.getByRole("checkbox", { name: "Sahne" })).toHaveCount(0);
  await field.fill("Sahne");
  await expect(suggestion).toBeVisible();
});

test("checking dated lots and skipping a purchase updates stock and shows the saving", async ({
  page,
}) => {
  const { id, now, field, suggestion, dialog } = await withCream(page, [1, 2, 1, 1, 1]);
  await keepMonth(page, now);
  await suggestion.click();
  const gone = dialog.getByRole("button", { name: "Leer", exact: true });
  await expect(gone).toHaveCount(3);
  const remaining = dialog.getByRole("status", { name: "Noch zu Hause" });
  await expect(remaining).toHaveText("6");
  if (process.env.E2E_SHOTS)
    await page.screenshot({ animations: "disabled", path: `${process.env.E2E_SHOTS}/lots.png` });
  await dialog.getByRole("button", { name: "Einen weiteren Posten anzeigen" }).click();
  await expect(gone).toHaveCount(4);
  await dialog.getByRole("button", { name: "Weniger anzeigen" }).click();
  await gone.first().click();
  await dialog.getByRole("button", { name: /Weg.*geworfen/ }).click();
  await expect(remaining).toHaveText("5");
  await dialog.getByRole("button", { name: "Eins weniger", exact: true }).click();
  await expect(remaining).toHaveText("4");
  await expect(dialog.getByText("· 1/2")).toBeVisible();
  const response = page.waitForResponse((r) => r.url().endsWith("/commands"));
  await dialog.getByRole("button", { name: /nicht kaufen/ }).click();
  await expect(page.getByText(/Geld gespart! Sahne/)).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Sahne" })).toHaveCount(0);
  expect((await response).request().postDataJSON()).toMatchObject([
    {
      type: "check_stock",
      edits: [{ discarded: 1 }, { gone: 1 }, {}, {}],
      purchase: { action: "skip" },
    },
  ]);
  await expect(page.getByText(/Geld gespart! Sahne.*1,59\s€/)).toBeVisible();
  if (process.env.E2E_SHOTS)
    await page.screenshot({ animations: "disabled", path: `${process.env.E2E_SHOTS}/saved.png` });
  await field.fill("Sahne");
  await expect(page.getByRole("option", { name: "Sahne 4 zu Hause" })).toBeVisible();
  await page.goto(`/h/${id}/waste`);
  await expect(
    page.getByRole("link", { name: /Sahne.*Doppelkauf vermieden.*1,59\s€.*eBon/ }),
  ).toBeVisible();
});

test("skipping a second carton shows savings on Home even before using any food", async ({
  page,
}) => {
  const { id, now, suggestion, dialog } = await withCream(page, [1]);
  await keepMonth(page, now);
  await suggestion.click();
  const saved = page.waitForResponse((r) => r.url().endsWith("/commands"));
  await dialog.getByRole("button", { name: "1 reicht" }).click();
  await saved;
  await keepStats(page, id, now);
  await page.goto(`/h/${id}`);
  const thisMonth = page.getByRole("link", { name: new RegExp(`^${monthName(0, "long", now)} `) });
  await expect(thisMonth).toContainText(/1,59.*gespart/);
  await expect(page.getByRole("link", { name: "Eure Bilanz & Weggeworfen" })).toBeHidden();
  await thisMonth.click();
  await expect(
    page.getByRole("img", { name: "0 gegessen, 0 eingefroren, 0 weggeworfen" }),
  ).toBeVisible();
});

test("shopping can split three missing items and undo both outcomes and the purchase", async ({
  page,
}) => {
  await page.setViewportSize({ width: 338, height: 648 });
  const { id, now, suggestion, dialog } = await withCream(page, [3, 6]);
  await suggestion.click();
  const minus = dialog.getByRole("button", { name: "Eins weniger", exact: true }).nth(1);
  const split = dialog.getByRole("button", { name: "Aufteilen" });
  await minus.click();
  await expect(split).toBeHidden();
  await expect(dialog.getByRole("button", { name: "Weiß nicht" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await minus.click();
  await minus.click();
  await split.click();
  const eaten = dialog.getByRole("group", { name: "Gegessen" });
  const discarded = dialog.getByRole("group", { name: /Weg.*geworfen/ });
  await expect(eaten.getByText("2")).toBeVisible();
  await expect(discarded.getByText("1")).toBeInViewport();
  await discarded.getByRole("button", { name: "Eins mehr" }).click();
  await expect(eaten.getByText("1")).toBeVisible();
  await eaten.getByRole("button", { name: "Eins mehr" }).click();
  if (process.env.E2E_SHOTS)
    await page.screenshot({
      animations: "disabled",
      path: `${process.env.E2E_SHOTS}/shopping-split.png`,
    });
  const saved = page.waitForResponse((r) => r.url().endsWith("/commands"));
  await dialog.getByRole("button", { name: "Aktualisieren & auf die Liste" }).click();
  const lot = { expires_on: day(11, now) };
  expect((await saved).request().postDataJSON()).toMatchObject([
    {
      type: "check_stock",
      edits: [{}, { lot, eaten: 2, discarded: 1 }],
      purchase: { action: "buy", packs: 1 },
    },
  ]);
  const stock = async () => (await page.request.get(`/api/households/${id}/stock`)).json();
  await expect
    .poll(stock)
    .toMatchObject({ lots: [{ units: 3 }, { units: 3 }], shopping: [{ quantity: 1 }] });
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect.poll(stock).toMatchObject({
    lots: expect.arrayContaining([expect.objectContaining({ ...lot, units: 6 })]),
    shopping: [],
  });
});

test("marking all gone clears even the collapsed lots and buys one replacement", async ({
  page,
}) => {
  const { id, suggestion, dialog } = await withCream(page, [1, 2, 1, 1, 1]);
  await suggestion.click();
  await dialog.getByRole("button", { name: "Alle leer" }).click();
  await expect(dialog.getByRole("status", { name: "Noch zu Hause" })).toHaveText("0");
  const updated = page.waitForResponse((r) => r.url().endsWith("/commands"));
  await dialog.getByRole("button", { name: "Aktualisieren & auf die Liste" }).click();
  await updated;
  await expect(quantity(page, "Sahne")).toHaveText("1");
  const stock = await page.request.get(`/api/households/${id}/stock`);
  expect(await stock.json()).toMatchObject({ lots: [], shopping: [{ quantity: 1 }] });
});

test("ten varieties keep the header and purchase actions visible while scrolling", async ({
  page,
}) => {
  await page.setViewportSize({ width: 338, height: 648 });
  const id = await signIn(page);
  const now = await stopClock(page);
  const food_id = await foodId(page, id, "Joghurt");
  const location_id = await fridge(page, id);
  const flavors = [
    "Erdbeere",
    "Natur",
    "Vanille",
    "Heidelbeere",
    "Pfirsich",
    "Kirsche",
    "Mango",
    "Kokos",
    "Zitrone",
    "Griechisch",
  ];
  await sendCommands(page, id, [
    ...flavors.map((variant, index) => ({
      type: "add",
      food_id,
      location_id,
      variant,
      expires_on: day(index + 1, now),
      date_kind: "best_before",
    })),
    { type: "open", lot: { food_id, location_id, variant: flavors[0], expires_on: day(1, now) } },
  ]);
  await page.goto(`/h/${id}/shopping`);
  await page.getByRole("combobox").fill("Joghurt");
  await page.getByRole("option", { name: "Joghurt 10 zu Hause" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Offen", { exact: true })).toBeVisible();
  const more = dialog.getByRole("button", { name: "6 weitere Posten anzeigen" });
  await expect(more).toBeInViewport({ ratio: 1 });
  if (process.env.E2E_SHOTS)
    await page.screenshot({ animations: "disabled", path: `${process.env.E2E_SHOTS}/yogurt.png` });
  await more.click();
  const last = dialog.getByRole("group", { name: /Griechisch/ });
  await last.getByRole("button", { name: "Leer" }).click();
  await expect(dialog.getByRole("status", { name: "Noch zu Hause" })).toHaveText("9");
  await expect(dialog.getByRole("button", { name: "Alle leer" })).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole("button", { name: /nicht kaufen/ })).toBeInViewport({ ratio: 1 });
  await dialog.getByRole("button", { name: "Weniger anzeigen" }).click();
  await expect(more).toBeInViewport({ ratio: 1 });
});

test("basket progress stays above the tabs while shopping a long list", async ({ page }) => {
  const id = await signIn(page);
  await sendCommands(
    page,
    id,
    Array.from({ length: 16 }, (_, i) => ({ type: "shopping_add", text: `Artikel ${i}` })),
  );
  await page.goto(`/h/${id}/shopping`);
  const first = page.getByRole("checkbox", { name: "Artikel 0", exact: true });
  await first.check();
  const unpack = page.getByRole("link", { name: /1 von 16 im Korb.*Jetzt auspacken/ });
  const step = page.getByRole("group", { name: /Wie viele Artikel/ }).first();
  await step.getByRole("button", { name: "Eins mehr" }).click();
  await expect(step.locator("[aria-live]")).toHaveText("2");
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 720 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(unpack).toBeInViewport({ ratio: 1 });
    await expect(unpack).toBeVisible();
    if (width < 1024) {
      const tabs = await page.getByRole("navigation").boundingBox();
      const bar = await unpack.boundingBox();
      if (!bar || !tabs) throw new Error("Missing shopping controls");
      expect(bar.y + bar.height).toBeLessThanOrEqual(tabs.y);
    }
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect(unpack).toBeInViewport({ ratio: 1 });
  }
});
