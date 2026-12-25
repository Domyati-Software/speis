import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  addMember,
  chooseLanguage,
  day,
  daysAgo,
  fakePush,
  foodId,
  fridge,
  monthName,
  readReceipt,
  seedLivedInHousehold,
  sendCommands,
  signIn,
} from "./support";

const eat = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const stock = (page: Page) => page.getByRole("link", { name: /^Vorrat \d+ Sachen? zu Hause/ });
/** The tile of the month `months` before this one. */
const month = (page: Page, months = 0) =>
  page.getByRole("link", { name: new RegExp(`^${monthName(months)} `) });
/** Where a part of Home sits on the page. */
async function box(part: Locator) {
  const found = await part.boundingBox();
  if (!found) throw new Error("Home is missing a part");
  return found;
}
const range = (page: Page, name: string) =>
  page.getByRole("group", { name: "Zeitraum" }).getByRole("button", { name, exact: true });

test("the first screen names the household and answers what to eat, what is at home and how the month goes", async ({
  page,
}) => {
  const id = await signIn(page, `Alex ${crypto.randomUUID().slice(0, 8)}`);
  await seedLivedInHousehold(page, id);
  await page.goto(`/h/${id}`);
  const home = page.getByRole("link", { name: "Zuhause", exact: true });
  await expect(home).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Alex's Zuhause");
  await expect(page.getByRole("heading", { name: "Bald essen · 5", exact: true })).toBeVisible();
  await expect(page.getByText("2 Sachen heute aufbrauchen", { exact: true })).toBeVisible();

  // Three lots with their action, the stock and the month fit above the tabs without scrolling.
  const tabs = await page.getByRole("navigation", { name: "Hauptmenü" }).boundingBox();
  for (const answer of [
    eat(page, "Aufessen · Hähnchenbrust"),
    eat(page, "Aufessen · Joghurt"),
    eat(page, "Trinken · Milch"),
    stock(page),
    month(page),
  ]) {
    const box = await answer.boundingBox();
    expect(box && tabs && box.y + box.height <= tabs.y).toBe(true);
  }
  await expect(eat(page, "Aufessen · Paprika")).toBeHidden();
  await expect(stock(page)).toHaveAccessibleName(
    "Vorrat 20 Sachen zu Hause Kühlschrank 8 Gefrierfach 4 Vorratskammer 8",
  );
  await expect(month(page)).toHaveAccessibleName(
    `${monthName()} ~14,44 € gespart 5 gegessen 1 eingefroren 1 weggeworfen`,
  );

  // Drinking the milk is one tap, and the figures follow.
  await eat(page, "Trinken · Milch").click();
  await expect(eat(page, "Trinken · Milch")).toBeHidden();
  await expect(page.getByRole("heading", { name: "Bald essen · 4", exact: true })).toBeVisible();
  await expect(stock(page)).toHaveAccessibleName(
    "Vorrat 19 Sachen zu Hause Kühlschrank 7 Gefrierfach 4 Vorratskammer 8",
  );
  await expect(month(page)).toHaveAccessibleName(/ ~15,73\s€ gespart 6 gegessen /);
  await page.getByRole("button", { name: "Rückgängig", exact: true }).click();
  await expect(eat(page, "Trinken · Milch")).toBeVisible();

  // Throwing the chicken away stays on Home too.
  await page.getByRole("button", { name: "Aktionen für Hähnchenbrust", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Aktionen für Hähnchenbrust" })
    .getByRole("button", { name: "Wegwerfen", exact: true })
    .click();
  await expect(page.getByText("Hähnchenbrust weggeworfen", { exact: true })).toBeVisible();
  await expect(page).toHaveURL(`/h/${id}`);
  await expect(month(page)).toHaveAccessibleName(/ 5 gegessen 1 eingefroren 2 weggeworfen$/);
  await page.getByRole("button", { name: "Rückgängig", exact: true }).click();
  await expect(month(page)).toHaveAccessibleName(/ 5 gegessen 1 eingefroren 1 weggeworfen$/);

  await page.getByRole("button", { name: "Alle 5 ansehen", exact: true }).click();
  await expect(eat(page, "Aufessen · Sahne")).toBeVisible();

  // Each tile opens the page behind its figure.
  await stock(page).click();
  await expect(page).toHaveURL(`/h/${id}/inventory`);
  await home.click();
  await page
    .getByRole("link", { name: "Einkaufsliste 7 offen Toastbrot, Tomaten, Spülmittel …" })
    .click();
  await expect(page).toHaveURL(`/h/${id}/shopping`);
  await home.click();
  await month(page).click();
  await expect(page.getByRole("heading", { name: "Eure Bilanz" })).toBeVisible();
  await expect(range(page, "Monat")).toHaveAttribute("aria-pressed", "true");
  await page.goto(`/h/${id}/settings`);
  await expect(page.getByRole("link", { name: "Eure Bilanz & Weggeworfen" })).toBeVisible();
  await expect(month(page)).toBeHidden();
});

test("the statistics name their period and each preview opens the report", async ({ page }) => {
  const id = await signIn(page);
  await seedLivedInHousehold(page, id);
  await page.goto(`/h/${id}`);
  await expect(
    page.getByText(
      `Diese Woche 5 Sachen gerettet. Bisher 2 weniger weggeworfen als im ganzen ${monthName(1)}.`,
      { exact: true },
    ),
  ).toBeVisible();

  const trend = page.getByRole("article").filter({ hasText: "Verlauf" });
  const opensTrend = trend.getByRole("link", {
    name: `Verlauf · ${monthName(4)} – ${monthName()}`,
    exact: true,
  });
  await expect(opensTrend).toBeVisible();
  await expect(
    trend.getByText("In 5 Monaten ~32,66 € gerettet und ~18,01 € weggeworfen", { exact: true }),
  ).toBeVisible();
  await expect(trend.getByRole("listitem")).toHaveText([
    new RegExp(`${monthName(4)}: ~2,87\\s€ gerettet und ~0,89\\s€ weggeworfen$`),
    new RegExp(`${monthName(3)}: ~5,49\\s€ gerettet und ~1,79\\s€ weggeworfen$`),
    new RegExp(`${monthName(2)}: ~5,98\\s€ gerettet und ~6,97\\s€ weggeworfen$`),
    new RegExp(`${monthName(1)}: ~3,88\\s€ gerettet und ~7,47\\s€ weggeworfen$`),
    new RegExp(`${monthName()}: ~14,44\\s€ gerettet und ~0,89\\s€ weggeworfen$`),
  ]);

  const saves = page.getByRole("article").filter({ hasText: "Größte Rettungen" });
  await expect(saves.locator("[data-motion]")).toHaveText([
    /^Lachs.* · Gegessen4,99\s€$/,
    /^×2Schinken.* · Gegessen4,38\s€$/,
    /^Brot.* · Eingefroren3,29\s€$/,
  ]);
  const wasted = page.getByRole("article").filter({ hasText: "Am häufigsten weggeworfen" });
  await expect(wasted.locator("[data-motion]")).toHaveText([
    "TomatenMeist 2 Tage nach dem Einkauf−12,45 €2-mal",
    "SpinatMeist 2 Tage nach dem Einkauf−1,99 €1-mal",
    "GurkeGeöffnet, dann vergessen−0,89 €1-mal",
  ]);

  const home = page.getByRole("link", { name: "Zuhause", exact: true });
  await opensTrend.click();
  await expect(page.getByRole("heading", { name: "Eure Bilanz" })).toBeVisible();
  await expect(range(page, "Monat")).toHaveAttribute("aria-pressed", "true");
  await home.click();
  await saves
    .getByRole("link", { name: "Größte Rettungen · letzte 3 Monate", exact: true })
    .click();
  await expect(range(page, "3 Monate")).toHaveAttribute("aria-pressed", "true");
  await home.click();
  await wasted
    .getByRole("link", { name: "Am häufigsten weggeworfen · letzte 3 Monate", exact: true })
    .click();
  await expect(range(page, "3 Monate")).toHaveAttribute("aria-pressed", "true");
  await home.click();
  // Receipts are what was scanned, so the row says so and never calls it the household's spending.
  await page
    .getByRole("link", {
      name: `Kassenbons im ${monthName()} Nur was mit Bon ins Haus kam. 38,31 €`,
      exact: true,
    })
    .click();
  await expect(page.getByRole("heading", { name: "Eure Bilanz" })).toBeVisible();
  await home.click();
  await page.getByRole("link", { name: "Bericht ansehen", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Eure Bilanz" })).toBeVisible();
});

test("a reload brings what happened on another device into the statistics too", async ({
  page,
}) => {
  const id = await signIn(page);
  await seedLivedInHousehold(page, id);
  await page.goto(`/h/${id}`);
  const spinach = page
    .getByRole("article")
    .filter({ hasText: "Am häufigsten weggeworfen" })
    .locator("[data-motion]")
    .filter({ hasText: "Spinat" });
  await expect(spinach).toHaveText("SpinatMeist 2 Tage nach dem Einkauf−1,99 €1-mal");

  // The report Home has just read is still in its cache when the page comes back.
  const lot = {
    food_id: await foodId(page, id, "Spinat"),
    location_id: await fridge(page, id),
    expires_on: day(-1),
  };
  await sendCommands(page, id, [
    { type: "add", ...lot, date_kind: "best_before", units: 1, unit_price_cents: 199 },
  ]);
  await sendCommands(page, id, [{ type: "discard", lot, units: 1 }]);
  await page.reload();
  await expect(
    page.getByText(`Bisher 1 weniger weggeworfen als im ganzen ${monthName(1)}.`),
  ).toBeVisible();
  await expect(spinach).toHaveText(/^Spinat.*−3,98\s€2-mal$/);
});

test("a wide screen puts the food beside the statistics and shows every pressing lot", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const id = await signIn(page);
  await seedLivedInHousehold(page, id);
  await page.goto(`/h/${id}`);
  for (const name of ["Aufessen · Paprika", "Aufessen · Sahne"])
    await expect(eat(page, name)).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: /^Alle \d+ ansehen$/ })).toBeHidden();
  const food = await box(page.getByRole("heading", { name: "Bald essen · 5" }));
  const inventory = await box(stock(page));
  const result = await box(month(page));
  const shopping = await box(page.getByRole("link", { name: /^Einkaufsliste 7 offen/ }));
  const trend = await box(page.getByRole("link", { name: /^Verlauf · / }));
  expect(inventory.x).toBeGreaterThan(food.x + 300);
  expect(Math.abs(inventory.y - food.y)).toBeLessThan(40);
  // Three tiles in one row, and the trend under them.
  expect(result.y).toBe(inventory.y);
  expect(shopping.y).toBe(inventory.y);
  expect(shopping.x).toBeGreaterThan(result.x);
  expect(trend.y).toBeGreaterThan(inventory.y);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(1280);
});

