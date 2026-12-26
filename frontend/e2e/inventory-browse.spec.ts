import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  chooseLanguage,
  day,
  daysAgo,
  doubleText,
  foodId,
  sendCommands,
  signIn,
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
  page.getByRole("link", { name: new RegExp(`^(×\\d+ )?${name}\\b`) });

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
  // Until the food is loaded nothing folds, and every heading is still to be replaced.
  await expect(fold).toBeVisible();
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

/** The button above the food that names the chosen category, and the sheet it opens. */
const picker = (page: Page) => page.getByRole("button", { name: /^Kategorie: / });
const categorySheet = (page: Page) => page.getByRole("dialog", { name: "Kategorie", exact: true });

test("one category is picked from a sheet, together with a place, and given up again", async ({
  page,
}) => {
  await stockedPlaces(page);
  const sheet = categorySheet(page);
  const shelf = page.getByRole("heading", { name: "Kühlschrank" }).getByRole("button");
  await expect(picker(page)).toHaveText("Kategorie: Alle Kategorien");
  await expect(page.getByRole("status").filter({ hasText: "12 Lebensmittel" })).toBeVisible();
  await shot(page, "inventory-list");

  await shelf.click();
  await expect(row(page, "Milch")).toBeHidden();
  await picker(page).focus();
  await page.keyboard.press("Enter");
  await expect(sheet.getByRole("button", { pressed: true })).toHaveText("Alle Kategorien");
  await shot(page, "inventory-category-sheet");
  await sheet.getByRole("button", { name: /^Milchprodukte/ }).click();

  // The sheet makes way for the food, also food in a folded place.
  await expect(sheet).toBeHidden();
  await expect(picker(page)).toBeFocused();
  await expect(picker(page)).toHaveText(/^Kategorie: Milchprodukte/);
  await expect(row(page, "Milch")).toBeVisible();
  await expect(row(page, "Reis")).toBeHidden();
  await expect(page.getByRole("status").filter({ hasText: "3 Lebensmittel" })).toBeVisible();
  await shot(page, "inventory-category-active");

  // Giving up the category leaves the chosen place alone.
  const places = page.getByRole("group", { name: "Ort", exact: true });
  const fridge = places.getByRole("button", { name: /^Kühlschrank/ });
  await fridge.click();
  await expect(row(page, "Milch")).toBeVisible();
  await expect(row(page, "Gurke")).toBeHidden();
  await picker(page).click();
  await expect(sheet.getByRole("button", { pressed: true })).toHaveText(/^Milchprodukte/);
  await sheet.getByRole("button", { name: "Alle Kategorien" }).click();
  await expect(fridge).toHaveAttribute("aria-pressed", "true");
  await expect(row(page, "Gurke")).toBeVisible();
});

