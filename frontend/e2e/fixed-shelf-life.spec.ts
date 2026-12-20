import { expect, test } from "@playwright/test";
import { day, foodId, fridge, sendCommands, signIn } from "./support";

const SHOTS = process.env.E2E_SHOTS;

test("days fixed on the food page date the next add, until they are forgotten", async ({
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
  await page.getByRole("button", { name: /^Einstellungen/ }).click();
  const keeps = page.getByText(/^Kühlschrank: hält sich/);
  const estimate = "Kühlschrank: hält sich ~ 8 Tage · üblich für Milchprodukte & Eier";
  const fixed = "Kühlschrank: hält sich 10 Tage · von dir festgelegt";
  await expect(keeps).toHaveText(estimate);
  await keeps.click();
  const sheet = page.getByRole("dialog", { name: "Milch · Kühlschrank" });
  await expect(sheet.getByText("~ 8 Tage", { exact: true })).toBeVisible();
  await expect(sheet.getByRole("button", { name: /^Vergessen/ })).toHaveCount(0);
  await sheet.getByRole("button", { name: "Ein Tag mehr" }).click();
  await sheet.getByRole("button", { name: "Ein Tag mehr" }).click();
  await expect(sheet.getByRole("textbox", { name: "Haltbarkeit" })).toHaveValue("10");
  if (SHOTS) {
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${SHOTS}/food-shelf-life-sheet.png` });
  }
  await sheet.getByRole("button", { name: "Festlegen" }).click();
  await expect(page.getByText("Milch · Kühlschrank: 10 Tage festgelegt")).toBeVisible();
  await expect(keeps).toHaveText(fixed);

  // In the app, not by reloading: a reload can restore the catalog cached before the save.
  await page.getByRole("button", { name: "Zurück" }).click();
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await page.getByRole("group", { name: "Häufig" }).getByRole("button", { name: "Milch" }).click();
  await expect(page.getByText("10 Tage", { exact: true })).toBeVisible();
  await expect(page.getByText("Von dir festgelegt · mind. haltbar")).toBeVisible();
  await expect(page.getByText(/^Geschätzt/)).toHaveCount(0);
  if (SHOTS) {
    await expect(page.getByText(/festgelegt$/)).toBeHidden({ timeout: 10_000 });
    await page.screenshot({ path: `${SHOTS}/add-sheet-fixed.png` });
  }
  await page.getByRole("button", { name: /Echtes Datum eintragen/ }).click();
  const setDate = page.getByRole("dialog", { name: "Was steht auf der Packung?" });
  await expect(setDate.getByText(/^Milch\. Von dir festgelegt: 10 Tage \(/)).toBeVisible();
  await setDate.getByRole("button", { name: "Schätzung behalten" }).click();
  await page.getByRole("button", { name: "Hinzufügen", exact: true }).click();
  await page.getByRole("button", { name: "Fertig ausgepackt" }).click();

  await page.getByRole("link", { name: /Milch in 2 Teilen/ }).click();
  // The lot just added is dated by the fixed days.
  await expect(page.getByRole("article").filter({ hasText: "~10 Tage" })).toHaveCount(1);
  await page.getByRole("button", { name: /^Einstellungen/ }).click();
  await expect(keeps).toHaveText(fixed);
  await keeps.click();
  await expect(sheet.getByRole("button", { name: /^Vergessen/ })).toContainText(
    "Speis schätzt wieder wie üblich.",
  );
  await sheet.getByRole("button", { name: /^Vergessen/ }).click();
  await expect(page.getByText("Milch · Kühlschrank vergessen")).toBeVisible();
  await expect(keeps).toHaveText(estimate);
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(keeps).toHaveText(fixed);
});