test("a receipt that waits leads Home, above a due fridge check and the food, on a phone and on a wide screen", async ({
  page,
}) => {
  const id = await signIn(page);
  await seedLivedInHousehold(page, id);
  const location_id = await fridge(page, id);
  // Nobody has confirmed these for weeks, so a check is due.
  await sendCommands(page, id, [
    {
      type: "add",
      occurred_at: daysAgo(25),
      food_id: await foodId(page, id, "Frischkäse"),
      location_id,
      expires_on: day(20),
      date_kind: "best_before",
      units: 1,
    },
  ]);
  await readReceipt(page, "H-MILCH MINUS L     3,78 B", "     2 Stk x    1,89");
  await page.goto(`/h/${id}`);
  const waiting = page.getByRole("region", { name: "Kassenbons zum Ansehen" });
  await expect(waiting.getByText("REWE-Kassenbon")).toBeVisible();
  const check = page.getByRole("link", { name: "Kühlschrank-Check · 1", exact: true });
  await expect(check).toHaveText(/1 Sache kurz prüfen/);
  const name = page.getByRole("heading", { level: 1 });
  const food = page.getByRole("heading", { name: "Bald essen · 5" });

  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(async () => (await box(waiting)).y).toBeGreaterThan((await box(name)).y);
    expect((await box(check)).y).toBeGreaterThan((await box(waiting)).y);
    expect((await box(food)).y).toBeGreaterThan((await box(check)).y);
  }
  // Beside the tiles on a wide screen, not above them.
  expect((await box(waiting)).x).toBeLessThan((await box(stock(page))).x - 300);
  await expect(waiting).toHaveCount(1);

  await check.click();
  await expect(page.getByRole("heading", { name: "Frischkäse" })).toBeVisible();
});