test("a category picked after a place keeps the place, and one tap resets both", async ({
  page,
}) => {
  await stockedPlaces(page);
  const id = new URL(page.url()).pathname.split("/")[2] as string;
  // Dairy in a second place, so the place makes a difference to it.
  await sendCommands(page, id, [
    {
      type: "add",
      food_id: await foodId(page, id, "Quark"),
      location_id: (await placeIds(page, id)).pantry,
      expires_on: day(30),
      date_kind: "best_before",
    },
  ]);
  await page.reload();
  const places = page.getByRole("group", { name: "Ort", exact: true });
  const fridge = places.getByRole("button", { name: /^Kühlschrank/ });
  const status = page.getByRole("status").filter({ hasText: "Lebensmittel" });
  const reset = page.getByRole("button", { name: "Filter zurücksetzen" });
  await expect(status).toHaveText("13 Lebensmittel");
  await expect(reset).toBeHidden();

  await fridge.click();
  await expect(status).toHaveText("5 Lebensmittel");
  await picker(page).click();
  await categorySheet(page)
    .getByRole("button", { name: /^Milchprodukte/ })
    .click();
  await expect(status).toHaveText("3 Lebensmittel");
  await expect(fridge).toHaveAttribute("aria-pressed", "true");
  await expect(row(page, "Milch")).toBeVisible();
  await expect(row(page, "Gurke")).toBeHidden();
  await expect(row(page, "Quark")).toBeHidden();
  await shot(page, "inventory-category-place");

  await page.getByRole("searchbox").fill("Jog");
  await expect(status).toHaveText("1 Lebensmittel");
  await reset.click();
  await expect(status).toHaveText("13 Lebensmittel");
  await expect(places.getByRole("button", { name: /^Alle / })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(picker(page)).toHaveText("Kategorie: Alle Kategorien");
  await expect(page.getByRole("searchbox")).toHaveValue("");
  await expect(row(page, "Quark")).toBeVisible();
  await expect(reset).toBeHidden();
});

test("a category with nothing in the chosen place can be given up on the spot", async ({
  page,
}) => {
  await stockedPlaces(page);
  await picker(page).click();
  await categorySheet(page)
    .getByRole("button", { name: /^Milchprodukte/ })
    .click();
  const places = page.getByRole("group", { name: "Ort", exact: true });
  await places.getByRole("button", { name: "Gefrierfach · 0" }).click();
  await expect(page.getByText("Keine passenden Lebensmittel")).toBeVisible();
  await shot(page, "inventory-category-nothing");
  await page.getByRole("button", { name: "Filter zurücksetzen" }).click();
  await expect(picker(page)).toHaveText("Kategorie: Alle Kategorien");
  await expect(row(page, "Milch")).toBeVisible();
  await expect(row(page, "Reis")).toBeVisible();
});

test("every row says in words whether its date is a use-by or a best-before date", async ({
  page,
}) => {
  const id = await signIn(page);
  const places = await placeIds(page, id);
  const add = async (name: string, days: number, date_kind: string) => ({
    type: "add",
    food_id: await foodId(page, id, name),
    location_id: places.fridge,
    expires_on: day(days),
    date_kind,
  });
  await sendCommands(page, id, [
    await add("Hackfleisch", 1, "use_by"),
    await add("Hackfleisch", 3, "use_by"),
    await add("Milch", 2, "best_before"),
    await add("Milch", 6, "best_before"),
  ]);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`/h/${id}/inventory`);
    await expect(row(page, "Hackfleisch")).toContainText("Verbrauchsdatum");
    await expect(row(page, "Milch")).toContainText("mindestens haltbar bis");
    for (const [name, kind] of [
      ["Hackfleisch", "Verbrauchsdatum"],
      ["Milch", "mindestens haltbar bis"],
    ] as const) {
      await page.getByRole("button", { name: `Alle ${name} zeigen` }).click();
      // The food itself and its two batches.
      await expect(row(page, name)).toHaveCount(3);
      const batches = row(page, name).filter({ hasText: kind });
      await expect(batches).toHaveCount(2);
      // Two or three lines, not a column of letters beside the date.
      for (const batch of await batches.all())
        expect((await batch.boundingBox())?.height).toBeLessThan(80);
    }
    await shot(page, `inventory-batches-${width}`);
    expect(await outside(page, "")).toEqual([]);
  }
});

/** The words someone sees, without those that are only read out. */
const seen = (part: Locator) =>
  part.evaluate((el) => {
    const words: string[] = [];
    const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let text = texts.nextNode(); text; text = texts.nextNode())
      if (!text.parentElement?.closest(".sr-only")) words.push(text.textContent?.trim() ?? "");
    return words.filter(Boolean).join(" ");
  });

