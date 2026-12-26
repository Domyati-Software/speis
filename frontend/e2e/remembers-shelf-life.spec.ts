import { expect, test } from "@playwright/test";
import {
  day,
  foodId,
  fridge,
  openLotDate,
  openSettings,
  outside,
  press,
  saveLotDate,
  sendCommands,
  setTextSize,
  signIn,
} from "./support";

const SHOTS = process.env.E2E_SHOTS;

test("Intelligence opens remembered shelf lives for direct editing", async ({ page }) => {
  const householdId = await signIn(page);
  const id = await foodId(page, householdId, "Butter");
  await page.goto(`/h/${householdId}/food/${id}`);
  await openSettings(page);
  await page.getByText(/^Kühlschrank: hält sich/).click();
  const sheet = page.getByRole("dialog", { name: "Butter · Kühlschrank" });
  const days = sheet.getByRole("textbox", { name: "Haltbarkeit" });
  await days.fill("30");
  await days.press("Enter");
  await expect(page.getByText("Butter · Kühlschrank: 30 Tage festgelegt")).toBeVisible();
  await page.getByRole("button", { name: "Zurück", exact: true }).click();
  await page.getByRole("link", { name: "Zuhause" }).click();

  await expect(page.getByText("Was Speis sich merkt", { exact: true })).toHaveCount(0);
  const shortcut = page.getByRole("link", { name: "Speis Intelligence", exact: true });
  await expect(shortcut).toBeInViewport();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/home-intelligence.png` });
  await shortcut.click();
  await page.getByRole("link", { name: /^Küchenwissen ansehen/ }).click();
  const butter = page.getByRole("button", { name: /^Butter · Kühlschrank/ });
  await butter.click();
  const save = sheet.getByRole("button", { name: "Festlegen" });
  await expect(days).toHaveValue("30");
  await expect(save).toBeDisabled();
  for (const invalid of ["", "0", "1.5", "3651"]) {
    await days.fill(invalid);
    await expect(save).toBeDisabled();
    await expect(sheet.getByRole("alert")).toContainText("1 bis 3650");
  }
  await days.fill("3650");
  await expect(save).toBeEnabled();
  await expect(sheet.getByRole("button", { name: "Ein Tag mehr" })).toBeDisabled();
  await days.fill("59");
  await sheet.getByRole("button", { name: "Ein Tag mehr" }).click();
  await expect(days).toHaveValue("60");
  await save.click();
  await expect(butter).toContainText("60 Tage · von dir festgelegt");
  await page.getByRole("button", { name: "Zurück", exact: true }).click();
  await expect(page).toHaveURL(`/h/${householdId}/intelligence`);
  await page.getByRole("button", { name: "Zurück zur Startseite", exact: true }).click();
  await expect(page).toHaveURL(`/h/${householdId}`);
  await expect(shortcut).toBeInViewport();
});

test("a learned shelf life is listed with what Speis remembers, and forgetting it brings back the usual estimate", async ({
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
      expires_on: day(8),
      date_kind: "best_before",
      units: 1,
      estimated: true,
    },
  ]);

  await page.goto(`/h/${householdId}/food/${milk}`);
  const setDate = await openLotDate(page, page.getByRole("button", { name: "Datum ändern" }));
  await setDate.getByRole("button", { name: "+1 Woche" }).click();
  await saveLotDate(page);
  await expect(page.getByText(/^Dazugelernt/)).toBeVisible();

  // In the app, not by reloading: a reload can restore the catalog cached before the save.
  await page.getByRole("button", { name: "Zurück" }).click();
  await page.getByRole("link", { name: "Haushalt und Einstellungen" }).click();
  await page
    .getByRole("main")
    .getByRole("link", { name: /^Speis Intelligence/ })
    .click();
  await page.getByRole("link", { name: /^Küchenwissen ansehen/ }).click();
  await page.getByRole("button", { name: /^Haltbarkeiten/ }).click();
  const learned = page.getByRole("region", { name: "Haltbarkeiten" });
  const row = learned.getByRole("button", { name: /^Milch · Kühlschrank/ });
  await expect(row).toContainText("~ 1 Woche · gelernt aus deinem letzten Eintrag");
  if (SHOTS) {
    await expect(page.getByText(/^Dazugelernt/)).toBeHidden({ timeout: 10_000 });
    await page.screenshot({ path: `${SHOTS}/remembers-shelf-lives.png` });
  }

  await page.setViewportSize({ width: 320, height: 640 });
  const shelfLifeFilter = page.getByRole("button", { name: /^Haltbarkeiten/ });
  await expect(shelfLifeFilter).toBeInViewport({ ratio: 1 });
  await page.getByRole("searchbox").fill("Vorrat");
  await expect(shelfLifeFilter).toContainText("0");
  await expect(row).toBeHidden();
  await page.getByRole("searchbox").fill("kühl");
  await expect(row).toBeVisible();

  await row.click();
  const sheet = page.getByRole("dialog", { name: "Milch · Kühlschrank" });
  await expect(sheet.getByText("Speis hat das aus deinem letzten Eintrag gelernt.")).toBeVisible();
  await expect(sheet.getByRole("link", { name: "Zum Lebensmittel" })).toBeVisible();
  if (SHOTS) {
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${SHOTS}/remembers-forget-sheet.png` });
  }
  await sheet.getByRole("button", { name: /^Vergessen/ }).click();
  await expect(page.getByText("Milch · Kühlschrank vergessen")).toBeVisible();
  await expect(row).toBeHidden();

  await page.getByRole("button", { name: "Zurück", exact: true }).click();
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await page.getByRole("group", { name: "Häufig" }).getByRole("button", { name: "Milch" }).click();
  await expect(
    page.getByText("Geschätzt · üblich für Milchprodukte & Eier · mind. haltbar"),
  ).toBeVisible();
});