test("a calm Home with a check due offers it once, above the card", async ({ page }) => {
  const id = await signIn(page);
  await seedLivedInHousehold(page, id, { urgent: false });
  await sendCommands(page, id, [
    {
      type: "add",
      occurred_at: daysAgo(25),
      food_id: await foodId(page, id, "Frischkäse"),
      location_id: await fridge(page, id),
      expires_on: day(20),
      date_kind: "best_before",
      units: 1,
    },
  ]);
  await page.goto(`/h/${id}`);
  await expect(page.getByText("Heute eilt nichts", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Kühlschrank-Check/ })).toHaveCount(1);
  await expect(
    page.getByRole("link", { name: "Kühlschrank-Check · 1", exact: true }),
  ).toBeVisible();
});

test("a calm Home says so, names the next date and keeps the overview", async ({ page }) => {
  const id = await signIn(page);
  await seedLivedInHousehold(page, id, { urgent: false });
  await page.goto(`/h/${id}`);
  await expect(page.getByRole("heading", { name: "Bald essen", exact: true })).toBeVisible();
  await expect(page.getByText("Heute eilt nichts", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /^(Aufessen|Trinken) ·/ })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /^Kühlschrank-Check/ })).toBeVisible();
  await expect(stock(page)).toHaveAccessibleName(
    "Vorrat 20 Sachen zu Hause Kühlschrank 8 Gefrierfach 4 Vorratskammer 8",
  );
  await expect(month(page)).toHaveAccessibleName(/ ~14,44\s€ gespart /);
  await page
    .getByRole("link", {
      name: `Nächstes Datum Gouda ${Temporal.PlainDate.from(day(6)).toLocaleString("de", { day: "numeric", month: "short" })}`,
      exact: true,
    })
    .click();
  await expect(page.getByRole("button", { name: "Kühlschrank · 8" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByRole("link", { name: /^Gouda / })).toBeVisible();
});

