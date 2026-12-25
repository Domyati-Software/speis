import { expect, type Locator, type Page, test } from "@playwright/test";
import { day, daysAgo, foodId, sendCommands, signIn, stopClock } from "./support";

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

/** The household's places by their kind. */
const placeIds = (page: Page, id: string): Promise<Record<string, string>> =>
  page.evaluate(async (id) => {
    const { locations } = await (await fetch(`/api/households/${id}`)).json();
    return Object.fromEntries(
      locations.map((l: { kind: string; id: string }) => [l.kind, l.id] as const),
    );
  }, id);

/** A fridge, a pantry and a freezer with something in each. Returns the moment its dates count
 * from, which the phone's clock shows. */
async function stockedPlaces(page: Page): Promise<Temporal.ZonedDateTime> {
  const id = await signIn(page);
  const now = await stopClock(page);
  const places = await placeIds(page, id);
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

test("the food nobody is sure about stays on top while categories open and places fold", async ({
  page,
}) => {
  const id = await signIn(page);
  const places = await placeIds(page, id);
  const add = async (name: string, kind: string, ago: number, days: number) => ({
    type: "add",
    food_id: await foodId(page, id, name),
    location_id: places[kind],
    expires_on: day(days),
    date_kind: "best_before",
    occurred_at: daysAgo(ago),
  });
  // A date far ahead would teach Speis that the food keeps that long, and it would not ask.
  await sendCommands(page, id, [
    await add("Paprika", "fridge", 25, 3),
    await add("Frischkäse", "fridge", 25, 3),
    await add("Reis", "pantry", 0, 300),
  ]);
  const unsure = page.getByRole("link", { name: /2 Sachen, bei denen wir unsicher sind/ });
  const choices = page.getByRole("group", { name: "Kategorie", exact: true });
  const shelf = page.getByRole("heading", { name: "Kühlschrank" }).getByRole("button");
  const top = async (part: Locator) => (await part.boundingBox())?.y ?? Number.NaN;
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`/h/${id}/inventory`);
    await expect(unsure).toBeVisible();
    const before = await top(unsure);
    await page.getByRole("button", { name: "Nach Kategorie filtern" }).click();
    await expect(choices).toBeVisible();
    expect(await top(unsure)).toBe(before);
    expect(await top(choices)).toBeGreaterThan(before);
    await shot(page, `inventory-unsure-${width}`);
    await shelf.click();
    await expect(row(page, "Paprika")).toBeHidden();
    await expect(unsure).toBeVisible();
    // Nothing is wider than the phone.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await shelf.click();
  }
});