for (const view of ["Liste", "Bilder"] as const)
  test(`the words show the kind of every date and whether it is a guess, in the view ${view}`, async ({
    page,
  }) => {
    const id = await signIn(page);
    const places = await placeIds(page, id);
    const lot = async (name: string, place: string, days: number, date_kind: string) => ({
      food_id: await foodId(page, id, name),
      location_id: places[place],
      expires_on: day(days),
      date_kind,
    });
    const add = async (...of: Parameters<typeof lot>) => ({ type: "add", ...(await lot(...of)) });
    const guess = async (...of: Parameters<typeof lot>) => ({
      ...(await add(...of)),
      estimated: true,
    });
    /** Opening a food replaces the date on the pack with a guess. */
    const open = async (...of: Parameters<typeof lot>) => {
      const { date_kind: _, ...key } = await lot(...of);
      return { type: "open", lot: key, opened_expires_on: day(2) };
    };
    await sendCommands(page, id, [
      await add("Butter", "fridge", 6, "best_before"),
      await add("Hackfleisch", "fridge", 1, "use_by"),
      await add("Quark", "fridge", 9, "best_before"),
      await open("Quark", "fridge", 9, "best_before"),
      await add("Lachs", "fridge", 9, "use_by"),
      await open("Lachs", "fridge", 9, "use_by"),
      await guess("Brot", "freezer", 90, "best_before"),
      await guess("Hähnchenbrust", "freezer", 90, "use_by"),
      await guess("Bananen", "pantry", -1, "best_before"),
      await guess("Reis", "pantry", -1, "use_by"),
      // Two foods in two batches: one opened, one in its pack.
      await add("Milch", "fridge", 8, "best_before"),
      await open("Milch", "fridge", 8, "best_before"),
      await add("Milch", "fridge", 20, "best_before"),
      await add("Joghurt", "fridge", 8, "use_by"),
      await open("Joghurt", "fridge", 8, "use_by"),
      await add("Joghurt", "fridge", 20, "use_by"),
    ]);
    await page.goto(`/h/${id}/inventory`);
    if (view === "Bilder") await page.getByRole("button", { name: "Als Bilder zeigen" }).click();
    await expect(row(page, "Quark")).toBeVisible();
    await shot(page, `inventory-kinds-${view}`);
    for (const [name, says] of [
      ["Butter", "MHD 6 Tage"],
      ["Hackfleisch", "Morgen Verbrauchsdatum"],
      ["Quark", "MHD ~2 Tage geschätzt"],
      ["Lachs", "~2 Tage Verbrauchsdatum, geschätzt"],
      ["Brot", "MHD ~3 Monate geschätzt"],
      ["Hähnchenbrust", "~3 Monate Verbrauchsdatum, geschätzt"],
      ["Bananen", "Prüfen mind. haltbar bis ~ gestern, geschätzt"],
      ["Reis", "Abgelaufen verbrauchen bis ~ gestern, geschätzt"],
    ] as const)
      expect.soft(await seen(row(page, name)), name).toContain(says);

    for (const [name, opened, sealed] of [
      ["Milch", "MHD ~2 Tage geschätzt", "MHD 3 Wochen"],
      ["Joghurt", "~2 Tage Verbrauchsdatum, geschätzt", "3 Wochen Verbrauchsdatum"],
    ] as const) {
      await page.getByRole("button", { name: `Alle ${name} zeigen` }).click();
      const batches = page.getByRole("link", { name: new RegExp(`^${name} .*Kühlschrank`) });
      await expect(batches).toHaveCount(2);
      expect.soft(await seen(batches.first()), name).toContain(opened);
      expect.soft(await seen(batches.last()), name).toContain(sealed);
      if (view === "Bilder") await page.keyboard.press("Escape");
    }

    await page.goto(`/h/${id}/settings`);
    await chooseLanguage(page, "English");
    await page.goto(`/h/${id}/inventory`);
    await expect(row(page, "Quark")).toBeVisible();
    expect.soft(await seen(row(page, "Quark"))).toContain("~2 days best before, estimated");
    expect.soft(await seen(row(page, "Salmon"))).toContain("~2 days use by, estimated");
  });