test("last month stands in under its own name until this month has a result", async ({ page }) => {
  const id = await signIn(page);
  await seedLivedInHousehold(page, id, { thisMonth: false });
  await page.goto(`/h/${id}`);
  await expect(month(page, 1)).toHaveAccessibleName(
    `${monthName(1)} ~3,88 € gespart 2 gegessen 3 weggeworfen ${monthName()}: noch nichts erfasst`,
  );
  await expect(month(page)).toHaveCount(0);
  // Nothing has happened this month, so it has not beaten the last one.
  await expect(page.getByText(/(weniger|mehr) weggeworfen als/)).toHaveCount(0);
  await month(page, 1).click();
  await expect(range(page, "3 Monate")).toHaveAttribute("aria-pressed", "true");
  // The report agrees once it has loaded: no praise for a month without an outcome.
  await expect(page.getByText("Gerettet vs. weggeworfen")).toBeVisible();
  await expect(page.getByText(/(weniger|mehr) als im|Genauso viel wie im/)).toHaveCount(0);

  await page.getByRole("link", { name: "Zuhause", exact: true }).click();
  await eat(page, "Trinken · Milch").click();
  await expect(month(page)).toHaveAccessibleName(
    `${monthName()} ~1,29 € gespart 1 gegessen nichts weggeworfen`,
  );
  await expect(month(page, 1)).toHaveCount(0);
  await expect(
    page.getByText(`Bisher 3 weniger weggeworfen als im ganzen ${monthName(1)}.`),
  ).toBeVisible();
});

