import { expect, test } from "@playwright/test";
import { centerCard, day, foodId, fridge, sendCommands, signIn, swipeLeft } from "./support";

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
  await sheet.getByRole("button", { name: "Abbrechen" }).click();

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
  await page.getByRole("button", { name: "Aktionen für Joghurt" }).click();
  await page.getByRole("button", { name: "Abbrechen" }).click();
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

test("closed cards cover their actions next to a two-line food name", async ({ page }) => {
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
  const cards = page.locator(".food-grid .food-row");
  await expect(cards).toHaveCount(2);
  await page.evaluate(() => document.fonts.ready);
  for (const card of await cards.all()) {
    const covered = await card.evaluate(
      (row) => row.firstElementChild?.clientHeight === row.clientHeight,
    );
    expect(covered).toBe(true);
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
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Tab");
  const eaten = page.getByRole("button", { name: "Gegessen", exact: true });
  await expect(eaten).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(eaten).toBeHidden();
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
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(page).toHaveURL(`/h/${householdId}`);
  await swipeLeft(page, "Milch");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await toggle.press("Escape");
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("button", { name: "Gegessen · Milch" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("link", { name: /^Milch / })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`/h/${householdId}/food/${id}`);
});

test("MHD stays to the left of the duration with or without a variety", async ({ page }) => {
  const householdId = await signIn(page);
  const lot = {
    type: "add",
    location_id: await fridge(page, householdId),
    date_kind: "best_before",
    units: 1,
  };
  await sendCommands(page, householdId, [
    { ...lot, food_id: await foodId(page, householdId, "Milch"), expires_on: day(2) },
    {
      ...lot,
      food_id: await foodId(page, householdId, "Joghurt"),
      variant: "Vanille",
      expires_on: day(90),
    },
  ]);
  await page.reload();
  await expect(page.getByText("MHD", { exact: true })).toHaveCount(2);
  await page.evaluate(() => document.fonts.ready);
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 844 });
    for (const [name, duration] of [
      [/^Milch /, "2 Tage"],
      [/^Joghurt /, "3 Monate"],
    ] as const) {
      const card = page.getByRole("link", { name });
      // The first card peeks sideways as a swipe hint, so both boxes come from one frame.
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
  const yogurt = {
    type: "add",
    food_id: await foodId(page, householdId, "Joghurt"),
    location_id: await fridge(page, householdId),
    expires_on: day(1),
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

test("a single food due today can be eaten and restored without opening its actions", async ({
  page,
}) => {
  const id = await signIn(page);
  await sendCommands(page, id, [
    {
      type: "add",
      food_id: await foodId(page, id, "Joghurt"),
      location_id: await fridge(page, id),
      expires_on: day(0),
      date_kind: "best_before",
      units: 1,
    },
  ]);
  await page.reload();
  const quick = page.getByRole("button", { name: "Gegessen · Joghurt" });
  await expect(quick).toBeInViewport();
  await quick.click();
  await expect(quick).toBeHidden();
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(quick).toBeVisible();
});
