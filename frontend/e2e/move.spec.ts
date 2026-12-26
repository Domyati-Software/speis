import { expect, type Page, test } from "@playwright/test";
import {
  boxOf,
  centerCard,
  day,
  finger,
  foodId,
  fridge,
  middleOf,
  sendCommands,
  signIn,
  stopClock,
  swipeLeft,
} from "./support";

test("move part of a lot from the fridge to the pantry, then the rest to the freezer", async ({
  page,
}) => {
  const householdId = await signIn(page);
  const [milk, location] = await Promise.all([
    foodId(page, householdId, "Milch"),
    fridge(page, householdId),
  ]);
  await sendCommands(page, householdId, [
    {
      type: "add",
      food_id: milk,
      location_id: location,
      expires_on: day(2),
      date_kind: "best_before",
      units: 3,
    },
  ]);
  await page.reload();

  await page.getByRole("link", { name: /^Milch / }).click({ button: "right" });
  const sheet = page.getByRole("dialog", { name: "Wohin mit Milch?" });
  await expect(sheet.getByText("Jetzt: Kühlschrank")).toBeVisible();
  await sheet.getByRole("button", { name: "Weniger umräumen" }).click();
  await sheet.getByRole("button", { name: "Vorratskammer" }).click();
  await expect(page.getByText("Milch ×2: jetzt Vorratskammer")).toBeVisible();

  await page.goto(`/h/${householdId}/food/${milk}`);
  const inFridge = page.getByRole("article").filter({
    has: page.getByRole("button", { name: "Kühlschrank: umräumen" }),
  });
  await expect(page.getByRole("button", { name: /^Vorratskammer: umräumen/ })).toBeVisible();
  await inFridge.getByRole("button", { name: "Kühlschrank: umräumen" }).click();
  await page
    .getByRole("dialog", { name: "Wohin mit Milch?" })
    .getByRole("button", { name: "Gefrierfach" })
    .click();
  await expect(page.getByText("Milch: jetzt Gefrierfach")).toBeVisible();
  await expect(page.getByRole("button", { name: "Gefrierfach: umräumen" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Kühlschrank: umräumen" })).toBeHidden();
});

test("a long press on a card opens the move sheet, and so does a right click", async ({ page }) => {
  const householdId = await signIn(page);
  const [yoghurt, location] = await Promise.all([
    foodId(page, householdId, "Joghurt"),
    fridge(page, householdId),
  ]);
  await sendCommands(page, householdId, [
    {
      type: "add",
      food_id: yoghurt,
      location_id: location,
      expires_on: day(2),
      date_kind: "best_before",
      units: 1,
    },
  ]);
  await page.reload();

  const card = page.getByRole("link", { name: /^Joghurt / });
  const box = await centerCard(card);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const sheet = page.getByRole("dialog", { name: "Wohin mit Joghurt?" });
  await page.mouse.down();
  try {
    await expect(sheet).toBeVisible();
  } finally {
    await page.mouse.up();
  }
  await expect(page).toHaveURL(new RegExp(`/h/${householdId}$`));
  await sheet.getByRole("button", { name: "Schließen" }).click();

  await card.click();
  await expect(page).toHaveURL(/\/food\//);

  await page.goto(`/h/${householdId}/inventory`);
  await page.getByRole("link", { name: /^Joghurt/ }).click({ button: "right" });
  await page
    .getByRole("dialog", { name: "Wohin mit Joghurt?" })
    .getByRole("button", { name: "Vorratskammer" })
    .click();
  await expect(page.getByText("Joghurt: jetzt Vorratskammer")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Vorratskammer" })).toBeVisible();
});

/** Holds a finger or the mouse on a card of Home at the very place where the move sheet then shows
 * the freezer. */
async function overTheFreezer(page: Page) {
  const id = await signIn(page);
  const location = await fridge(page, id);
  const names = ["Milch", "Butter", "Joghurt", "Eier", "Tomaten"];
  const foods = await Promise.all(names.map((name) => foodId(page, id, name)));
  await sendCommands(
    page,
    id,
    foods.map((food_id, i) => ({
      type: "add",
      food_id,
      location_id: location,
      expires_on: day(i + 1),
      date_kind: "best_before",
      units: 1,
    })),
  );
  await page.reload();
  const card = page.getByRole("link", { name: /^Joghurt / });
  const sheet = page.getByRole("dialog", { name: "Wohin mit Joghurt?" });
  const freezer = sheet.getByRole("button", { name: "Gefrierfach" });
  await card.click({ button: "right" });
  const { y } = middleOf(await boxOf(freezer));
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  // The sheet stands at the bottom, so a shorter phone brings the freezer up to the card.
  const at = middleOf(await boxOf(card));
  await page.setViewportSize({ width: 390, height: Math.round(844 - y + at.y) });

  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/commands")) sent.push(request.postData() ?? "");
  });
  /** The lift has done nothing: the sheet still asks, and the food is where it was. */
  const untouched = async () => {
    // A click that the lift brings comes before the browser draws the next picture.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r))));
    await expect(sheet.getByText("Jetzt: Kühlschrank")).toBeVisible();
    expect(sent).toEqual([]);
  };
  return { card, sheet, freezer, at, sent, untouched };
}

test("a finger that lifts after a long press chooses nothing in the sheet under it", async ({
  page,
}) => {
  const { card, sheet, freezer, at, sent, untouched } = await overTheFreezer(page);
  const touch = await finger(page);
  await touch.down(at);
  await expect(freezer).toBeVisible();
  await touch.up();
  await untouched();

  // The next tap is a new one and works at once.
  await sheet.getByRole("button", { name: "Schließen" }).tap();
  await expect(sheet).toBeHidden();
  await expect(card).toBeFocused();
  await touch.down(at);
  await expect(freezer).toBeVisible();
  await touch.up();
  await freezer.tap();
  await expect(page.getByText("Joghurt: jetzt Gefrierfach")).toBeVisible();
  await expect.poll(() => sent.length).toBe(1);
});

test("a finger that wanders after a long press leaves the move sheet as it is", async ({
  page,
}) => {
  const { freezer, at, untouched } = await overTheFreezer(page);
  const touch = await finger(page);
  await touch.down(at);
  await expect(freezer).toBeVisible();
  for (const x of [40, 80, 120]) await touch.move({ x: at.x - x, y: at.y });
  await touch.up();
  await untouched();
});

test("after a long press that the browser takes away, the next tap and Enter work at once", async ({
  page,
}) => {
  const { card, sheet, freezer, at, sent, untouched } = await overTheFreezer(page);
  const touch = await finger(page);
  await touch.down(at);
  await expect(freezer).toBeVisible();
  await touch.cancel();
  await untouched();
  await page.keyboard.press("Escape");
  await expect(card).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/food\//);
  await page.goBack();
  await card.click({ button: "right" });
  await expect(sheet).toBeVisible();
  await freezer.tap();
  await expect(page.getByText("Joghurt: jetzt Gefrierfach")).toBeVisible();
  await expect.poll(() => sent.length).toBe(1);
});

test("a mouse button that lifts after a long press chooses nothing, and the keys work after it", async ({
  page,
}) => {
  const { card, sheet, freezer, at, sent, untouched } = await overTheFreezer(page);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await expect(freezer).toBeVisible();
  await page.mouse.up();
  await untouched();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(card).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/food\//);
  await page.goBack();
  await card.click({ button: "right" });
  await freezer.click();
  await expect(page.getByText("Joghurt: jetzt Gefrierfach")).toBeVisible();
  await expect.poll(() => sent.length).toBe(1);
});

/** A finger, the mouse or a pen. Each goes down and up on its own, also while another is down. */
async function hand(page: Page, kind: "finger" | "mouse" | "pen") {
  if (kind === "finger") return finger(page);
  const cdp = await page.context().newCDPSession(page);
  let at = { x: 0, y: 0 };
  const send = (type: "mousePressed" | "mouseReleased") =>
    cdp.send("Input.dispatchMouseEvent", {
      type,
      ...at,
      button: "left",
      clickCount: 1,
      pointerType: kind,
    });
  return {
    down: (to: typeof at) => {
      at = to;
      return send("mousePressed");
    },
    up: () => send("mouseReleased"),
  };
}

for (const [holding, other] of [
  ["finger", "mouse"],
  ["finger", "pen"],
  ["mouse", "finger"],
  ["pen", "finger"],
] as const) {
  test(`a ${holding} that lifts chooses nothing after a ${other} pressed the sheet`, async ({
    page,
  }) => {
    const { sheet, freezer, at, sent, untouched } = await overTheFreezer(page);
    const [first, second] = [await hand(page, holding), await hand(page, other)];
    const title = async () => middleOf(await boxOf(sheet.getByText("Wohin mit Joghurt?")));
    await first.down(at);
    await expect(freezer).toBeVisible();
    await second.down(await title());
    await second.up();
    await first.up();
    await untouched();

    await first.down(await title());
    await first.up();
    await second.down(middleOf(await boxOf(freezer)));
    await second.up();
    await expect(page.getByText("Joghurt: jetzt Gefrierfach")).toBeVisible();
    await expect.poll(() => sent.length).toBe(1);
  });
}

for (const by of ["mouse", "pen", "Enter"] as const) {
  test(`${by} chooses a place while the finger that opened the sheet is still down`, async ({
    page,
  }) => {
    const { freezer, at, sent } = await overTheFreezer(page);
    const touch = await finger(page);
    await touch.down(at);
    await expect(freezer).toBeVisible();
    if (by === "Enter") {
      await freezer.focus();
      await page.keyboard.press("Enter");
    } else {
      const other = await hand(page, by);
      await other.down(middleOf(await boxOf(freezer)));
      await other.up();
    }
    await expect(page.getByText("Joghurt: jetzt Gefrierfach")).toBeVisible();
    // The sheet is gone, and the lift opens nothing on the page below it either.
    await touch.up();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r))));
    await expect(page).toHaveURL(/\/h\/[^/]+$/);
    await expect.poll(() => sent.length).toBe(1);
  });
}

