import { expect, type Page, test } from "@playwright/test";
import {
  day,
  daysAgo,
  foodId,
  fridge,
  holdAnswer,
  pickCategory,
  sendCommands,
  signIn,
} from "./support";

async function addIngredient(page: Page, food: string, amount = "", staple = false) {
  await page.getByLabel("Neue Zutat").fill(food);
  if (amount) await page.getByLabel("Menge", { exact: true }).fill(amount);
  if (staple) await page.getByRole("switch", { name: "Immer da", exact: true }).click();
  await page.getByRole("option", { name: food, exact: true }).click();
}

test("write a recipe, see what is at home, cook it and keep the leftovers", async ({ page }) => {
  const householdId = await signIn(page);
  const location = await fridge(page, householdId);
  const add = async (name: string, expiresIn: number, units = 1) => ({
    type: "add",
    food_id: await foodId(page, householdId, name),
    location_id: location,
    expires_on: day(expiresIn),
    date_kind: "best_before",
    units,
  });
  await sendCommands(page, householdId, [await add("Hackfleisch", 0), await add("Tomaten", 2, 4)]);

  await page.getByRole("link", { name: "Rezepte" }).click();
  await expect(page.getByText("Dein erstes Rezept")).toBeVisible();
  await page.getByRole("link", { name: "Rezept anlegen" }).click();

  await expect(page.getByRole("button", { name: "Rezept speichern" })).toBeDisabled();
  await page.getByLabel("Rezeptname").fill("Bolognese");
  const kitchen = page.getByRole("group", { name: "Aus deinem Vorrat" });
  const mince = kitchen.getByRole("button", { name: "Hackfleisch hinzufügen" });
  await mince.click();
  await expect(mince).toHaveCount(0);
  await page.getByLabel("Menge für Hackfleisch").fill("500 g");
  await addIngredient(page, "Tomaten", "4");
  await addIngredient(page, "Parmesan", "50 g");
  await addIngredient(page, "Salz", "", true);
  await expect(page.getByLabel("Menge für Hackfleisch")).toHaveValue("500 g");
  await page.getByRole("button", { name: "Speichern" }).click();

  await expect(page.getByRole("heading", { name: "Bolognese" })).toBeVisible();
  await expect(page.getByText("2 von 3 zu Hause")).toBeVisible();
  await expect(page.locator("header:has(h1) [data-tile]")).toHaveCount(3);
  await page.getByRole("button", { name: "Rezept bearbeiten" }).click();
  await expect(page.getByLabel("Rezeptname")).toHaveValue("Bolognese");
  await expect(page.getByLabel("Menge für Hackfleisch")).toHaveValue("500 g");
  await expect(page.getByRole("button", { name: "Rezept löschen" })).toBeInViewport();
  await page.getByRole("button", { name: "Speichern" }).click();
  await page.getByRole("button", { name: "Parmesan auf die Einkaufsliste" }).click();
  await expect(page.getByText("Parmesan steht auf der Einkaufsliste")).toBeVisible();

  await page.getByRole("button", { name: "Zurück", exact: true }).click();
  await expect(page.getByText("Verbraucht, was bald abläuft")).toBeVisible();
  const featured = page.getByRole("link", { name: /Heute kochen.*Bolognese/ });
  await expect(featured).toContainText("Parmesan");
  await expect(featured.locator("[data-tile]")).toHaveCount(3);
  await page.getByRole("link", { name: "Zuhause" }).click();
  await expect(page.getByText("Heute kochen")).toBeVisible();
  await page.getByRole("link", { name: /Zum Rezept/ }).click();

  await page.getByRole("button", { name: "Das koche ich" }).click();
  const sheet = page.getByRole("dialog");
  await expect(
    sheet.getByRole("group", { name: "Hackfleisch" }).getByRole("button", { name: "Alles weg" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(sheet.getByRole("switch", { name: /Reste aufheben/ })).toBeChecked();
  await sheet.getByRole("button", { name: "Fertig gekocht" }).click();

  await expect(page.getByText("Bolognese gekocht")).toBeVisible();
  await expect(page.getByRole("link", { name: /^Hackfleisch / })).toBeHidden();
  const leftovers = page.getByRole("link", {
    name: "Selbst gemacht Bolognese Verbrauchsdatum ~3 Tage",
  });
  await expect(leftovers).toBeVisible();
  await expect(leftovers).toHaveAccessibleDescription(/Kühlschrank 1 Portion/);
  await expect(page.getByText("Heute kochen")).toBeHidden();
});

test("do I have: yes, no, probably, and a kind of food", async ({ page }) => {
  const householdId = await signIn(page);
  const location = await fridge(page, householdId);
  const eggs = await foodId(page, householdId, "Eier");
  const butter = await foodId(page, householdId, "Butter");
  const cream = await foodId(page, householdId, "Sahne");
  const lot = (food_id: string, expires_on: string) => ({
    food_id,
    location_id: location,
    expires_on,
  });
  await sendCommands(page, householdId, [
    { type: "add", ...lot(eggs, day(10)), date_kind: "best_before", units: 6 },
    {
      type: "add",
      ...lot(butter, day(20)),
      date_kind: "best_before",
      occurred_at: daysAgo(60),
    },
    { type: "add", ...lot(cream, day(5)), date_kind: "use_by" },
  ]);
  await sendCommands(page, householdId, [{ type: "use_up", lot: lot(cream, day(5)) }]);
  await sendCommands(page, householdId, [{ type: "shopping_remove", food_id: cream }]);

  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  await page.getByRole("link", { name: "Hab ich noch …?" }).click();
  const search = page.getByRole("searchbox");
  await expect(search).toBeFocused();

  await search.fill("Eier");
  await expect(page.getByText("Ja, 6 × Eier")).toBeVisible();

  await search.fill("Sahne");
  await expect(page.getByText("Nichts mehr da: Sahne")).toBeVisible();
  await page.getByRole("button", { name: "Auf die Einkaufsliste" }).click();
  await expect(page.getByRole("link", { name: "Steht auf der Einkaufsliste" })).toBeVisible();

  await search.fill("Butter");
  await expect(page.getByText("Wahrscheinlich")).toBeVisible();
  await page.getByRole("button", { name: "Noch da" }).click();
  await expect(page.getByText("Ja, 1 × Butter")).toBeVisible();

  await page.getByRole("button", { name: "Leeren" }).click();
  await page.getByRole("link", { name: /Milchprodukte & Eier/ }).click();
  await expect(page.getByRole("heading", { name: "Milchprodukte & Eier" })).toBeVisible();
  await expect(page.getByText("Eier", { exact: true })).toBeVisible();
  await expect(page.getByText("Butter", { exact: true })).toBeVisible();

  await page.getByRole("link", { name: "Zuhause" }).click();
  await page.getByRole("link", { name: "Haushalt und Einstellungen" }).click();
  await page.getByRole("button", { name: "Zurück zur Startseite" }).click();
  await expect(page).toHaveURL(new RegExp(`/h/${householdId}$`));
});

test("two draft ingredients share one category and are saved with their recipe", async ({
  page,
}) => {
  const id = await signIn(page);
  await page.getByRole("link", { name: "Rezepte" }).click();
  await page.getByRole("link", { name: "Rezept anlegen" }).click();
  await page.getByLabel("Rezeptname").fill("Reiseteller");
  const product = page.getByRole("region", { name: "Neues Produkt" });
  const ingredient = page.getByLabel("Neue Zutat");
  const categories = product.getByLabel("Kategorie", { exact: true });
  await ingredient.fill("Xqz Reisemix");
  await page.getByRole("option", { name: /^Neu: / }).click();
  await categories.click();
  await page
    .getByRole("dialog", { name: "Kategorie auswählen" })
    .getByRole("button", { name: "Kategorie hinzufügen" })
    .click();
  const createSheet = page.getByRole("dialog", { name: "Kategorie hinzufügen" });
  await createSheet.getByLabel("Name der Kategorie").fill("Reiseproviant");
  await createSheet.getByRole("button", { name: "Speichern" }).click();
  const key = await categories.getAttribute("data-category");
  expect(key).toBeTruthy();
  await product.getByRole("button", { name: "Anlegen & wählen" }).click();
  await ingredient.fill("Xqz Reisebrot");
  await page.getByRole("option", { name: /^Neu: / }).click();
  await pickCategory(page, product, "Reiseproviant");
  await expect(categories).toHaveAttribute("data-category", key ?? "");
  await product.getByRole("button", { name: "Anlegen & wählen" }).click();
  const catalog = async () => (await page.request.get(`/api/households/${id}/foods`)).json();
  expect((await catalog()).categories).not.toContainEqual(expect.objectContaining({ key }));
  const saved = page.waitForResponse((r) => r.url().endsWith("/commands"));
  await page.getByRole("button", { name: "Speichern" }).click();
  const response = await saved;
  expect(
    response
      .request()
      .postDataJSON()
      .map((c: { type: string }) => c.type),
  ).toEqual(["create_category", "create_food", "create_food", "save_recipe"]);
  expect(
    (await catalog()).foods.filter((f: { category: string }) => f.category === key),
  ).toHaveLength(2);
  await expect(page.getByRole("heading", { name: "Reiseteller" })).toBeVisible();
});

test("Enter and Save commit the first eligible ingredient for the same query", async ({ page }) => {
  const id = await signIn(page);
  const [milk, uht] = await Promise.all([foodId(page, id, "Milch"), foodId(page, id, "H-Milch")]);
  await page.getByRole("link", { name: "Rezepte" }).click();
  await page.getByRole("link", { name: "Rezept anlegen" }).click();
  await page.getByLabel("Rezeptname").fill("Milchvergleich");
  const ingredient = page.getByLabel("Neue Zutat");
  await ingredient.fill("milch");
  const selected = page.getByRole("option", { selected: true });
  await expect(selected).toHaveAccessibleName("Milch");
  await ingredient.press("Enter");
  await ingredient.fill("milch");
  await expect(selected).toHaveAccessibleName("H-Milch");
  const saved = page.waitForRequest(
    (request) => request.url().endsWith("/commands") && request.method() === "POST",
  );
  await page.getByRole("button", { name: "Speichern" }).click();
  expect((await saved).postDataJSON()).toContainEqual(
    expect.objectContaining({
      type: "save_recipe",
      ingredients: [
        expect.objectContaining({ food_id: milk }),
        expect.objectContaining({ food_id: uht }),
      ],
    }),
  );
  await expect(page.getByRole("heading", { name: "Milchvergleich" })).toBeVisible();
});

test("a narrow recipe editor supports quick picks, keyboard selection and inline changes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 500 });
  await signIn(page);
  await page.getByRole("link", { name: "Rezepte" }).click();
  await page.getByRole("link", { name: "Rezept anlegen" }).click();
  const title = page.getByLabel("Rezeptname");
  await title.fill("Frühstück");
  await title.press("Enter");
  const search = page.getByRole("combobox", { name: "Neue Zutat" });
  await expect(search).toBeFocused();
  await page.getByRole("button", { name: "Eier hinzufügen" }).click();
  const amount = page.getByLabel("Menge für Eier");
  await amount.fill("4");
  await amount.press("Enter");
  await expect(search).toBeFocused();
  await search.fill("milch");
  const selected = page.getByRole("option", { selected: true });
  await expect(selected).toHaveAccessibleName("Milch");
  await search.press("ArrowDown");
  await expect(selected).toHaveAccessibleName("H-Milch");
  await expect(selected).toBeInViewport({ ratio: 1 });
  await search.press("Enter");
  await page.getByLabel("Menge für H-Milch").fill("100 ml");
  const staple = page.getByRole("switch", { name: "H-Milch immer da" });
  await staple.click();
  await expect(staple).toBeChecked();
  await page.getByRole("button", { name: "Eier entfernen" }).click();
  await expect(amount).toHaveCount(0);
  await search.fill("Butter");
  await search.press("Escape");
  await expect(search).toHaveValue("");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.getByRole("button", { name: "Rezept speichern" }).click();
  await expect(page.getByRole("heading", { name: "Frühstück" })).toBeVisible();
  await expect(page.getByText("H-Milch", { exact: true })).toBeVisible();
  await expect(page.getByText("Butter", { exact: true })).toHaveCount(0);
});

test("Save includes a newly named ingredient in the same request as the recipe", async ({
  page,
}) => {
  const id = await signIn(page);
  await page.goto(`/h/${id}/recipe/new`);
  await page.getByLabel("Rezeptname").fill("Reisesuppe");
  const search = page.getByLabel("Neue Zutat");
  await search.fill("Xqz Reisemix");
  await search.press("ArrowUp");
  await expect(page.getByRole("option", { selected: true })).toHaveAccessibleName(
    /^Neu: .*Reisemix/,
  );
  await page.getByRole("button", { name: "Rezept speichern" }).click();
  const product = page.getByRole("region", { name: "Neues Produkt" });
  await pickCategory(page, product, "Backzutaten");
  const saved = page.waitForRequest(
    (request) => request.url().endsWith("/commands") && request.method() === "POST",
  );
  await product.getByRole("button", { name: "Anlegen & wählen" }).click();
  const commands = (await saved).postDataJSON();
  expect(commands).toEqual([
    expect.objectContaining({ type: "create_food", name: "Xqz Reisemix" }),
    expect.objectContaining({
      type: "save_recipe",
      ingredients: [expect.objectContaining({ food_id: commands[0].id })],
    }),
  ]);
  await expect(page.getByRole("heading", { name: "Reisesuppe" })).toBeVisible();
  await page.goBack();
  await expect(page.getByLabel("Rezeptname")).toBeHidden();
  expect(new URL(page.url()).pathname).not.toContain("/recipe/");
});

/** Opens a recipe that takes one of the six tomatoes at home. */
async function openTomatoSoup(page: Page) {
  const id = await signIn(page);
  const food_id = await foodId(page, id, "Tomaten");
  await sendCommands(page, id, [
    {
      type: "add",
      food_id,
      location_id: await fridge(page, id),
      expires_on: day(2),
      date_kind: "best_before",
      units: 6,
    },
    {
      type: "save_recipe",
      recipe_id: crypto.randomUUID(),
      name: "Tomatensuppe",
      servings: 2,
      ingredients: [{ food_id, amount: "1", staple: false }],
    },
  ]);
  await page.goto(`/h/${id}/recipes`);
  await page.getByRole("link", { name: /Tomatensuppe/ }).click();
  await expect(page.getByRole("button", { name: "Das koche ich" })).toBeVisible();
  return id;
}

/** Opens the cook sheet on a phone that has to load Home first. */
async function cookFarFromHome(page: Page) {
  const id = await openTomatoSoup(page);
  let loadHome = () => {};
  const held = new Promise<void>((resolve) => {
    loadHome = resolve;
  });
  await page.route(/_tabs\/index\.tsx\?tsr-split/, async (route) => {
    await held;
    await route.continue();
  });
  await page.reload();
  await page.getByRole("button", { name: "Das koche ich" }).click();
  return {
    cooked: page.getByRole("button", { name: "Fertig gekocht" }),
    loadHome: () => loadHome(),
    /** The units of each lot at home: soup, then tomatoes. */
    stock: async () => {
      const { lots } = await (await page.request.get(`/api/households/${id}/stock`)).json();
      return lots.map((lot: { units: number }) => lot.units).toSorted();
    },
  };
}

test("a recipe is cooked once, however often it is tapped while Home loads", async ({ page }) => {
  const { cooked, loadHome, stock } = await cookFarFromHome(page);
  await cooked.dblclick({ force: true });
  await expect(page.getByText("Tomatensuppe gekocht")).toBeVisible();
  await cooked.focus();
  await page.keyboard.press("Enter");
  await expect(cooked).toBeFocused();
  loadHome();
  await expect(page.getByRole("link", { name: /Selbst gemacht Tomatensuppe/ })).toBeVisible();
  await expect.poll(stock, "one portion of soup, five tomatoes").toEqual([1, 5]);
});

test("a recipe can be cooked again once it was undone while Home loads", async ({ page }) => {
  const { cooked, loadHome, stock } = await cookFarFromHome(page);
  await cooked.press("Enter");
  await expect(cooked).toBeDisabled();
  await expect(cooked).toBeFocused();
  await expect.poll(stock, "one portion of soup, five tomatoes").toEqual([1, 5]);
  const undo = await holdAnswer(page);
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await undo.arrived();
  await expect(cooked, "the server can still refuse the undo").toBeDisabled();
  undo.answer();
  await expect(cooked).toBeEnabled();
  await expect.poll(stock, "all six tomatoes").toEqual([6]);
  await cooked.click();
  await expect(cooked).toBeDisabled();
  loadHome();
  await expect.poll(stock, "one portion of soup, five tomatoes").toEqual([1, 5]);
});

test("a double tap on Speichern leads back to the recipe, not past it", async ({ page }) => {
  await openTomatoSoup(page);
  await page.getByRole("button", { name: "Rezept bearbeiten" }).click();
  await expect(page.getByLabel("Rezeptname")).toHaveValue("Tomatensuppe");
  // By id, because a save whose answer was lost is sent again.
  const saves = new Set<string>();
  page.on("request", (request) => {
    if (!request.url().endsWith("/commands")) return;
    for (const { type, id } of request.postDataJSON()) if (type === "save_recipe") saves.add(id);
  });
  await page.getByRole("button", { name: "Speichern" }).dblclick({ force: true });
  await expect(page.getByLabel("Rezeptname")).toBeHidden();
  await expect(page.getByRole("button", { name: "Das koche ich" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Das koche ich" })).toBeVisible();
  expect(saves.size).toBe(1);
});

test("a double tap that saves a recipe together with a new food leads to the recipe", async ({
  page,
}) => {
  // Here "Anlegen & wählen" lies right over "Speichern".
  await page.setViewportSize({ width: 390, height: 844 });
  await openTomatoSoup(page);
  await page.getByRole("button", { name: "Rezept bearbeiten" }).click();
  await expect(page.getByLabel("Rezeptname")).toHaveValue("Tomatensuppe");
  const search = page.getByLabel("Neue Zutat");
  await search.fill("Xqz Reisemix");
  await search.press("ArrowUp");
  await expect(page.getByRole("option", { selected: true })).toHaveAccessibleName(
    /^Neu: .*Reisemix/,
  );
  await page.getByRole("button", { name: "Speichern" }).click();
  const product = page.getByRole("region", { name: "Neues Produkt" });
  await pickCategory(page, product, "Backzutaten");
  // Under another name than the search still says.
  await product.getByLabel("Name", { exact: true }).fill("Backteig");
  await product.getByRole("button", { name: "Anlegen & wählen" }).dblclick();
  await expect(page.getByLabel("Rezeptname")).toBeHidden();
  await expect(page.getByRole("button", { name: "Das koche ich" })).toBeVisible();
  await expect(page.getByText("Backteig", { exact: true })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/recipes$/);
});
