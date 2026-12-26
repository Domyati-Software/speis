import { expect, type Page, test } from "@playwright/test";
import {
  boxOf,
  day,
  daysAgo,
  doubleText,
  foodId,
  forward,
  fridge,
  openLotDate,
  outside,
  placeIds,
  readReceipt,
  sendCommands,
  setTextSize,
  shot,
  signIn,
} from "./support";

/** One word each, as long as the field takes or nearly. Nothing but the page can break them. */
const LONG = {
  household: "Gemeinschaftswohnungsgenossenschaftshaus",
  second: "Ferienhausverwaltungsgemeinschaftnordsee",
  place: "Gemeinschaftskellervorratskühlschranktür",
  category: "Weihnachtsplätzchenbackzutatenaufbewahru",
  foods: ["Zartbitterschokoladensplitterkuchenteigx", "Haselnussnougatcremebrotaufstrichfamilie"],
  variant: "Erdbeerrhabarbervanilleschokoladenstücke",
  recipe: "Kartoffelgemüseauflaufmitkäseüberbackenx",
  entry: "Geschirrspülmaschinenreinigungstablettenx",
} as const;

/** A household in which everything a person can name has a long name, on every page. */
async function longNames(page: Page) {
  // The test sign-in tells people apart by their name.
  const member = `Maximiliane${crypto.randomUUID().replaceAll("-", "")}`.slice(0, 40);
  const id = await signIn(page, member);
  const change = async (method: string, path: string, data: object) => {
    const answer = await page.request.fetch(path, {
      method,
      data,
      headers: { origin: new URL(page.url()).origin },
    });
    expect(answer.ok(), `${method} ${path}`).toBe(true);
  };
  const { fridge } = await placeIds(page, id);
  await change("PATCH", `/api/households/${id}`, { name: LONG.household });
  await change("PATCH", `/api/households/${id}/locations/${fridge}`, { name: LONG.place });
  await change("POST", "/api/households", { name: LONG.second });

  const category = crypto.randomUUID();
  const recipe = crypto.randomUUID();
  const [food, spread] = [crypto.randomUUID(), crypto.randomUUID()];
  const milk = await foodId(page, id, "Milch");
  const add = (food_id: string, days: number, more = {}) => ({
    type: "add",
    food_id,
    location_id: fridge,
    expires_on: day(days),
    date_kind: "best_before",
    unit_price_cents: 99900,
    ...more,
  });
  await sendCommands(page, id, [
    { type: "create_category", id: category, name: LONG.category },
    ...[food, spread].map((id, i) => ({
      type: "create_food",
      id,
      name: LONG.foods[i],
      category,
      location_kind: "fridge",
    })),
    add(food, -1),
    add(food, 1, { variant: LONG.variant, units: 12 }),
    add(spread, 0, { units: 13, date_kind: "use_by" }),
    add(spread, 9, { units: 4 }),
    // Old enough that the check asks about it.
    add(milk, 3, { occurred_at: daysAgo(40) }),
    { type: "set_shelf_life", food_id: food, location_id: fridge, days: 3650 },
    { type: "shopping_add", food_id: food, quantity: 12, variant: LONG.variant },
    { type: "shopping_add", text: LONG.entry, quantity: 3 },
    {
      type: "save_recipe",
      recipe_id: recipe,
      name: LONG.recipe,
      servings: 4,
      steps: LONG.recipe,
      ingredients: [
        { food_id: food, amount: "2 gehäufte Esslöffel, etwa 45 bis 50 Gra" },
        { food_id: milk, amount: "500 ml" },
      ],
    },
  ]);
  await sendCommands(page, id, [
    {
      type: "discard",
      lot: { food_id: spread, location_id: fridge, expires_on: day(9) },
      units: 2,
    },
  ]);
  return { id, member, food, recipe };
}

/** The widths to look at for each text size. From 24 px on 360 px and from 20 px on 320 px the rules
 * for a narrow phone apply, so the sizes just before that are here too. */
const SIZES = {
  16: [390, 360, 320],
  20: [390, 360, 320],
  24: [390, 360, 320],
  32: [390, 360, 320],
};