test("slow inventory taps open details, with actions on a separate button", async ({ page }) => {
  const id = await signIn(page);
  const food = await foodId(page, id, "Joghurt");
  const lot = {
    type: "add",
    food_id: food,
    location_id: await fridge(page, id),
    expires_on: day(2),
    date_kind: "best_before",
    units: 1,
  };
  await sendCommands(page, id, [lot]);
  const inventory = `/h/${id}/inventory`;
  await page.goto(inventory);
  // The same menu as on Eat soon, so "…" means one thing; moving is one of its actions.
  await page.getByRole("button", { name: "Aktionen für Joghurt" }).click();
  const actions = page.getByRole("dialog", { name: "Aktionen für Joghurt" });
  await expect(actions.getByRole("button", { name: "Wegwerfen" })).toBeVisible();
  await actions.getByRole("button", { name: "Umräumen" }).click();
  await page
    .getByRole("dialog", { name: "Wohin mit Joghurt?" })
    .getByRole("button", { name: "Schließen" })
    .click();
  await page.getByRole("link", { name: /^Joghurt/ }).click({ delay: 650 });
  await expect(page).toHaveURL(`/h/${id}/food/${food}`);
  await sendCommands(page, id, [{ ...lot, expires_on: day(5) }]);
  await page.goto(inventory);
  await page.getByRole("button", { name: "Alle Joghurt zeigen" }).click();
  await page
    .getByRole("link", { name: /Joghurt.*Kühlschrank/ })
    .first()
    .click();
  await expect(page).toHaveURL(`/h/${id}/food/${food}`);
});

