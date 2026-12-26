import { expect, type Page, test } from "@playwright/test";
import {
  day,
  daysAgo,
  doubleText,
  foodId,
  outside,
  placeIds,
  sendCommands,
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
        { food_id: food, amount: LONG.category },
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

for (const text of ["ordinary", "doubled"])
  test(`no page runs off a phone with long names and ${text} text`, async ({ page }) => {
    const { id, member, food, recipe } = await longNames(page);
    if (text === "doubled") await doubleText(page);
    const fits = async (name: string) => {
      for (const width of [390, 320]) {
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