test("a fixed shelf life is listed as set by you, and forgetting it leaves what Speis learned", async ({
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
      expires_on: day(8),
      date_kind: "best_before",
      units: 1,
      estimated: false,
    },
  ]);

  await page.goto(`/h/${householdId}/food/${milk}`);
  await openSettings(page);
  await page.getByText(/^Kühlschrank: hält sich/).click();
  const fix = page.getByRole("dialog", { name: "Milch · Kühlschrank" });
  await fix.getByRole("button", { name: "Ein Tag mehr" }).click();
  await fix.getByRole("button", { name: "Ein Tag mehr" }).click();
  await fix.getByRole("button", { name: "Festlegen" }).click();
  await expect(page.getByText("Milch · Kühlschrank: 10 Tage festgelegt")).toBeVisible();

  // In the app, not by reloading: a reload can restore the catalog cached before the save.
  await page.getByRole("button", { name: "Zurück" }).click();
  await page.getByRole("link", { name: "Haushalt und Einstellungen" }).click();
  await page
    .getByRole("main")
    .getByRole("link", { name: /^Speis Intelligence/ })
    .click();
  await page.getByRole("link", { name: /^Küchenwissen ansehen/ }).click();
  await page.getByRole("button", { name: /^Haltbarkeiten/ }).click();
  const row = page
    .getByRole("region", { name: "Haltbarkeiten" })
    .getByRole("button", { name: /^Milch · Kühlschrank/ });
  await expect(row).toContainText("10 Tage · von dir festgelegt");

  await row.click();
  const sheet = page.getByRole("dialog", { name: "Milch · Kühlschrank" });
  const forget = sheet.getByRole("button", { name: /^Vergessen/ });
  await expect(forget).toContainText("Speis schätzt wieder aus deinen Einträgen.");
  await expect(sheet.getByRole("button", { name: /^Wieder schätzen lassen/ })).toHaveCount(0);
  if (SHOTS) {
    await expect(page.getByText("Milch · Kühlschrank: 10 Tage festgelegt")).toBeHidden({
      timeout: 10_000,
    });
    await page.screenshot({ path: `${SHOTS}/remembers-fixed-sheet.png` });
  }
  await forget.click();
  await expect(page.getByText("Milch · Kühlschrank vergessen")).toBeVisible();
  await expect(row).toContainText("~ 8 Tage · gelernt aus deinem letzten Eintrag");

  await row.click();
  await expect(forget).toContainText("Speis schätzt wieder wie am Anfang.");
  await forget.click();
  await expect(row).toBeHidden();
});