test("food rows keep actions aligned vertically beside the overview", async ({ page }) => {
  await page.setViewportSize({ width: 850, height: 800 });
  const householdId = await signIn(page);
  const location = await fridge(page, householdId);
  const add = async (name: string) => ({
    type: "add",
    food_id: await foodId(page, householdId, name),
    location_id: location,
    expires_on: day(1),
    date_kind: "best_before",
    units: 1,
  });
  await sendCommands(page, householdId, [await add("Milch"), await add("Getrocknete Aprikosen")]);
  await page.reload();
  const cards = page.locator(".stock-section .food-row");
  await expect(cards).toHaveCount(2);
  await page.evaluate(() => document.fonts.ready);
  const actions = page.getByRole("button", { name: /^(Aufessen|Trinken) · / });
  await expect(actions).toHaveText(["", ""]);
  await expect(actions.locator("svg")).toHaveCount(2);
  const positions = await actions.evaluateAll((nodes) =>
    nodes.map((node) => node.getBoundingClientRect().left),
  );
  expect(positions).toHaveLength(2);
  expect(positions[0]).toBe(positions[1]);
});

test("a stock row stays readable on a narrow phone", async ({ page }) => {
  const householdId = await signIn(page);
  await sendCommands(page, householdId, [
    {
      type: "add",
      food_id: await foodId(page, householdId, "Hackfleisch"),
      location_id: await fridge(page, householdId),
      expires_on: day(1),
      date_kind: "use_by",
      units: 1,
    },
  ]);
  for (const width of [320, 360, 390]) {
    await page.setViewportSize({ width, height: 740 });
    await page.goto(`/h/${householdId}/inventory`);
    const row = page.getByRole("link", { name: /^Hackfleisch/ });
    // The list draws its rows anew when the fresh stock arrives, also between two of these.
    await expect(async () => {
      const name = await boxOf(row.getByText("Hackfleisch", { exact: true }));
      const badge = await boxOf(row.getByText("Morgen", { exact: true }));
      const box = await boxOf(row);
      expect(name.height, `one line of name at ${width} px`).toBeLessThan(30);
      expect(badge.x + badge.width, `the whole badge at ${width} px`).toBeLessThanOrEqual(
        box.x + box.width,
      );
    }).toPass({ timeout: 10_000 });
  }
});