for (const view of ["Liste", "Bilder"] as const)
  test(`one of several batches that is past its date can be checked, in the view ${view}`, async ({
    page,
  }) => {
    const id = await signIn(page);
    const { fridge } = await placeIds(page, id);
    const food_id = await foodId(page, id, "Joghurt");
    await sendCommands(
      page,
      id,
      [-1, 5, 9].map((days) => ({
        type: "add",
        food_id,
        location_id: fridge,
        expires_on: day(days),
        date_kind: "best_before",
      })),
    );
    await page.goto(`/h/${id}/inventory`);
    if (view === "Bilder") await page.getByRole("button", { name: "Als Bilder zeigen" }).click();
    const all = page.getByRole("button", { name: "Alle Joghurt zeigen" });
    const actions = page.getByRole("button", { name: "Aktionen für Joghurt" });
    const dialog = page.getByRole("dialog");
    await all.click();
    await expect(actions).toHaveCount(3);
    await shot(page, `inventory-batches-${view}`);
    if (view === "Bilder") {
      // Back closes the sheet and returns to the picture.
      await page.goBack();
      await expect(dialog).toBeHidden();
      await expect(all).toBeFocused();
      await all.click();
    }
    await actions.first().click();
    await dialog.getByRole("button", { name: "Prüfen" }).click();
    await expect(dialog.getByRole("button", { name: "Noch gut" })).toBeVisible();
    await dialog.getByRole("button", { name: "Später fragen" }).click();
    await expect(dialog).toBeHidden();
    if (view === "Bilder") {
      await expect(all).toBeFocused();
      await all.click();
    }

    // What someone takes out of one batch leaves the others alone.
    await actions.last().click();
    await dialog.getByRole("button", { name: "Aufessen" }).click();
    await expect(dialog).toBeHidden();
    await expect(row(page, "Joghurt").first()).toContainText("in 2 Teilen");
  });

for (const view of ["Liste", "Bilder"] as const)
  test(`a food keeps its date while its batches come and go, in the view ${view}`, async ({
    page,
  }) => {
    const id = await signIn(page);
    // The app asks for the stock again once what it has is 10 seconds old.
    const later = (await stopClock(page)).add({ seconds: 11 });
    const { fridge } = await placeIds(page, id);
    const food_id = await foodId(page, id, "Milch");
    const batch = (days: number) => ({
      type: "add",
      food_id,
      location_id: fridge,
      expires_on: day(days, later),
      date_kind: "use_by",
    });
    await sendCommands(page, id, [batch(1)]);
    await page.goto(`/h/${id}/inventory`);
    if (view === "Bilder") await page.getByRole("button", { name: "Als Bilder zeigen" }).click();
    const milk = row(page, "Milch").first();
    await expect(milk).toContainText("Verbrauchsdatum");

    // Someone else puts a second one in the fridge, and the open page hears of it.
    await sendCommands(page, id, [batch(6)]);
    await page.clock.setFixedTime(later.epochMilliseconds);
    await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
    await expect(milk).toContainText("in 2 Teilen");
    await expect(milk).toContainText("Morgen");
    if (view === "Bilder") return;

    // Opened, each batch has its own date. Once the later one is gone, the row says the date again.
    const batches = page.getByRole("button", { name: "Aktionen für Milch" });
    await page.getByRole("button", { name: "Alle Milch zeigen" }).click();
    await expect(batches).toHaveCount(2);
    await expect(milk).not.toContainText("Morgen");
    await batches.last().click();
    await page.getByRole("dialog").getByRole("button", { name: "Trinken" }).click();
    await expect(batches).toHaveCount(1);
    await expect(milk).toContainText("Morgen");
    await expect(milk).toContainText("Verbrauchsdatum");

    // Undo brings the other one back, below the row as before.
    await page.getByRole("button", { name: "Rückgängig" }).click();
    await expect(batches).toHaveCount(2);
    await expect(row(page, "Milch").filter({ hasText: "6 Tage" })).toBeVisible();
  });

