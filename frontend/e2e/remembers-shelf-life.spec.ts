import { expect, test } from "@playwright/test";
import { day, foodId, fridge, sendCommands, signIn } from "./support";

const SHOTS = process.env.E2E_SHOTS;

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
  await page.getByRole("button", { name: "Datum ändern" }).click();
  const setDate = page.getByRole("dialog", { name: "Was steht auf der Packung?" });
  await setDate.getByRole("button", { name: "+1 Woche" }).click();
  await setDate.getByRole("button", { name: /^Speichern/ }).click();
  await expect(page.getByText(/^Speis hat dazugelernt/)).toBeVisible();

  // In the app, not by reloading: a reload can restore the catalog cached before the save.
  await page.getByRole("button", { name: "Zurück" }).click();
  await page.getByRole("link", { name: "Haushalt und Einstellungen" }).click();
  await expect(page.getByRole("link", { name: /^Was Speis sich merkt/ })).toContainText(
    "1 gemerkt",
  );
  await page.getByRole("link", { name: /^Was Speis sich merkt/ }).click();
  await page.getByRole("button", { name: /^Haltbarkeiten/ }).click();
  const learned = page.getByRole("region", { name: "Haltbarkeiten" });
  const row = learned.getByRole("button", { name: /^Milch · Kühlschrank/ });
  await expect(row).toContainText("~ 1 Woche · gelernt aus deinem letzten Eintrag");
  if (SHOTS) {
    await expect(page.getByText(/^Speis hat dazugelernt/)).toBeHidden({ timeout: 10_000 });
    await page.screenshot({ path: `${SHOTS}/remembers-shelf-lives.png` });
  }

  await page.getByRole("searchbox").fill("Vorrat");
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

  await page.getByRole("button", { name: "Zurück zum Haushalt" }).click();
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await page.getByRole("group", { name: "Häufig" }).getByRole("button", { name: "Milch" }).click();
  await expect(
    page.getByText("Geschätzt · üblich für Milchprodukte & Eier · mind. haltbar"),
  ).toBeVisible();
});