test("keyboard users can reveal stock actions and return to the same item", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const householdId = await signIn(page);
  await sendCommands(page, householdId, [
    {
      type: "add",
      food_id: await foodId(page, householdId, "Milch"),
      location_id: await fridge(page, householdId),
      expires_on: day(1),
      date_kind: "best_before",
      units: 1,
    },
  ]);
  await page.reload();
  const toggle = page.getByRole("button", { name: "Aktionen für Milch" });
  await toggle.press("Enter");
  const menu = page.getByRole("dialog", { name: "Aktionen für Milch" });
  // Focus starts on the first action. Close is one step back, and Tab stays inside the menu.
  await expect(menu.getByRole("button", { name: "Trinken" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(menu.getByRole("button", { name: "Als geöffnet markieren" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(menu.getByRole("button", { name: "Schließen" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(toggle).toBeFocused();
  await expect(menu).toBeHidden();
});

test("a swipe cannot swallow keyboard activation of the food link", async ({ page }) => {
  const householdId = await signIn(page);
  const id = await foodId(page, householdId, "Milch");
  await sendCommands(page, householdId, [
    {
      type: "add",
      food_id: id,
      location_id: await fridge(page, householdId),
      expires_on: day(1),
      date_kind: "best_before",
    },
  ]);
  await page.reload();
  const toggle = page.getByRole("button", { name: "Aktionen für Milch" });
  await swipeLeft(page, "Milch", 32);
  const menu = page.getByRole("dialog", { name: "Aktionen für Milch" });
  await expect(menu).toBeHidden();
  await expect(page).toHaveURL(`/h/${householdId}`);
  await swipeLeft(page, "Milch");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(toggle).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("button", { name: "Trinken · Milch" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("link", { name: /^Milch / })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`/h/${householdId}/food/${id}`);
});

test("MHD stays to the left of the duration with or without a variety", async ({ page }) => {
  const householdId = await signIn(page);
  const now = await stopClock(page);
  const lot = {
    type: "add",
    location_id: await fridge(page, householdId),
    date_kind: "best_before",
    units: 1,
  };
  await sendCommands(page, householdId, [
    { ...lot, food_id: await foodId(page, householdId, "Milch"), expires_on: day(2, now) },
    {
      ...lot,
      food_id: await foodId(page, householdId, "Joghurt"),
      variant: "Vanille",
      expires_on: day(3, now),
    },
  ]);
  await page.reload();
  await expect(page.getByText("MHD", { exact: true })).toHaveCount(2);
  await page.evaluate(() => document.fonts.ready);
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 844 });
    for (const [name, duration] of [
      [/^Milch /, "2 Tage"],
      [/^Joghurt /, "3 Tage"],
    ] as const) {
      const card = page.getByRole("link", { name });
      const [label, pill] = await page.evaluate(
        (nodes) =>
          nodes.map((node) => node?.getBoundingClientRect().toJSON() as DOMRect | undefined),
        [
          await card.getByText("MHD", { exact: true }).elementHandle(),
          await card.getByText(duration, { exact: true }).elementHandle(),
        ],
      );
      if (!label || !pill) throw new Error("Missing best-before date");
      expect(label.x + label.width).toBeLessThan(pill.x);
      expect(Math.abs(label.y + label.height / 2 - (pill.y + pill.height / 2))).toBeLessThan(2);
    }
  }
});

test("similar yogurt flavors stay readable alongside their quantities and dates", async ({
  page,
}) => {
  const householdId = await signIn(page);
  const now = await stopClock(page);
  const yogurt = {
    type: "add",
    food_id: await foodId(page, householdId, "Joghurt"),
    location_id: await fridge(page, householdId),
    expires_on: day(1, now),
    date_kind: "best_before",
  };
  const chocolate = "Erdbeere mit Schokoladensplittern";
  const vanilla = "Erdbeere mit Vanille";
  await sendCommands(page, householdId, [
    { ...yogurt, variant: chocolate, units: 3 },
    { ...yogurt, variant: vanilla, units: 2 },
  ]);
  await page.reload();
  const links = page.getByRole("link", { name: /^Joghurt / });
  await expect(links).toHaveCount(2);
  await page.evaluate(() => document.fonts.ready);
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 844 });
    for (const [variant, count] of [
      [chocolate, 3],
      [vanilla, 2],
    ] as const) {
      const link = links.filter({ hasText: variant });
      const flavor = link.getByText(variant);
      // A clamped element can pass a visibility check while hiding the distinguishing word.
      expect(await flavor.evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);
      await expect(link.getByText(`×${count}`, { exact: true })).toBeInViewport({ ratio: 1 });
      await expect(link.getByText("MHD", { exact: true })).toBeVisible();
      await expect(link).toHaveAccessibleName(/mindestens haltbar bis Morgen/);
      await expect(link.getByText("Morgen", { exact: true })).toBeInViewport({ ratio: 1 });
    }
  }
});

test("a single food can be consumed in one tap or discarded through the menu, both with undo", async ({
  page,
}) => {
  const id = await signIn(page);
  const now = await stopClock(page);
  await sendCommands(page, id, [
    {
      type: "add",
      food_id: await foodId(page, id, "Joghurt"),
      location_id: await fridge(page, id),
      expires_on: day(0, now),
      date_kind: "best_before",
      units: 1,
    },
  ]);
  await page.reload();
  const menu = page.getByRole("button", { name: "Aktionen für Joghurt" });
  await expect(menu).toBeInViewport();
  await expect(page.getByRole("button", { name: /Gegessen/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Aufessen · Joghurt" }).click();
  await expect(menu).toBeHidden();
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(menu).toBeVisible();
  await menu.click();
  await page.getByRole("button", { name: "Wegwerfen" }).click();
  await expect(page.getByText(/Joghurt weggeworfen/)).toBeVisible();
  await expect(menu).toBeHidden();
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(menu).toBeVisible();
});

test("consume and discard choose exact quantities for packs, with undo", async ({ page }) => {
  const id = await signIn(page);
  const location_id = await fridge(page, id);
  const lot = { type: "add", location_id, expires_on: day(2), date_kind: "use_by" };
  await sendCommands(page, id, [
    {
      ...lot,
      food_id: await foodId(page, id, "Hähnchenbrust"),
      units: 3,
      variant: "Hähnchenfilet",
    },
    { ...lot, food_id: await foodId(page, id, "Hähnchenschenkel"), units: 1, variant: "Bio" },
    {
      ...lot,
      food_id: await foodId(page, id, "Kopfsalat"),
      units: 2,
      date_kind: "best_before",
      expires_on: day(4),
    },
  ]);
  await page.reload();
  const link = page.getByRole("link", { name: /^Hähnchenbrust/ });
  await expect(link).toContainText("×3");
  const shots = process.env.E2E_SHOTS;
  if (shots) await page.screenshot({ path: `${shots}/list.png` });
  const consume = page.getByRole("button", { name: /^Aufessen · Hähnchenbrust/ });
  const undo = page.getByRole("button", { name: "Rückgängig" });
  await swipeLeft(page, "Hähnchenbrust");
  const menu = page.getByRole("dialog", { name: /^Aktionen für Hähnchen/ });
  const discard = page.getByRole("dialog", { name: "Wie viele wegwerfen?" });
  await menu.getByRole("button", { name: "Wegwerfen" }).click();
  await expect(discard.getByRole("heading")).toBeFocused();
  if (shots) await page.screenshot({ path: `${shots}/discard.png`, animations: "disabled" });
  await discard.getByRole("button", { name: "2 · 1 übrig" }).click();
  await expect(link).toBeVisible();
  await expect(link).not.toContainText("×");
  await expect(page.getByText(/Hähnchenfilet ×2 weggeworfen/)).toBeVisible();
  await undo.click();
  await expect(link).toContainText("×3");
  await consume.click();
  const use = page.getByRole("dialog", { name: "Wie viele davon?" });
  if (shots) await page.screenshot({ path: `${shots}/consume.png`, animations: "disabled" });
  await use.getByRole("button", { name: "1 · 2 übrig" }).click();
  await expect(link).toContainText("×2");
  await consume.click();
  await expect(use.getByRole("button", { name: "1 · 1 übrig" })).toBeVisible();
  await use.getByRole("button", { name: /Alle 2/ }).click();
  await expect(link).toBeHidden();
  await undo.click();
  await expect(link).toContainText("×2");
  await page.getByRole("button", { name: /^Aktionen für Hähnchenbrust/ }).click();
  await menu.getByRole("button", { name: "Als geöffnet markieren" }).click();
  await expect(page.getByText(/geöffnet heute/i)).toBeVisible();
  await page.getByRole("button", { name: /^Aktionen für Hähnchenbrust/ }).click();
  await expect(menu.getByRole("button", { name: "Wegwerfen" })).toBeVisible();
  await expect(menu.getByRole("button", { name: "Als geöffnet markieren" })).toHaveCount(0);
});