test("Inventory can show pictures instead of rows, and this device remembers it", async ({
  page,
}) => {
  await stockedPlaces(page);
  await page.getByRole("button", { name: "Als Bilder zeigen" }).click();
  await page.reload();
  const back = page.getByRole("button", { name: "Als Liste zeigen" });
  await expect(back).toBeVisible();
  const [milk, yogurt] = [row(page, "Milch"), row(page, "Joghurt")];
  await expect(milk).toContainText("6 Tage");
  await shot(page, "inventory-pictures");
  // Pictures stand beside each other, rows one under the other.
  const top = async (part: Locator) => (await part.boundingBox())?.y;
  expect(await top(row(page, "Butter"))).toBe(await top(row(page, "Gurke")));

  // Places fold and categories filter as they do in the list.
  const shelf = page.getByRole("heading", { name: "Kühlschrank" }).getByRole("button");
  await shelf.click();
  await expect(milk).toBeHidden();
  await picker(page).click();
  await categorySheet(page)
    .getByRole("button", { name: /^Milchprodukte/ })
    .click();
  await expect(milk).toBeVisible();
  await expect(row(page, "Reis")).toBeHidden();
  await shot(page, "inventory-pictures-category");

  // A picture opens the food, and its "…" the same menu as a row's.
  await page.getByRole("button", { name: "Aktionen für Joghurt" }).click();
  await expect(page.getByRole("dialog", { name: "Joghurt" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  await yogurt.click();
  await expect(page.getByRole("heading", { name: "Joghurt" })).toBeVisible();
  await page.goBack();
  await back.click();
  await page.reload();
  await expect(page.getByRole("button", { name: "Als Bilder zeigen" })).toBeVisible();
});

/** The words and amounts in the rows and pictures of food that are cut off or lie over each other or
 * over a button. A row clips what leaves it, so the page itself never gets wider. */
const clashes = (page: Page) =>
  page.evaluate(async () => {
    const found: string[] = [];
    for (const cell of document.querySelectorAll<HTMLElement>(
      '.inventory-list > *, .inventory-pictures > *, [role="dialog"] .surface-group > *',
    )) {
      // A row off screen is not drawn.
      cell.scrollIntoView({ block: "center" });
      await new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn)));
      const parts: { what: string; box: DOMRect; button?: true }[] = [];
      const texts = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let text = texts.nextNode(); text; text = texts.nextNode()) {
        // The tile holds a picture and its count.
        if (!text.textContent?.trim() || text.parentElement?.closest(".sr-only, [data-tile]"))
          continue;
        const range = document.createRange();
        range.selectNodeContents(text);
        for (const box of range.getClientRects()) parts.push({ what: text.textContent, box });
      }
      for (const bars of cell.querySelectorAll('[role="img"]'))
        if (!bars.closest("[data-tile]"))
          parts.push({ what: "the level", box: bars.getBoundingClientRect() });
      const edge = cell.getBoundingClientRect();
      const name = cell.querySelector("a")?.textContent;
      for (const { what, box } of parts)
        if (
          box.left < edge.left - 0.5 ||
          box.right > edge.right + 0.5 ||
          box.bottom > edge.bottom + 0.5
        )
          found.push(`"${what}" is cut off in "${name}"`);
      for (const button of cell.querySelectorAll("button"))
        parts.push({ what: "the button", box: button.getBoundingClientRect(), button: true });
      parts.forEach((a, i) => {
        for (const b of parts.slice(i + 1)) {
          if (a.what === b.what || (a.button && b.button)) continue;
          const wide = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
          const high = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
          // The boxes of two lines of text reach a little into each other.
          if (wide > 1 && high > Math.min(a.box.height, b.box.height) * 0.4)
            found.push(`"${a.what}" and "${b.what}" overlap in "${name}"`);
        }
      });
    }
    return found;
  });