test("Intelligence counts what the household has taught Speis", async ({ page }) => {
  const householdId = await signIn(page);
  const card = (title: string) => page.getByRole("listitem").filter({ hasText: title });

  // A new household has taught nothing yet, so the cards carry no numbers.
  await page.goto(`/h/${householdId}/intelligence`);
  await expect(card("Wo was hingehört")).toBeVisible();
  await expect(page.getByText("gemerkt")).toHaveCount(0);

  const location = await fridge(page, householdId);
  const add = async (name: string) => ({
    type: "add",
    food_id: await foodId(page, householdId, name),
    location_id: location,
    expires_on: day(5),
    date_kind: "best_before",
    units: 1,
  });
  const butter = await add("Butter");
  await sendCommands(page, householdId, [
    butter,
    await add("Paprika"),
    { type: "link_barcode", barcode: "4006040000013", food_id: butter.food_id },
  ]);
  await page.reload();

  await expect(card("Barcodes")).toContainText("1 gemerkt");
  await expect(card("Wo was hingehört")).toContainText("2 gemerkt");
  await expect(card("Bon-Zeilen")).not.toContainText("gemerkt");
});

test("a long entry of days loses its zeros, never a digit that counts", async ({ page }) => {
  const id = await signIn(page);
  const food_id = await foodId(page, id, "Butter");
  const location_id = await fridge(page, id);
  await sendCommands(page, id, [{ type: "set_shelf_life", food_id, location_id, days: 3650 }]);
  await page.goto(`/h/${id}/remembers`);
  await page.getByRole("button", { name: /3650 Tage/ }).click();
  const sheet = page.getByRole("dialog", { name: "Butter · Kühlschrank" });
  const days = sheet.getByRole("textbox", { name: "Haltbarkeit" });
  await days.selectText();
  await page.keyboard.type("000365");
  await expect(days).toHaveValue("365");
  // Six digits that all count stay too, with the reason why they cannot be saved.
  await days.selectText();
  await page.keyboard.insertText("100000");
  await expect(days).toHaveValue("100000");
  await expect(sheet.getByRole("alert")).toBeVisible();
  await days.selectText();
  await page.keyboard.insertText("001000");
  await sheet.getByRole("button", { name: "Festlegen" }).click();
  await expect(page.getByText("Butter · Kühlschrank: 1000 Tage festgelegt")).toBeVisible();
});

for (const text of [16, 32])
  for (const by of ["finger", "mouse"] as const) {
    test(`typed days stay in sight, and the first press of a ${by} counts, with ${text} px text`, async ({
      page,
    }) => {
      const id = await signIn(page);
      const food_id = await foodId(page, id, "Butter");
      const location_id = await fridge(page, id);
      await sendCommands(page, id, [{ type: "set_shelf_life", food_id, location_id, days: 3650 }]);
      await page.goto(`/h/${id}/remembers`);
      await setTextSize(page, text);
      await page.getByRole("button", { name: /3650 Tage/ }).click();
      const sheet = page.getByRole("dialog", { name: "Butter · Kühlschrank" });
      const days = sheet.getByRole("textbox", { name: "Haltbarkeit" });
      for (const width of [320, 360, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await days.selectText();
        await page.keyboard.type("00365");
        expect(await outside(page), `typed at ${width} px`).toEqual([]);
        await days.blur();
        await expect(days).toHaveValue("365");
        expect(await outside(page), `left at ${width} px`).toEqual([]);
        await days.selectText();
        await page.keyboard.type("00365");
        await press(page, by, sheet.getByRole("button", { name: "Ein Tag mehr" }), 0.08);
        await expect(days).toHaveValue("366");
        await days.selectText();
        await page.keyboard.type("00365");
        await press(page, by, sheet.getByRole("button", { name: "Ein Tag weniger" }), 0.92);
        await expect(days).toHaveValue("364");
      }
      // What is no number of days stays as typed, with the reason below it.
      await days.selectText();
      await page.keyboard.type("0");
      await days.blur();
      await expect(days).toHaveValue("0");
      await expect(sheet.getByRole("alert")).toBeVisible();
      await days.selectText();
      await page.keyboard.type("00365");
      await press(page, by, sheet.getByRole("button", { name: "Festlegen" }));
      await expect(page.getByText("Butter · Kühlschrank: 365 Tage festgelegt")).toBeVisible();
    });
  }
