import { expect, test } from "@playwright/test";
import {
  day,
  foodId,
  fridge,
  openLotDate,
  saveLotDate,
  sendCommands,
  signIn,
  stopClock,
} from "./support";

test("two jars in one batch get their own dates, two weeks apart by tapping +1 week twice", async ({
  page,
}) => {
  const householdId = await signIn(page);
  const now = await stopClock(page);
  const [milk, location] = await Promise.all([
    foodId(page, householdId, "Milch"),
    fridge(page, householdId),
  ]);
  await sendCommands(page, householdId, [
    {
      type: "add",
      food_id: milk,
      location_id: location,
      expires_on: day(2, now),
      date_kind: "best_before",
      units: 2,
    },
  ]);
  await page.goto(`/h/${householdId}/food/${milk}`);
  await expect(page.getByRole("article")).toHaveCount(1);

  const sheet = await openLotDate(page, page.getByRole("button", { name: "Datum ändern" }));
  await expect(sheet.getByText("Wie viele?")).toBeVisible();
  await sheet.getByRole("button", { name: "Eins weniger" }).click();
  const week = sheet.getByRole("button", { name: "+1 Woche" });
  await week.click();
  await week.click();
  await expect(week).toContainText("×2");
  await expect(sheet.getByRole("button", { name: "+1 Monat" })).toBeVisible();
  await page.screenshot({ path: "test-results/stacked-sheet.png" });
  await saveLotDate(page);

  await expect(
    page.getByText("Speis hat dazugelernt: Milch hält sich ~ 2 Wochen (Kühlschrank)"),
  ).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(2);
  await expect(page.getByText("2 im Haus")).toBeVisible();
  await expect(page.getByText("2 Wochen", { exact: true })).toBeVisible();
  await page.screenshot({ path: "test-results/split-date.png", fullPage: true });
});