for (const [text, widths] of Object.entries(SIZES))
  test(`no page runs off a phone with long names and ${text} px text`, async ({ page }) => {
    const { id, member, food, recipe } = await longNames(page);
    await setTextSize(page, Number(text));
    const fits = async (name: string) => {
      for (const width of widths) {
        await page.setViewportSize({ width, height: 844 });
        expect.soft(await outside(page), `${name} at ${width} px`).toEqual([]);
        await shot(page, `long-names-${name}-${text}-${width}`);
      }
    };
    await page.goto(`/h/${id}`);
    const later = page.getByRole("button", { name: "Später fragen" });
    await expect(later).toBeVisible();
    await fits("expired");
    await later.click();
    await expect(page.getByRole("dialog")).toBeHidden();

    // Each page with its title and a long name on it.
    const pages = {
      home: ["", LONG.household, LONG.foods[0]],
      shopping: ["/shopping", "Einkaufen", LONG.entry],
      recipes: ["/recipes", "Rezepte", LONG.recipe],
      waste: ["/waste", "Eure Bilanz", LONG.foods[1]],
      remembers: ["/remembers", "Was Speis sich merkt", LONG.foods[0]],
      food: [`/food/${food}`, LONG.foods[0], LONG.variant],
      recipe: [`/recipe/${recipe}`, LONG.recipe, LONG.foods[0]],
      "recipe-edit": [`/recipe/${recipe}/edit`, "Rezept bearbeiten", LONG.foods[0]],
      settings: ["/settings", LONG.household, LONG.place],
      members: ["/settings/members", "Mitglieder", member],
      places: ["/settings/locations", "Orte", LONG.place],
      reminder: ["/settings/reminder", "Mitteilungen", LONG.household],
      households: ["/settings/households", "Deine Haushalte", LONG.second],
      check: ["/check", "Kühlschrank-Check", LONG.place],
    } as const;
    for (const [name, [path, title, words]] of Object.entries(pages)) {
      // Inside the app: loading it anew for every page asks a busy browser for thousands of files.
      await page.evaluate((path) => history.pushState(null, "", path), `/h/${id}${path}`);
      await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
      await expect(page.getByText(words).filter({ visible: true }).first()).toBeVisible();
      await fits(name);
    }
  });

test("the plus button and the date of the quantity sheet are on the screen with doubled text", async ({
  page,
}) => {
  const { id, food } = await longNames(page);
  await doubleText(page);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(`/h/${id}/food/${food}`);
  await page
    .getByRole("button", { name: /^Menge von .* ändern$/ })
    .last()
    .click();
  const sheet = page.getByRole("dialog", { name: "Menge ändern" });
  const more = sheet.getByRole("button", { name: "Eins mehr" });
  await expect(more).toBeVisible();
  await shot(page, "long-names-quantity");
  expect(await outside(page)).toEqual([]);
  await more.click();
  await expect(sheet.getByRole("button", { name: /hinzufügen$/ })).toBeVisible();
});

test("the name of a place stays in one piece on a narrow phone while the places are edited", async ({
  page,
}) => {
  const id = await signIn(page);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(`/h/${id}/settings/locations`);
  await page.getByRole("button", { name: "Ändern", exact: true }).click();
  await shot(page, "long-names-places-edit");
  const lines = await page.getByText("Kühlschrank", { exact: true }).evaluate((name) => {
    const range = document.createRange();
    range.selectNodeContents(name);
    return range.getClientRects().length;
  });
  expect(lines).toBe(1);
});

test("the settings keep their icons on a narrow phone with ordinary text", async ({ page }) => {
  const id = await signIn(page);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(`/h/${id}/settings`);
  const places = page.getByRole("link", { name: /^Orte/ });
  await expect(places.locator("svg").first()).toBeVisible();
});

/** Phones and text sizes around the steps at which the rules for large text begin. */
const PHONES = [
  [320, 16],
  [360, 16],
  [375, 16],
  [320, 20],
  [360, 20],
  [390, 20],
  [320, 24],
  [360, 24],
  [390, 24],
  [320, 32],
  [360, 32],
  [390, 32],
  [430, 32],
] as const;

