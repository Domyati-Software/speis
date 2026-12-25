/// <reference lib="esnext.temporal" />
import { expect, test } from "@playwright/test";
import {
  day,
  daysAgo,
  foodId,
  fridge,
  keepMonth,
  keepStats,
  monthName,
  sendCommands,
  signIn,
  stopClock,
} from "./support";

test("household impact shows savings, waste trends, month selection, and calculation details", async ({
  page,
}) => {
  const householdId = await signIn(page);
  const location = await fridge(page, householdId);
  const now = await stopClock(page);
  await keepMonth(page, now);
  const lastMonth = now.with({ day: 1, hour: 12 }).subtract({ days: 3 });
  const bought = daysAgo(4, lastMonth);
  const milk = await foodId(page, householdId, "Milch");
  const yogurt = await foodId(page, householdId, "Joghurt");
  const soonLot = (food_id: string) => ({
    food_id,
    location_id: location,
    expires_on: day(1, now),
  });
  const farLot = (food_id: string) => ({
    food_id,
    location_id: location,
    expires_on: day(30, now),
  });

  await sendCommands(page, householdId, [
    {
      type: "add",
      occurred_at: bought,
      ...farLot(milk),
      date_kind: "best_before",
      units: 6,
    },
    {
      type: "add",
      occurred_at: bought,
      ...soonLot(yogurt),
      date_kind: "best_before",
      units: 2,
      unit_price_cents: 189,
    },
  ]);
  await sendCommands(page, householdId, [
    ...[1, 2, 3].map(() => ({
      type: "discard",
      occurred_at: daysAgo(0, lastMonth),
      lot: farLot(milk),
    })),
    { type: "discard", lot: farLot(milk) },
    { type: "discard", lot: soonLot(yogurt), units: 1 },
    { type: "use_up", lot: soonLot(yogurt), units: 1 },
  ]);

  const environment = page.getByText(/Fußabdruck|CO₂|Wasserverbrauch|Emissionen|Autofahrt/);
  // Home shows the dark-green month tile and links to Eure Bilanz & Weggeworfen
  await keepStats(page, householdId, now);
  await page.goto(`/h/${householdId}`);
  const thisMonth = page.getByRole("link", { name: new RegExp(`^${monthName(0, "long", now)} `) });
  await expect(thisMonth).toContainText(/1,89.*gespart/);
  await expect(environment).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Eure Bilanz & Weggeworfen" })).toBeHidden();
  await thisMonth.click();

  // Impact page header, hero savings (exact eBon yogurt = 1,89 €), usage rate, and streak
  await expect(page.getByRole("heading", { name: "Eure Bilanz" })).toBeVisible();
  await expect(page.getByText("1,89 €").first()).toBeVisible();
  await expect(page.getByText("33 % gegessen oder eingefroren")).toBeVisible();
  await expect(page.getByText(/^1 weniger als im \S+\. Gut gemacht\.$/)).toBeVisible();

  await expect(environment).toHaveCount(0);

  // Biggest saves shows exact eBon tag, and wasted eBon item has exact minus (no tilde)
  const saves = page.locator("section", { hasText: "Größte Rettungen" });
  await expect(saves.getByText("eBon")).toBeVisible();
  const top = page.locator("section", { hasText: "Am häufigsten weggeworfen" });
  await expect(top.getByText("Joghurt")).toBeVisible();
  await expect(top.getByText("−1,89 €")).toBeVisible();

  // Switching timeframe to 3 months includes last month's 3 discarded milks (4 total)
  await page
    .getByRole("group", { name: "Zeitraum" })
    .getByRole("button", { name: "3 Monate" })
    .click();
  await expect(top.getByText("4-mal")).toBeVisible();

  // Tapping an earlier month bar in the 6-month trend updates the summary pill
  const trendSection = page.locator("section", { hasText: "Gerettet vs. weggeworfen" });
  await expect(trendSection.locator("button").last()).toHaveAttribute("aria-pressed", "true");
  await trendSection.locator("button").nth(4).click();
  await expect(trendSection.locator("button").nth(4)).toHaveAttribute("aria-pressed", "true");
  await expect(trendSection.locator("button").last()).toHaveAttribute("aria-pressed", "false");
  await expect(trendSection.getByText(/Weggeworfen:/)).toBeVisible();

  // The calculation sheet explains estimates without offering to hide them.
  await page.getByRole("button", { name: /So wird gerechnet/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(/Doppelkauf/)).toBeVisible();
  await expect(environment).toHaveCount(0);
  await expect(dialog.getByRole("checkbox")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Verstanden" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Eure Ersparnis", { exact: true })).toBeVisible();
});

