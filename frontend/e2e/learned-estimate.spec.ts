import { expect, test } from "@playwright/test";
import { day, foodId, fridge, sendCommands, signIn } from "./support";

const SHOTS = process.env.E2E_SHOTS;

test("a typed date teaches the estimate, and Speis says what it learned", async ({ page }) => {
  const householdId = await signIn(page);
  const [milk, location] = await Promise.all([
    foodId(page, householdId, "Milch"),
    fridge(page, householdId),
  ]);
  const sealed = { food_id: milk, location_id: location, expires_on: day(8) };
  const opened = { food_id: milk, location_id: location, expires_on: day(3) };
  await sendCommands(page, householdId, [
    { type: "add", ...sealed, date_kind: "best_before", units: 1, estimated: true },
    { type: "add", ...opened, date_kind: "best_before", units: 1, estimated: true },
    { type: "open", lot: opened, opened_expires_on: day(3) },
  ]);

  await page.goto(`/h/${householdId}/food/${milk}`);
  const keeps = page.getByText(/^Kühlschrank: hält sich/);
  await expect(keeps).toHaveText(
    "Kühlschrank: hält sich ~ 8 Tage · üblich für Milchprodukte & Eier",
  );
  const setDate = page.getByRole("dialog", { name: "Was steht auf der Packung?" });

  // An opened lot's date says nothing about how long a sealed pack keeps.
  await page.getByRole("article").first().getByRole("button", { name: "Datum ändern" }).click();
  await setDate.getByRole("button", { name: "+2 Tage" }).click();
  await setDate.getByRole("button", { name: /^Speichern/ }).click();
  await expect(page.getByText("Milch: Datum gespeichert")).toBeVisible();
  await expect(keeps).toContainText("üblich für Milchprodukte & Eier");

  await page.getByRole("article").last().getByRole("button", { name: "Datum ändern" }).click();
  await setDate.getByRole("button", { name: "+1 Woche" }).click();
  await setDate.getByRole("button", { name: /^Speichern/ }).click();
  await expect(
    page.getByText("Speis hat dazugelernt: Milch hält sich ~ 1 Woche (Kühlschrank)"),
  ).toBeVisible();
  await expect(keeps).toHaveText("Kühlschrank: hält sich ~ 1 Woche · gelernt aus deinem letzten Eintrag");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/learned-food-page.png` });

  await page.goto(`/h/${householdId}/add`);
  await page.getByRole("group", { name: "Häufig" }).getByRole("button", { name: "Milch" }).click();
  await expect(
    page.getByText("Geschätzt · gelernt aus deinem letzten Eintrag · mind. haltbar"),
  ).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/learned-add-sheet.png` });
  await page.getByRole("button", { name: /Echtes Datum eintragen/ }).click();
  await expect(
    setDate.getByText(/Unsere Schätzung: ~ 1 Woche .*, gelernt aus deinem letzten Eintrag\./),
  ).toBeVisible();
  await setDate.getByRole("button", { name: "+2 Tage" }).click();
  await setDate.getByRole("button", { name: /^Speichern/ }).click();
  await page.getByRole("button", { name: "Hinzufügen & weiter" }).click();
  await expect(
    page.getByText("Speis hat dazugelernt: Milch hält sich ~ 2 Tage (Kühlschrank)"),
  ).toBeVisible();
});