for (const text of ["ordinary", "doubled"] as const)
  for (const view of ["rows", "pictures"] as const)
    test(`every kind of food can be read in ${view} with ${text} text`, async ({ page }) => {
      const id = await signIn(page);
      const places = await placeIds(page, id);
      const lot = async (name: string, kind: string, days: number | null, more: object = {}) => ({
        type: "add",
        food_id: await foodId(page, id, name),
        location_id: places[kind],
        expires_on: days === null ? null : day(days),
        date_kind: "best_before",
        ...more,
      });
      await sendCommands(page, id, [
        await lot("Frischkäse", "fridge", -1),
        await lot("Paprika", "fridge", 3, { occurred_at: daysAgo(25) }),
        await lot("Joghurt", "fridge", 5, {
          variant: "Erdbeere mit Schokoladensplittern",
          units: 3,
        }),
        await lot("Milch", "fridge", 1, { date_kind: "use_by" }),
        await lot("Milch", "fridge", 9, { date_kind: "use_by" }),
        await lot("Hackfleisch", "fridge", -1, { date_kind: "use_by" }),
        await lot("Eier", "fridge", 12, { units: 10 }),
        await lot("Brot", "fridge", 4),
        await lot("Mehl", "pantry", null),
        await lot("Reis", "pantry", 300),
        {
          type: "freeze",
          lot: {
            food_id: await foodId(page, id, "Brot"),
            location_id: places.fridge,
            expires_on: day(4),
          },
          to_location_id: places.freezer,
          expires_on: day(90),
        },
      ]);
      if (text === "doubled") await doubleText(page);
      await page.goto(`/h/${id}/inventory`);
      if (view === "pictures")
        await page.getByRole("button", { name: "Als Bilder zeigen" }).click();
      else await page.getByRole("button", { name: "Alle Milch zeigen" }).click();
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 844 });
        for (const [name, says] of [
          ["Milch", "in 2 Teilen"],
          ["Hackfleisch", "Abgelaufen"],
          ["Paprika", "Unsicher"],
          ["Brot", "Eingefroren heute"],
          ["Mehl", "Ohne Datum"],
        ] as const)
          await expect(row(page, name).first()).toContainText(says);
        await expect(page.getByText("10 Stück", { exact: true })).toBeVisible();
        // The button that opens the categories keeps its words whole, whatever stands beside it.
        expect((await picker(page).boundingBox())?.height).toBeLessThan(
          text === "doubled" ? 130 : 50,
        );
        expect.soft(await clashes(page), `${width} px`).toEqual([]);
        if (SHOTS)
          for (const name of ["Hackfleisch", "Eier", "Mehl"]) {
            await row(page, name).evaluate((el) => el.scrollIntoView({ block: "center" }));
            await shot(page, `inventory-fit-${name}-${view}-${text}-${width}`);
          }
        const beyond = text === "ordinary" ? "" : "header";
        expect(await outside(page, beyond)).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
        if (view === "pictures") {
          await page.getByRole("button", { name: "Alle Milch zeigen" }).click();
          await expect(page.getByRole("dialog", { name: "Milch" })).toBeVisible();
          expect.soft(await clashes(page), `batches at ${width} px`).toEqual([]);
          expect.soft(await outside(page, beyond), `batches at ${width} px`).toEqual([]);
          await shot(page, `inventory-picture-batches-${text}-${width}`);
          await page.keyboard.press("Escape");
        }
      }
    });

test("the food nobody is sure about stays on top while places fold", async ({ page }) => {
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
  const shelf = page.getByRole("heading", { name: "Kühlschrank" }).getByRole("button");
  const top = async (part: Locator) => (await part.boundingBox())?.y ?? Number.NaN;
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`/h/${id}/inventory`);
    await expect(unsure).toBeVisible();
    const before = await top(unsure);
    expect(await top(picker(page))).toBeGreaterThan(before);
    await shot(page, `inventory-unsure-${width}`);
    await shelf.click();
    await expect(row(page, "Paprika")).toBeHidden();
    await expect(unsure).toBeVisible();
    // Nothing is wider than the phone.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await shelf.click();
  }
});

/** What reaches past the left or right edge of the phone, and the words that reach out of the shape
 * drawn behind them, as in the round corner of a pill. The row of places is left out, as it scrolls
 * sideways on purpose, and so are text that ends in an ellipsis, the number in the small circle on the
 * corner of a tile, and whatever `beyond` matches. */
