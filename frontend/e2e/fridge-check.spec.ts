import { expect, test } from "@playwright/test";
import { day, daysAgo, foodId, fridge, sendCommands, signIn } from "./support";

test("items nobody confirmed for weeks are unsure; a check sorts them out", async ({ page }) => {
  const householdId = await signIn(page);
  const location = await fridge(page, householdId);
  const add = async (name: string, ago: number) => ({
    type: "add",
    occurred_at: daysAgo(ago),
    food_id: await foodId(page, householdId, name),
    location_id: location,
    expires_on: day(20),
    date_kind: "best_before",
    units: 1,
  });
  await sendCommands(page, householdId, [
    await add("Paprika", 25),
    await add("Frischkäse", 24),
    await add("Milch", 0),
  ]);

  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  const unsure = page.getByRole("link", { name: /2 Sachen, bei denen wir unsicher sind/ });
  // A to-do leads its page, above the search and the filters.
  const [todo, search] = await Promise.all([
    unsure.boundingBox(),
    page.getByRole("searchbox").boundingBox(),
  ]);
  expect(todo && search && todo.y < search.y).toBe(true);
  await unsure.click();
  await expect(page.getByRole("heading", { name: "Paprika" })).toBeVisible();
  await page.getByRole("button", { name: "Weg (unbekannt)", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Frischkäse" })).toBeVisible();
  await page.getByRole("button", { name: "Gegessen", exact: true }).click();

  await expect(page.getByRole("heading", { name: "Kühlschrank ist aktuell" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Die 2, die weg waren" })).toBeVisible();
  const frischkaese = page.getByRole("group", { name: "Was ist mit Frischkäse passiert" });
  await expect(frischkaese.getByRole("button", { name: "Gegessen", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const paprika = page.getByRole("group", { name: "Was ist mit Paprika passiert" });
  await paprika.getByRole("button", { name: /^Weg.?geworfen$/ }).click();
  await expect(paprika.getByRole("button", { name: /^Weg.?geworfen$/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByRole("link", { name: "Zurück zur Startseite" }).click();
  await expect(page).toHaveURL(`/h/${householdId}`);
  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  await expect(page).toHaveURL(`/h/${householdId}/inventory`);
  await expect(page.getByText("Milch", { exact: true })).toBeVisible();
  await expect(page.getByText("Paprika", { exact: true })).toBeHidden();
  await expect(page.getByText(/unsicher sind/)).toBeHidden();
});

test("smart check shows why, snoozes skipped items, and offers full fridge check", async ({
  page,
}) => {
  const householdId = await signIn(page);
  const location = await fridge(page, householdId);
  const milkId = await foodId(page, householdId, "Milch");
  const cheeseId = await foodId(page, householdId, "Frischkäse");
  const milkExpiry = day(14);
  await sendCommands(page, householdId, [
    {
      type: "add",
      occurred_at: daysAgo(10),
      food_id: milkId,
      location_id: location,
      expires_on: milkExpiry,
      date_kind: "best_before",
      units: 1,
    },
    {
      type: "open",
      occurred_at: daysAgo(8),
      lot: { food_id: milkId, location_id: location, expires_on: milkExpiry },
    },
    {
      type: "add",
      occurred_at: daysAgo(0),
      food_id: cheeseId,
      location_id: location,
      expires_on: day(20),
      date_kind: "best_before",
      units: 1,
    },
  ]);

  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  await page.getByRole("link", { name: "Kühlschrank-Check · 1" }).click();
  await expect(page.getByText("Kühlschrank · 1")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Milch" })).toBeVisible();
  await expect(page.getByText("Vor 8 Tagen geöffnet")).toBeVisible();

  await page.getByRole("button", { name: "Überspringen" }).click();
  await expect(page.getByRole("heading", { name: "Kühlschrank ist aktuell" })).toBeVisible();
  await expect(page.getByText("übersprungen")).toBeVisible();

  // Re-entering smart check keeps the snoozed item out and offers full fridge check.
  await page.goto(`/h/${householdId}/check`);
  await expect(page.getByRole("heading", { name: "Gerade nichts zu prüfen" })).toBeVisible();
  await page.getByRole("link", { name: "Ganzen Kühlschrank prüfen" }).click();
  await expect(page).toHaveURL(`/h/${householdId}/check?scope=all`);
  await expect(page.getByRole("heading", { name: "Milch" })).toBeVisible();

  // Closing the full check returns to smart check cleanly (never stranded on a loading skeleton).
  await page.getByRole("button", { name: "Check schließen" }).click();
  await expect(page).toHaveURL(`/h/${householdId}/check`);
  await expect(page.getByRole("heading", { name: "Gerade nichts zu prüfen" })).toBeVisible();

  // Inventory hides the Unsure Start banner once the only unsure lot is snoozed.
  await page.goto(`/h/${householdId}/inventory`);
  await expect(page.getByText(/unsicher sind/)).toBeHidden();
});

test("low multi-container Less shows remaining count and cross-scope Undo leaves full check intact", async ({
  page,
}) => {
  const householdId = await signIn(page);
  const location = await fridge(page, householdId);
  const milkId = await foodId(page, householdId, "Milch");
  const appleId = await foodId(page, householdId, "Äpfel");
  const milkExpiry = day(14);
  await sendCommands(page, householdId, [
    {
      type: "add",
      occurred_at: daysAgo(12),
      food_id: milkId,
      location_id: location,
      expires_on: milkExpiry,
      date_kind: "best_before",
      units: 2,
    },
    {
      type: "set_level",
      occurred_at: daysAgo(10),
      lot: { food_id: milkId, location_id: location, expires_on: milkExpiry },
      level: "low",
    },
    {
      type: "add",
      occurred_at: daysAgo(0),
      food_id: appleId,
      location_id: location,
      expires_on: day(14),
      date_kind: "best_before",
      units: 1,
    },
  ]);

  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  await page.getByRole("link", { name: "Kühlschrank-Check · 1" }).click();
  await expect(page.getByRole("heading", { name: "Milch" })).toBeVisible();
  await page.getByRole("button", { name: "Weniger", exact: true }).click();

  // Toast shows "Milch — noch 1" (never "Milch — noch ")
  await expect(page.getByText("Milch — noch 1")).toBeVisible();

  // Switch to full fridge check while the toast is still active, then press Undo.
  await page.getByRole("link", { name: "Alle prüfen" }).click();
  await expect(page).toHaveURL(`/h/${householdId}/check?scope=all`);
  await expect(page.getByText("1/2")).toBeVisible();

  await page.getByRole("button", { name: "Rückgängig" }).click();
  // Full check keeps both items in its queue (1/2, not overwritten by the previous smart session).
  await expect(page.getByText("1/2")).toBeVisible();
});

test("counted lot with learned cadence opens pre-filled stepper sheet on Less", async ({
  page,
}) => {
  const householdId = await signIn(page);
  const location = await fridge(page, householdId);
  const eggsId = await foodId(page, householdId, "Eier");

  // 4 distinct add days 10 days apart -> cadence_days = 10, pack_size = 10 (~1/day).
  const oldExpiries = [day(-20), day(-10), day(-2)];
  await sendCommands(page, householdId, [
    {
      type: "add",
      occurred_at: daysAgo(36),
      food_id: eggsId,
      location_id: location,
      expires_on: oldExpiries[0],
      date_kind: "best_before",
      units: 10,
      pack_size: 10,
    },
    {
      type: "use_up",
      occurred_at: daysAgo(27),
      lot: { food_id: eggsId, location_id: location, expires_on: oldExpiries[0] },
      units: 10,
    },
    {
      type: "add",
      occurred_at: daysAgo(26),
      food_id: eggsId,
      location_id: location,
      expires_on: oldExpiries[1],
      date_kind: "best_before",
      units: 10,
      pack_size: 10,
    },
    {
      type: "use_up",
      occurred_at: daysAgo(17),
      lot: { food_id: eggsId, location_id: location, expires_on: oldExpiries[1] },
      units: 10,
    },
    {
      type: "add",
      occurred_at: daysAgo(16),
      food_id: eggsId,
      location_id: location,
      expires_on: oldExpiries[2],
      date_kind: "best_before",
      units: 10,
      pack_size: 10,
    },
    {
      type: "use_up",
      occurred_at: daysAgo(7),
      lot: { food_id: eggsId, location_id: location, expires_on: oldExpiries[2] },
      units: 10,
    },
    {
      type: "add",
      occurred_at: daysAgo(6),
      food_id: eggsId,
      location_id: location,
      expires_on: day(14),
      date_kind: "best_before",
      units: 10,
      pack_size: 10,
    },
  ]);

  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  await page.reload();
  await page.getByRole("link", { name: "Kühlschrank-Check · 1" }).click();
  await expect(page.getByRole("heading", { name: "Eier" })).toBeVisible();

  await page.getByRole("button", { name: "Weniger", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Wie viele Eier sind noch da?" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("Meist ~1/Tag · ~4 übrig?")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "4", exact: true })).toBeVisible();

  // Keyboard Tab + Enter while the counted sheet is open must stay inside the dialog and never activate Weg behind it.
  await expect
    .poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]'))))
    .toBe(true);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(dialog).toBeVisible();
  await expect(page.getByText("Eier ist weg")).toBeHidden();
  await expect
    .poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]'))))
    .toBe(true);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  // Focus returns to the Weniger button and stock was not marked gone.
  await expect(page.getByRole("heading", { name: "Eier" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Weniger", exact: true })).toBeFocused();

  await page.getByRole("button", { name: "Weniger", exact: true }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Bestätigen" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Eier — noch 4 Stück")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Kühlschrank ist aktuell" })).toBeVisible();
});

test("Back button steps back through Still, Skip, and Gone including from Done", async ({
  page,
}) => {
  const householdId = await signIn(page);
  const location = await fridge(page, householdId);
  const add = async (name: string, ago: number) => ({
    type: "add",
    occurred_at: daysAgo(ago),
    food_id: await foodId(page, householdId, name),
    location_id: location,
    expires_on: day(20),
    date_kind: "best_before",
    units: 1,
  });
  await sendCommands(page, householdId, [
    await add("Paprika", 26),
    await add("Frischkäse", 25),
    await add("Butter", 24),
  ]);

  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  await page.getByRole("link", { name: "Kühlschrank-Check · 3" }).click();

  // Card 1: Paprika — Back is not shown yet; tap Noch da by mistake.
  await expect(page.getByRole("heading", { name: "Paprika" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Zurück", exact: true })).toBeHidden();
  await page.getByRole("button", { name: "Noch da", exact: true }).click();

  // Card 2: Frischkäse — tap Überspringen by mistake.
  await expect(page.getByRole("heading", { name: "Frischkäse" })).toBeVisible();
  await page.getByRole("button", { name: "Überspringen" }).click();

  // Card 3: Butter — tap Weggeworfen by mistake -> lands on Done.
  await expect(page.getByRole("heading", { name: "Butter" })).toBeVisible();
  await page.getByRole("button", { name: /^Weg.?geworfen$/ }).click();
  await expect(page.getByRole("heading", { name: "Kühlschrank ist aktuell" })).toBeVisible();

  // Step back from Done -> Butter returns (undoes Weggeworfen).
  await page.getByRole("button", { name: "Letzte Karte" }).click();
  await expect(page.getByRole("heading", { name: "Butter" })).toBeVisible();
  await expect(page.getByText("3/3")).toBeVisible();

  // Step back again -> Frischkäse returns (clears Skip snooze).
  await page.getByRole("button", { name: "Zurück", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Frischkäse" })).toBeVisible();
  await expect(page.getByText("2/3")).toBeVisible();

  // Step back again -> Paprika returns (undoes Noch da).
  await page.getByRole("button", { name: "Zurück", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Paprika" })).toBeVisible();
  await expect(page.getByText("1/3")).toBeVisible();

  // Now answer correctly: Paprika = Gegessen, Frischkäse = Noch da, Butter = Noch da.
  await page.getByRole("button", { name: "Gegessen", exact: true }).click();
  await page.getByRole("button", { name: "Noch da", exact: true }).click();
  await page.getByRole("button", { name: "Noch da", exact: true }).click();

  await expect(page.getByRole("heading", { name: "Kühlschrank ist aktuell" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Das eine, das weg war" })).toBeVisible();
  await expect(
    page
      .getByRole("group", { name: "Was ist mit Paprika passiert" })
      .getByRole("button", { name: "Gegessen", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("übersprungen")).toBeHidden();

  // Inventory reflects the corrected answers: Frischkäse & Butter remain, Paprika is gone.
  await page.goto(`/h/${householdId}/inventory`);
  await expect(page.getByText("Frischkäse", { exact: true })).toBeVisible();
  await expect(page.getByText("Butter", { exact: true })).toBeVisible();
  await expect(page.getByText("Paprika", { exact: true })).toBeHidden();
});

test("drinks show Getrunken directly and Back restores from Done", async ({ page }) => {
  const householdId = await signIn(page);
  await sendCommands(page, householdId, [
    {
      type: "add",
      occurred_at: daysAgo(46),
      food_id: await foodId(page, householdId, "Wasser"),
      location_id: await fridge(page, householdId),
      expires_on: day(20),
      date_kind: "best_before",
      units: 1,
    },
  ]);
  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  await page.getByRole("link", { name: "Kühlschrank-Check · 1" }).click();
  const drunk = page.getByRole("button", { name: "Getrunken", exact: true });
  await expect(drunk).toBeVisible();
  await expect(page.getByRole("button", { name: "Noch da", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Weg.?geworfen$/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Weniger", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Weg (unbekannt)", exact: true })).toBeVisible();

  await drunk.click();
  await expect(page.getByText("Wasser getrunken")).toBeVisible();
  await expect(drunk).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Letzte Karte" }).click();
  await expect(page.getByRole("heading", { name: "Wasser" })).toBeVisible();
  await expect(page.getByText("Wasser getrunken")).toBeHidden();
  await expect(drunk).toBeVisible();
});

test("reclassification dismisses stale toast and keeps edits when undoing another card", async ({
  page,
}) => {
  const householdId = await signIn(page);
  const location = await fridge(page, householdId);
  const add = async (name: string, ago: number) => ({
    type: "add",
    occurred_at: daysAgo(ago),
    food_id: await foodId(page, householdId, name),
    location_id: location,
    expires_on: day(20),
    date_kind: "best_before",
    units: 1,
  });
  await sendCommands(page, householdId, [await add("Paprika", 25), await add("Frischkäse", 24)]);

  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  await page.getByRole("link", { name: "Kühlschrank-Check · 2" }).click();

  await expect(page.getByRole("heading", { name: "Paprika" })).toBeVisible();
  await page.getByRole("button", { name: "Gegessen", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Frischkäse" })).toBeVisible();
  await page.getByRole("button", { name: "Gegessen", exact: true }).click();

  await expect(page.getByRole("heading", { name: "Kühlschrank ist aktuell" })).toBeVisible();
  await expect(page.getByText("Frischkäse zur Einkaufsliste hinzugefügt")).toBeVisible();

  // Reclassify Paprika while Frischkäse's toast is still active: Frischkäse's toast survives.
  const paprika = page.getByRole("group", { name: "Was ist mit Paprika passiert" });
  await paprika.getByRole("button", { name: /^Weg.?geworfen$/ }).click();
  await expect(paprika.getByRole("button", { name: /^Weg.?geworfen$/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  // Undoing Frischkäse via its toast reopens Frischkäse without losing Paprika's reclassification.
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(page.getByRole("heading", { name: "Frischkäse" })).toBeVisible();
  await page.getByRole("button", { name: "Noch da", exact: true }).click();

  await expect(page.getByRole("heading", { name: "Kühlschrank ist aktuell" })).toBeVisible();
  await expect(paprika.getByRole("button", { name: /^Weg.?geworfen$/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  // Reclassifying the toasted row itself dismisses its stale toast immediately.
  await page.getByRole("button", { name: "Letzte Karte" }).click();
  await expect(page.getByRole("heading", { name: "Frischkäse" })).toBeVisible();
  await page.getByRole("button", { name: "Gegessen", exact: true }).click();
  await expect(page.getByText("Frischkäse zur Einkaufsliste hinzugefügt")).toBeVisible();
  const frischkaese = page.getByRole("group", { name: "Was ist mit Frischkäse passiert" });
  await frischkaese.getByRole("button", { name: /^Weg.?geworfen$/ }).click();
  await expect(page.getByText("Frischkäse zur Einkaufsliste hinzugefügt")).toBeHidden();
});

test("detached toast Undo updates saved run and offline Back restores the card", async ({
  page,
}) => {
  const householdId = await signIn(page);
  const location = await fridge(page, householdId);
  const add = async (name: string, ago: number) => ({
    type: "add",
    occurred_at: daysAgo(ago),
    food_id: await foodId(page, householdId, name),
    location_id: location,
    expires_on: day(20),
    date_kind: "best_before",
    units: 1,
  });
  await sendCommands(page, householdId, [await add("Paprika", 25), await add("Frischkäse", 24)]);

  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  await page.getByRole("link", { name: "Kühlschrank-Check · 2" }).click();

  // Answer Paprika, detour to Add, click Undo while detached, then return to Check.
  await expect(page.getByRole("heading", { name: "Paprika" })).toBeVisible();
  await page.getByRole("button", { name: "Gegessen", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Frischkäse" })).toBeVisible();
  await page.getByRole("link", { name: "Etwas Fehlendes hinzufügen" }).click();
  await expect(page).toHaveURL(`/h/${householdId}/add`);
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await page.goBack();

  // Resumed run shows Paprika again (not stale Frischkäse / not stale recap).
  await expect(page.getByRole("heading", { name: "Paprika" })).toBeVisible();
  await expect(page.getByText("1/2")).toBeVisible();

  // Keyboard focus stays on Noch da across cards instead of dropping to BODY.
  const still = page.getByRole("button", { name: "Noch da", exact: true });
  await still.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Frischkäse" })).toBeVisible();
  await expect(still).toBeFocused();

  // Offline Back: abort command delivery, answer Frischkäse, then click Letzte Karte.
  await page.route(`**/api/households/${householdId}/commands`, (route) => route.abort());
  await page.getByRole("button", { name: "Gegessen", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Kühlschrank ist aktuell" })).toBeVisible();
  await page.getByRole("button", { name: "Letzte Karte" }).click();
  await expect(page.getByRole("heading", { name: "Frischkäse" })).toBeVisible();
  await expect(page.getByText("2/2")).toBeVisible();
});