test("English Home fits a narrow phone and shows a single offer", async ({ page }) => {
  await fakePush(page, "default");
  const id = await signIn(page);
  await seedLivedInHousehold(page, id);
  await page.goto(`/h/${id}/settings`);
  await chooseLanguage(page, "English");
  await page.setViewportSize({ width: 320, height: 680 });
  await page.getByRole("link", { name: "Home", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Eat soon · 5", exact: true })).toBeVisible();
  await expect(
    page.getByRole("link", {
      name: "Inventory 20 items at home Fridge 8 Freezer 4 Pantry 8",
      exact: true,
    }),
  ).toBeVisible();
  const saved = page.getByRole("link", { name: / ~€14\.44 saved 5 eaten 1 frozen 1 thrown away$/ });
  await expect(saved).toBeVisible();
  await expect(page.getByRole("region", { name: "Reminders" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Invite someone" })).toBeHidden();
  await expect(page.getByRole("button", { name: "Dismiss AI assistant suggestion" })).toBeHidden();
  await page.evaluate(() => document.fonts.ready);
  // The amount stays on one line and inside its tile.
  const amount = saved.getByText("~€14.44", { exact: true });
  expect(
    await amount.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getClientRects().length;
    }),
  ).toBe(1);
  const [tile, figure] = await Promise.all([saved.boundingBox(), amount.boundingBox()]);
  expect(tile && figure && figure.x + figure.width <= tile.x + tile.width).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test("six pressing lots fold to three, and the month is compared only once it has an outcome", async ({
  page,
}) => {
  const id = await signIn(page);
  const location_id = await fridge(page, id);
  // Two lots due today, then one a day, so the order of the rows is the order of the dates.
  const foods = ["Milch", "Joghurt", "Gouda", "Butter", "Sahne", "Paprika"];
  const lots = await Promise.all(
    foods.map(async (name, i) => ({
      food_id: await foodId(page, id, name),
      location_id,
      expires_on: day([0, 0, 1, 2, 3, 3][i] ?? 3),
    })),
  );
  const previous = Temporal.Now.plainDateISO().day;
  const old = {
    food_id: await foodId(page, id, "Tomaten"),
    location_id,
    expires_on: day(-previous),
  };
  await sendCommands(page, id, [
    { ...old, type: "add", date_kind: "best_before", units: 2, occurred_at: daysAgo(previous + 1) },
    { type: "discard", lot: old, units: 2, occurred_at: daysAgo(previous) },
    ...lots.map((lot) => ({ ...lot, type: "add", units: 1, date_kind: "best_before" })),
  ]);
  await page.reload();
  const all = (count: number) =>
    page.getByRole("button", { name: `Alle ${count} ansehen`, exact: true });
  const butter = eat(page, "Aufessen · Butter");
  await expect(page.getByRole("heading", { name: "Bald essen · 6", exact: true })).toBeVisible();
  await expect(all(6)).toHaveAttribute("aria-expanded", "false");
  await expect(eat(page, "Aufessen · Gouda")).toBeVisible();
  await expect(butter).toBeHidden();
  await expect(page.getByText(/weniger weggeworfen als/)).toHaveCount(0);
  await all(6).click();
  await expect(eat(page, "Aufessen · Paprika")).toBeVisible();
  await page.getByRole("button", { name: "Weniger", exact: true }).click();
  await expect(butter).toBeHidden();

  await eat(page, "Trinken · Milch").click();
  await expect(all(5)).toBeVisible();
  await expect(butter).toBeVisible();
  await expect(eat(page, "Aufessen · Sahne")).toBeHidden();
  await expect(
    page.getByText(
      `Diese Woche 1 Sache gerettet. Bisher 2 weniger weggeworfen als im ganzen ${monthName(1)}.`,
      { exact: true },
    ),
  ).toBeVisible();
  // Four fit, so none hides alone behind the control.
  await eat(page, "Aufessen · Joghurt").click();
  await expect(page.getByRole("button", { name: /^Alle \d ansehen$/ })).toBeHidden();
  await expect(eat(page, "Aufessen · Sahne")).toBeVisible();
  await expect(eat(page, "Aufessen · Paprika")).toBeVisible();
});

test("a household with nothing yet reads its first step and no figures", async ({ page }) => {
  await signIn(page);
  await expect(
    page.getByRole("heading", { level: 1, name: "Was willst du nicht doppelt kaufen?" }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Eine Sache eintragen", exact: true })).toBeVisible();
  for (const name of [/^Bald essen/, "Eure Bilanz", "Einkaufsliste", /^Vorrat/, monthName()])
    await expect(page.getByRole("heading", { name })).toHaveCount(0);
  await expect(page.getByText(/\b0\b/)).toHaveCount(0);
});

test("dismissing the invite leaves the slot empty until a later visit and stays dismissed", async ({
  page,
}) => {
  const id = await signIn(page);
  const invite = page.getByRole("link", { name: "Jemanden einladen", exact: true });
  const assistant = page.getByRole("button", {
    name: "Hinweis zum KI-Assistenten ausblenden",
    exact: true,
  });
  await expect(invite).toBeVisible();
  await page.getByRole("button", { name: "Einladungsvorschlag ausblenden", exact: true }).click();
  await expect(invite).toBeHidden();
  await page.waitForLoadState("networkidle");
  await expect(assistant).toBeHidden();
  await page.reload();
  await expect(assistant).toBeVisible();
  await expect(invite).toBeHidden();
  let release = () => {};
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(`**/households/${id}/first-check`, async (route) => {
    await wait;
    await route.continue();
  });
  const fetching = page.waitForRequest(`**/households/${id}/first-check`);
  await page.reload();
  await fetching;
  try {
    await expect(assistant).toBeHidden();
  } finally {
    release();
  }
  await expect(assistant).toBeVisible();
});

test("eating the last yogurt leaves an empty stock that asks for the next shop and keeps the month", async ({
  page,
}) => {
  const id = await signIn(page);
  await sendCommands(page, id, [
    {
      type: "add",
      food_id: await foodId(page, id, "Joghurt"),
      location_id: await fridge(page, id),
      date_kind: "best_before",
      expires_on: day(0),
      units: 1,
      unit_price_cents: 79,
    },
  ]);
  await page.reload();
  await expect(stock(page)).toHaveAccessibleName("Vorrat 1 Sache zu Hause Kühlschrank 1");
  await eat(page, "Aufessen · Joghurt").click();
  await expect(
    page.getByRole("heading", { name: "Dein Vorrat ist leer", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Einkauf auspacken", exact: true })).toHaveAttribute(
    "href",
    `/h/${id}/add`,
  );
  await expect(stock(page)).toHaveCount(0);
  await expect(month(page)).toHaveAccessibleName(
    `${monthName()} ~0,79 € gespart 1 gegessen nichts weggeworfen`,
  );
  await page.getByRole("link", { name: "Einkaufsliste 1 offen Joghurt", exact: true }).click();
  await expect(
    page.getByRole("checkbox", { name: "Joghurt von selbst hinzugefügt", exact: true }),
  ).toBeVisible();
});

test("a month without a saving counts how much of its food was used", async ({ page }) => {
  const id = await signIn(page);
  const location_id = await fridge(page, id);
  // Eaten weeks before its date and thrown away after it: two outcomes, and nothing rescued.
  const rice = { food_id: await foodId(page, id, "Reis"), location_id, expires_on: day(300) };
  const cream = { food_id: await foodId(page, id, "Sahne"), location_id, expires_on: day(-1) };
  await sendCommands(page, id, [
    { ...rice, type: "add", date_kind: "best_before", units: 2 },
    { ...cream, type: "add", date_kind: "best_before", units: 1 },
    { type: "use_up", lot: rice, units: 1 },
    { type: "discard", lot: cream, units: 1 },
  ]);
  await page.reload();
  await expect(month(page)).toHaveAccessibleName(
    `${monthName()} 1 von 2 gegessen oder eingefroren 1 gegessen 1 weggeworfen`,
  );
  await expect(page.getByText(/gespart|gerettet/)).toHaveCount(0);
});

test("Home shows its food while the statistics load, and offers to try again when they fail", async ({
  page,
}) => {
  const name = `AlexandervonJohanniskirchen${crypto.randomUUID().slice(0, 6)}`;
  const id = await signIn(page, name);
  await seedLivedInHousehold(page, id);
  const trip = await page.request.put(`/api/households/${id}/shopping/trip`, {
    headers: { origin: new URL(page.url()).origin },
  });
  expect(trip.ok()).toBe(true);
  await page.setViewportSize({ width: 320, height: 680 });
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/impact?*", async (route) => {
    await held;
    await route.fulfill({ status: 503 });
  });
  await page.reload();
  // The report has not answered, and the food, the stock and the month are there.
  await expect(page.locator("[aria-busy=true]")).toBeVisible();
  await expect(eat(page, "Aufessen · Hähnchenbrust")).toBeVisible();
  await expect(stock(page)).toBeVisible();
  await expect(month(page)).toHaveAccessibleName(/ ~14,44\s€ gespart /);
  const shopper = page.getByText(`Gerade einkaufen · ${name}`, { exact: true });
  await expect(shopper).toBeVisible();
  expect(
    await shopper.evaluate(
      (el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight,
    ),
  ).toBe(true);

  release();
  const retry = page.getByRole("button", { name: "Nochmal versuchen", exact: true });
  await expect(page.getByText("Verlauf und Listen ließen sich nicht laden.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Bericht ansehen", exact: true })).toBeVisible();
  await expect(month(page)).toHaveAccessibleName(/ ~14,44\s€ gespart /);
  await page.unroute("**/impact?*");
  await retry.click();
  await expect(page.getByRole("link", { name: /^Verlauf · / })).toBeVisible();
  await expect(retry).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test("the faces on Home name the people of the household and lead to its members", async ({
  page,
  browser,
}) => {
  const suffix = crypto.randomUUID().slice(0, 6);
  const id = await signIn(page, `Anna ${suffix}`);
  await sendCommands(page, id, [
    {
      type: "add",
      food_id: await foodId(page, id, "Milch"),
      location_id: await fridge(page, id),
      date_kind: "best_before",
      expires_on: day(9),
      units: 1,
    },
  ]);
  await page.reload();
  await expect(
    page.getByRole("link", { name: `Mitglieder: Anna ${suffix}`, exact: true }),
  ).toBeVisible();
  await addMember(browser, page, id, `Ben ${suffix}`);
  await page.reload();
  await page
    .getByRole("link", { name: `Mitglieder: Anna ${suffix} und Ben ${suffix}`, exact: true })
    .click();
  await expect(page).toHaveURL(`/h/${id}/settings/members`);
});