test("before the first rescue the balance says what will fill it", async ({ page }) => {
  const householdId = await signIn(page);

  await page.goto(`/h/${householdId}/waste`);

  const hero = page.locator("section", { hasText: "Eure Ersparnis" });
  await expect(hero.getByRole("heading")).toHaveText("Diesen Monat noch nichts gerettet");
  await expect(hero).toContainText("Hier seht ihr, was ihr spart");
});

test("the rescued foods of the chosen period are a mosaic with a summary in words", async ({
  page,
}) => {
  const householdId = await signIn(page);
  const location = await fridge(page, householdId);
  const freezer = await page.evaluate(async (householdId) => {
    const detail = await (await fetch(`/api/households/${householdId}`)).json();
    return detail.locations.find((l: { kind: string }) => l.kind === "freezer").id;
  }, householdId);
  const milk = await foodId(page, householdId, "Milch");
  const bread = await foodId(page, householdId, "Brot");
  const others = await page.evaluate(
    async ({ householdId, taken }) => {
      const catalog = await (await fetch(`/api/households/${householdId}/foods`)).json();
      const ids: string[] = catalog.foods.map((f: { id: string }) => f.id);
      return ids.filter((id) => !taken.includes(id)).slice(0, 18);
    },
    { householdId, taken: [milk, bread] },
  );
  const now = await stopClock(page);
  await keepMonth(page, now);
  const lastMonth = now.with({ day: 1 }).subtract({ days: 3 });
  const then = daysAgo(0, lastMonth);
  const lot = (food_id: string, expires_on = day(1, now)) => ({
    food_id,
    location_id: location,
    expires_on,
  });
  const add = { type: "add", date_kind: "best_before" };
  await sendCommands(page, householdId, [
    { ...add, ...lot(milk), units: 2 },
    { ...add, ...lot(bread), units: 1 },
    { type: "use_up", lot: lot(milk), units: 2 },
    { type: "freeze", lot: lot(bread), to_location_id: freezer, expires_on: day(60, now) },
    { type: "avoid_duplicate", food_id: bread, units: 1 },
    ...others.flatMap((id) => {
      const old = lot(id, lastMonth.toPlainDate().toString());
      return [
        { ...add, ...old, occurred_at: then, units: 1 },
        { type: "use_up", occurred_at: then, lot: old, units: 1 },
      ];
    }),
  ]);

  await page.goto(`/h/${householdId}/waste`);
  const hero = page.locator("section", { hasText: "Eure Ersparnis" });
  const tiles = hero.locator("[data-tile]");
  await expect(hero.getByRole("heading")).toHaveText("Diesen Monat 3 Artikel gerettet");
  await expect(tiles).toHaveCount(2);
  await expect(tiles.first()).toHaveText("×2");
  // A screen reader hears the summary and each food once, and nothing of the tiles.
  await expect(hero).toMatchAriaSnapshot(`
    - text: Eure Ersparnis
    - button "~ So wird gerechnet"
    - text: /€ Warenwert/
    - heading "Diesen Monat 3 Artikel gerettet" [level=2]
    - text: 2 gegessen · 1 eingefroren
    - list:
      - listitem: Milch ×2
      - listitem: Brot ×1
    - text: Dazu 1 Artikel nicht doppelt gekauft
  `);

  await page
    .getByRole("group", { name: "Zeitraum" })
    .getByRole("button", { name: "3 Monate" })
    .click();
  await expect(hero.getByRole("heading")).toHaveText(
    "In den letzten 3 Monaten 21 Artikel gerettet",
  );
  await expect(tiles).toHaveCount(17);
  await expect(hero.getByText("+3", { exact: true })).toBeVisible();
  await expect(hero.getByRole("listitem").last()).toHaveText("3 weitere Lebensmittel");
});