/** Looks at the open page on each of the phones. */
async function onEachPhone(page: Page, name: string) {
  for (const [width, text] of PHONES) {
    await page.setViewportSize({ width, height: 844 });
    await setTextSize(page, text);
    expect.soft(await outside(page), `${name} at ${width} px, text ${text} px`).toEqual([]);
    await shot(page, `field-${name}-${width}-${text}`);
  }
}

test("a field shows all of its number, amount or date on every phone", async ({ page }) => {
  const { id, food, recipe } = await longNames(page);
  await page.goto(`/h/${id}/food/${food}`);
  await page
    .getByRole("button", { name: /^Menge von .* ändern$/ })
    .last()
    .click();
  const sheet = page.getByRole("dialog", { name: "Menge ändern" });
  await sheet.getByRole("button", { name: "12", exact: true }).click();
  await sheet.getByRole("textbox").fill("125");
  await onEachPhone(page, "amount");
  await page.keyboard.press("Enter");
  await expect(sheet.getByRole("button", { name: "125", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");

  await page.goto(`/h/${id}/remembers`);
  await page.getByRole("button", { name: /3650 Tage/ }).click();
  await expect(page.getByRole("dialog").getByRole("textbox")).toHaveValue("3650");
  await onEachPhone(page, "shelf-life");

  await page.goto(`/h/${id}/recipe/${recipe}/edit`);
  await expect(page.getByLabel(/^Menge.*Milch/)).toHaveValue("500 ml");
  await onEachPhone(page, "recipe");
  await page.getByRole("combobox").fill("Butter");
  await page.getByRole("textbox", { name: "Menge", exact: true }).fill("1250 ml");
  await onEachPhone(page, "recipe-new");

  await page.goto(`/h/${id}/settings/reminder`);
  await page.getByRole("button", { name: "Andere" }).first().click();
  for (const days of ["25", "00025"]) {
    await page.getByRole("spinbutton").fill(days);
    await onEachPhone(page, `days-${days}`);
  }
  await page.getByRole("button", { name: "Uhrzeit hinzufügen" }).click();
  await page.getByLabel("Uhrzeit wählen").fill("18:30");
  await onEachPhone(page, "time");
});

test("ordinary names stay clear of the buttons beside them on every phone", async ({ page }) => {
  const id = await signIn(page);
  await page.goto("/welcome?step=intro");
  await expect(page.getByRole("button", { name: "Zeig mir, wie’s geht" })).toBeVisible();
  await onEachPhone(page, "welcome");

  const [meat, milk, location_id] = await Promise.all([
    foodId(page, id, "Hackfleisch"),
    foodId(page, id, "Milch"),
    fridge(page, id),
  ]);
  const lot = { food_id: milk, location_id, expires_on: day(2) };
  await sendCommands(page, id, [
    { type: "add", food_id: meat, location_id, expires_on: day(-1), date_kind: "use_by" },
    { type: "add", ...lot, date_kind: "best_before" },
    { type: "open", lot, opened_expires_on: day(2) },
  ]);
  await page.goto(`/h/${id}`);
  await page.getByRole("button", { name: "Später fragen" }).click();
  await expect(page.getByText("Abgelaufen")).toBeVisible();
  await onEachPhone(page, "home");

  await page.goto(`/h/${id}/food/${milk}`);
  await expect(page.getByRole("button", { name: "Getrunken" })).toBeVisible();
  await onEachPhone(page, "drunk");

  await page.goto(`/h/${id}`);
  await readReceipt(page, "UNBEKANNTESPRODUKT 12,49 B", "MILCH 1,29 B");
  await expect(page.getByRole("button", { name: "Kein Lebensmittel" }).first()).toBeVisible();
  await page.getByRole("button", { name: /^So geht’s/ }).click();
  await onEachPhone(page, "receipt");
  await page.getByRole("button", { name: "Kein Lebensmittel" }).first().click();
  await page.getByRole("button", { name: /^Kein Lebensmittel · 1/ }).click();
  await expect(page.getByRole("button", { name: "Ist ein Lebensmittel" })).toBeVisible();
  await onEachPhone(page, "receipt-no-food");
});

test("an answer and a guide keep their words whole on every phone", async ({ page }) => {
  const { id, food } = await longNames(page);
  await page.goto(`/h/${id}/assistant`);
  await page.getByText("ChatGPT verbinden", { exact: true }).click();
  await expect(page.getByText("Connection", { exact: true })).toBeVisible();
  await onEachPhone(page, "guide");

  // Its own answer comes from the reminder that opened it.
  const lot = {
    food_id: food,
    location_id: await fridge(page, id),
    expires_on: day(1),
    variant: LONG.variant,
  };
  await page.route("**/first-check/landed", (route) => route.fulfill({ json: { lot } }));
  await page.goto(`/h/${id}/check-one?nudge=nudge-1`);
  // Not sent yet, so the page says that too.
  await page.route("**/commands", () => {});
  await page.getByRole("button", { name: "Weg" }).click();
  await expect(page.getByText("1 noch nicht gesendet")).toBeVisible();
  await expect(page.getByRole("button", { name: "Rückgängig" }).first()).toBeVisible();
  await onEachPhone(page, "answer");
});

test("the camera leaves room for the search, and the way out can be pressed", async ({ page }) => {
  const id = await signIn(page);
  for (const item of ["MILCH 1,29 B", "BUTTER 2,29 B", "BROT 1,11 B"])
    await forward(page, id, item);
  await page.goto(`/h/${id}/add`);
  const close = page.getByRole("button", { name: "Auspacken beenden" });
  await expect(close).toBeVisible();
  /** What a finger in the middle of it would press. */
  const pressed = (at: typeof close) =>
    at.evaluate((el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    });
  for (const width of [768, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await setTextSize(page, 32);
    await shot(page, `add-close-${width}`);
    // The header takes a moment to grow with the text.
    await expect.poll(() => pressed(close), `close at ${width} px`).toBe(true);
  }
  await page.getByRole("button", { name: "Barcode", exact: true }).click();
  const search = page.getByRole("searchbox").or(page.getByRole("combobox")).first();
  for (const [width, height, text] of [
    [390, 844, 16],
    [360, 844, 20],
    [320, 568, 24],
    [320, 568, 32],
  ] as const) {
    await page.setViewportSize({ width, height });
    await setTextSize(page, text);
    await shot(page, `add-camera-${text}`);
    await expect.poll(() => pressed(search), `search with ${text} px text`).toBe(true);
    const bottom = async () => {
      const receipt = await boxOf(page.getByText("Kassenbon", { exact: true }).last());
      return receipt.y + receipt.height;
    };
    await expect.poll(bottom).toBeLessThanOrEqual(height);
  }
});

test("what a finger has to hit keeps its size with large text", async ({ page }) => {
  const id = await signIn(page);
  const milk = await foodId(page, id, "Milch");
  await sendCommands(page, id, [
    {
      type: "add",
      food_id: milk,
      location_id: await fridge(page, id),
      expires_on: day(2),
      date_kind: "best_before",
    },
  ]);
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto(`/h/${id}/food/${milk}`);
  const calendar = await openLotDate(page, page.getByRole("button", { name: "Datum ändern" }));
  const next = page.getByRole("button", { name: "Nächster Monat" });
  const picked = calendar.locator("[aria-pressed=true]").first();
  // As wide as on a phone with ordinary text.
  expect((await boxOf(picked)).width).toBe(40);
  await doubleText(page);
  await shot(page, "touch-calendar");
  expect((await boxOf(next)).height).toBeGreaterThanOrEqual(44);
  expect((await boxOf(picked)).width).toBe(40);

  await page.goto(`/h/${id}/shopping`);
  await page.getByRole("combobox").fill("Milch");
  const kind = page.getByRole("button", { name: "3,5 %" }).first();
  await expect(kind).toBeVisible();
  await shot(page, "touch-suggestion");
  expect((await boxOf(kind)).height).toBeGreaterThanOrEqual(44);
});