const outside = (page: Page, beyond: string) =>
  page.evaluate((beyond) => {
    const found: string[] = [];
    const past = ({ left, right }: DOMRect) => left < -0.5 || right > innerWidth + 0.5;
    // A sheet covers the page, so while one is open it is what has to fit.
    const main = (document.querySelector('[role="dialog"]') ??
      document.querySelector("main")) as HTMLElement;
    const skipped = `.storage-filters, .sr-only, .truncate, .bg-brand.absolute${beyond && `, ${beyond}`}`;
    const wide = document.documentElement.scrollWidth;
    if (wide > innerWidth && !beyond) found.push(`the page is ${wide} px wide`);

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
    const texts = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
    for (let text = texts.nextNode(); text; text = texts.nextNode()) {
      if (text.parentElement?.closest(skipped)) continue;
      const range = document.createRange();
      range.selectNodeContents(text);
      const lines = [...range.getClientRects()];
      if (lines.some(past)) found.push(`"${text.textContent}"`);
      for (let el = text.parentElement; el && el !== main; el = el.parentElement) {
        const shape = el;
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
  }, beyond);

/** No name takes more lines than one of the widest letters. */
const WIDEST = Array(6).fill("WWWWWWWWW").join(" ");

const LONG_NAMES = {
  Deutsch: {
    // As long as a name may be, 60 characters for a category and 40 for a place, or nearly.
    categories: [
      "Glutenfreie Lebensmittel und Backzutaten für unsere 2 Kinder",
      "Weihnachtsplätzchenbackzutatenaufbewahrungsdosensammelsurium",
      WIDEST,
    ],
    places: ["Gemeinschaftskellervorratskühlschranktür", "Kühlschrank in der Küche der Großeltern"],
    all: /^Alle · /,
    place: "Ort",
    category: "Kategorie",
    every: "Alle Kategorien",
    unsure: /wir unsicher sind/,
    due: "1 fällig",
    useBy: "Verbrauchsdatum",
    toCheck: "1 prüfen",
  },
  English: {
    categories: [
      "Gluten-free groceries and baking ingredients for our 2 girls",
      "Christmascookiebakingingredientsandhomemadegingerbreadhouses",
      WIDEST,
    ],
    places: ["Grandparentscountrysidehouserefrigerator", "Refrigerator at our grandparents' house"],
    all: /^All · /,
    place: "Location",
    category: "Category",
    every: "All categories",
    unsure: /we are not sure about/,
    due: "1 due",
    useBy: "use by",
    toCheck: "1 to check",
  },
} as const;

for (const [language, words] of Object.entries(LONG_NAMES))
  for (const [width, text] of [
    [320, "ordinary"],
    [390, "ordinary"],
    [320, "doubled"],
    [390, "doubled"],
  ] as const)
    test(`the longest names of categories and places can be read at ${width} px with ${text} text, in ${language}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      const id = await signIn(page);
      const now = await stopClock(page);
      if (language === "English") {
        await page.goto(`/h/${id}/settings`);
        await chooseLanguage(page, language);
      }
      const places = await placeIds(page, id);
      const rename = async (kind: string, name: string) => {
        const renamed = await page.request.patch(
          `/api/households/${id}/locations/${places[kind]}`,
          {
            headers: { origin: new URL(page.url()).origin },
            data: { name },
          },
        );
        expect(renamed.ok()).toBe(true);
      };
      const categories = words.categories.map((name) => ({ id: crypto.randomUUID(), name }));
      const foods = categories.map((category, i) => ({
        type: "create_food",
        id: crypto.randomUUID(),
        name: ["Kekse", "Mehl", "Tee"][i],
        category: category.id,
        location_kind: "pantry",
      }));
      const add = (food: number, kind: string, days: number, ago: number) => ({
        type: "add",
        food_id: foods[food]?.id,
        location_id: places[kind],
        expires_on: day(days, now),
        date_kind: days === 0 ? "use_by" : "best_before",
        occurred_at: daysAgo(ago, now),
      });
      // The fridge asks to check what has passed, the pantry holds something to use up today, and
      // one of them has not been seen for weeks.
      await sendCommands(page, id, [
        ...categories.map((category) => ({ type: "create_category", ...category })),
        ...foods,
        add(0, "fridge", -1, 25),
        add(1, "fridge", 200, 0),
        add(2, "fridge", 200, 0),
        add(0, "pantry", 0, 0),
        add(1, "pantry", 200, 0),
        add(2, "pantry", 200, 0),
      ]);

      const chooser = page.getByRole("button", { name: `${words.category}: ` });
      const choices = page.getByRole("dialog", { name: words.category, exact: true });
      const choose = async (name: string) => {
        await choices.getByRole("button", { name }).click();
        await expect(choices).toBeHidden();
        await expect(chooser).toHaveText(`${words.category}: ${name}`);
      };
      const group = page.getByRole("group", { name: words.place, exact: true });
      const heading = (name: string) => page.getByRole("heading", { name }).getByRole("button");
      const beyond = text === "doubled" ? "header" : "";
      if (text === "doubled") await doubleText(page);
      for (const [fridge, pantry] of [words.places, words.places.toReversed()] as const) {
        await rename("fridge", fridge as string);
        await rename("pantry", pantry as string);
        const fits = async (state: string) =>
          expect.soft(await outside(page, beyond), `${state}, ${fridge}`).toEqual([]);
        await page.goto(`/h/${id}/inventory`);
        await expect(page.locator("html")).toHaveCSS(
          "font-size",
          text === "doubled" ? "32px" : "16px",
        );
        await expect(page.getByRole("link", { name: words.unsure })).toBeVisible();
        // The saved names come first, and the second round only swaps the two.
        await expect(group.locator('[data-storage="fridge"]')).toHaveAccessibleName(
          `${fridge} · 3`,
        );
        await expect(heading(fridge as string)).toBeVisible();
        await fits("sheet closed");
        // Room for a word or two of what someone looks for.
        const search = await page.getByRole("searchbox").boundingBox();
        expect.soft(search?.width, "the search field").toBeGreaterThan(100);

        await chooser.click();
        await expect(choices.getByRole("button", { pressed: true })).toHaveText(words.every);
        await fits("sheet open");
        for (const name of words.categories) {
          await choose(name);
          // The list follows the filter a moment later.
          await expect(heading(fridge as string)).toBeHidden();
          await fits(`category ${name}`);
          await group.getByRole("button", { name: fridge }).click();
          await expect(page.getByRole("heading", { name: pantry })).toBeHidden();
          await fits(`category ${name} and a place`);
          await group.getByRole("button", { name: words.all }).click();
          await chooser.click();
          await expect(choices.getByRole("button", { pressed: true })).toContainText(name);
          await fits(`category ${name}, sheet open`);
        }
        await choose(words.every);
        await expect(heading(fridge as string)).toBeVisible();
        await group.getByRole("button", { name: fridge }).click();
        await expect(heading(fridge as string)).toBeHidden();
        await fits("a place");
        await group.getByRole("button", { name: words.all }).click();

        for (const [name, ...said] of [
          [fridge, words.toCheck],
          [pantry, words.due, words.useBy],
        ] as const) {
          const badge = said.join(", ");
          const fold = heading(name as string);
          await fold.click();
          await expect(fold).toHaveAccessibleName(`${name} · 3 · ${badge}`);
          await fits(`folded with "${badge}"`);
          for (const part of [
            fold.getByText("3", { exact: true }),
            ...said.map((part) => fold.getByText(part)),
            fold.locator("svg.disclosure-chevron"),
          ]) {
            const box = await part.boundingBox();
            expect.soft(box?.x, `${badge}, ${name}`).toBeGreaterThanOrEqual(0);
            expect
              .soft((box?.x ?? 0) + (box?.width ?? 0), `${badge}, ${name}`)
              .toBeLessThanOrEqual(width);
          }
          await fold.click();
        }
      }
    });
