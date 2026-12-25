import { expect, test } from "@playwright/test";
import {
  chooseLanguage,
  day,
  daysAgo,
  fakePush,
  foodId,
  fridge,
  seedLivedInHousehold,
  sendCommands,
  signIn,
} from "./support";

test("Home puts today's food within reach, then links to the shelves, shopping and report", async ({
  page,
}) => {
  const id = await signIn(page);
  await seedLivedInHousehold(page, id);
  await page.goto(`/h/${id}`);
  const home = page.getByRole("link", { name: "Zuhause", exact: true });
  await expect(home).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("2 Sachen heute aufbrauchen");
  await expect(page.getByRole("heading", { name: "Bald essen · 5", exact: true })).toBeVisible();
  for (const name of [
    "Aufessen · Hähnchenbrust",
    "Aufessen · Joghurt",
    "Trinken · Milch",
    "Aufessen · Paprika",
    "Aufessen · Sahne",
  ]) {
    await expect(page.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
  }
  await expect(page.getByRole("button", { name: "Aufessen · Gouda", exact: true })).toBeHidden();
  const shelf = page.getByRole("link", { name: "Kühlschrank · 8 · 5 bald", exact: true });
  await expect(shelf).toBeVisible();
  const milk = page.getByRole("button", { name: "Trinken · Milch", exact: true });
  await milk.click();
  await expect(milk).toBeHidden();
  await expect(page.getByRole("heading", { name: "Im Vorrat · 19", exact: true })).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Kühlschrank · 7 · 4 bald", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Rückgängig", exact: true }).click();
  await expect(milk).toBeVisible();
  await shelf.click();
  await expect(page.getByRole("button", { name: "Kühlschrank · 8" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await home.click();
  await page.getByRole("link", { name: /^Einkaufsliste \d+ offen$/ }).click();
  await expect(page).toHaveURL(`/h/${id}/shopping`);
  await home.click();
  await page.getByRole("link", { name: /^Diesen Monat.*gespart/ }).click();
  await expect(page.getByRole("heading", { name: "Eure Bilanz" })).toBeVisible();
  await page.goto(`/h/${id}/settings`);
  await expect(page.getByRole("link", { name: "Eure Bilanz & Weggeworfen" })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Diesen Monat/ })).toBeHidden();
});

test("a calm Home keeps the household overview and shows a later date in Inventory", async ({
  page,
}) => {
  const id = await signIn(page);
  await seedLivedInHousehold(page, id, { urgent: false });
  await page.goto(`/h/${id}`);
  await expect(page.getByRole("heading", { name: "Heute eilt nichts" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^(Aufessen|Trinken) ·/ })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Im Vorrat · 20" })).toBeVisible();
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

test("English Home fits a narrow phone and shows a single offer", async ({ page }) => {
  await fakePush(page, "default");
  const id = await signIn(page);
  await seedLivedInHousehold(page, id);
  await page.goto(`/h/${id}/settings`);
  await chooseLanguage(page, "English");
  await page.setViewportSize({ width: 320, height: 680 });
  await page.getByRole("link", { name: "Home", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Eat soon · 5", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Fridge · 8 · 5 soon", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: /^This month.*saved/ })).toBeVisible();
  await expect(page.getByRole("region", { name: "Reminders" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Invite someone" })).toBeHidden();
  await expect(page.getByRole("button", { name: "Dismiss AI assistant suggestion" })).toBeHidden();
  await page.evaluate(() => document.fonts.ready);
  const savings = page.getByText(/^~€[\d,.]+ saved$/);
  expect(
    await savings.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getClientRects().length;
    }),
  ).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test("six pressing lots fold to four, five stay visible, and the month comparison names its period", async ({
  page,
}) => {
  const id = await signIn(page);
  const location_id = await fridge(page, id);
  const foods = ["Milch", "Joghurt", "Gouda", "Butter", "Sahne", "Paprika"];
  const lots = await Promise.all(
    foods.map(async (name, i) => ({
      food_id: await foodId(page, id, name),
      location_id,
      expires_on: day(Math.floor(i / 2)),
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
  const more = page.getByRole("button", { name: "+ 2 mehr", exact: true });
  const cream = page.getByRole("button", { name: "Aufessen · Sahne", exact: true });
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await expect(cream).toBeHidden();
  await expect(page.getByRole("button", { name: "Aufessen · Gouda", exact: true })).toBeVisible();
  await more.click();
  await expect(cream).toBeVisible();
  await page.getByRole("button", { name: "Weniger", exact: true }).click();
  await expect(cream).toBeHidden();
  await page.getByRole("button", { name: "Trinken · Milch", exact: true }).click();
  await expect(more).toBeHidden();
  await expect(cream).toBeVisible();
  const month = Temporal.PlainDate.from(day(-previous)).toLocaleString("de", { month: "long" });
  await expect(
    page.getByText(`Bisher 2 weniger weggeworfen als im ganzen ${month}.`, { exact: true }),
  ).toBeVisible();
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

test("eating the last yogurt keeps the report and links to the automatic restock", async ({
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
    },
  ]);
  await page.reload();
  await page.getByRole("button", { name: "Aufessen · Joghurt", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Dein Vorrat ist leer", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Einkauf auspacken", exact: true })).toHaveAttribute(
    "href",
    `/h/${id}/add`,
  );
  await expect(page.getByRole("heading", { name: /^Im Vorrat/ })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Alle ansehen", exact: true })).toHaveCount(0);
  const month = page.getByRole("link", { name: /^Diesen Monat / });
  await expect(month).toHaveAccessibleName(/\b1 Gegessen\b/);
  await expect(month).not.toHaveAccessibleName(/\b(Weggeworfen|Eingefroren)\b/);
  await page.getByRole("link", { name: "Einkaufsliste 1 offen", exact: true }).click();
  await expect(
    page.getByRole("checkbox", { name: "Joghurt von selbst hinzugefügt", exact: true }),
  ).toBeVisible();
});

test("the shopper name wraps and the report survives an unavailable savings trend", async ({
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
  await page.route("**/impact?*", (route) => route.fulfill({ status: 503 }));
  const failed = page.waitForResponse(
    (response) => response.url().includes("/impact?") && response.status() === 503,
  );
  await page.reload();
  await failed;
  await expect(page.getByRole("link", { name: /^Diesen Monat .*gespart/ })).toBeVisible();
  const shopper = page.getByText(`Gerade einkaufen · ${name}`, { exact: true });
  await expect(shopper).toBeVisible();
  expect(
    await shopper.evaluate(
      (el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight,
    ),
  ).toBe(true);
});
