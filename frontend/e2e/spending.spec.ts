import { expect, test } from "@playwright/test";
import {
  day,
  daysAgo,
  foodId,
  fridge,
  keepMonth,
  sendCommands,
  signIn,
  stopClock,
} from "./support";

test("the balance shows what receipts cost per month and category", async ({ page }) => {
  const householdId = await signIn(page);
  const location = await fridge(page, householdId);
  const now = await stopClock(page);
  await keepMonth(page, now);
  const lastMonth = now.with({ day: 1, hour: 12 }).subtract({ days: 3 });
  const bought = async (name: string, units: number, cents: number | null, at = now) => ({
    type: "add",
    occurred_at: daysAgo(0, at),
    food_id: await foodId(page, householdId, name),
    location_id: location,
    expires_on: day(20, now),
    date_kind: "best_before",
    units,
    ...(cents !== null && { unit_price_cents: cents }),
  });
  await sendCommands(page, householdId, [
    await bought("Milch", 2, 189),
    await bought("Bananen", 1, 129),
    await bought("Brot", 1, 250),
    // Typed in without a receipt: it has no price to count.
    await bought("Salz", 1, null),
    await bought("Tomaten", 2, 199, lastMonth),
  ]);

  await page.goto(`/h/${householdId}/waste`);
  const spending = page.getByRole("region", { name: "Ausgaben nach Kategorie" });

  // It opens on the running month, largest category first.
  await expect(spending).toContainText(/7,57\s€/);
  await expect(spending.getByRole("listitem")).toHaveText([
    /Milchprodukte & Eier.*50\s%.*3,78\s€/,
    /Brot & Brötchen.*33\s%.*2,50\s€/,
    /Obst.*17\s%.*1,29\s€/,
  ]);
  await expect(spending).not.toContainText("Gewürze");

  const month = lastMonth.toLocaleString("de", { month: "long" });
  await spending.getByRole("button", { name: new RegExp(`^${month}: 3,98\\s€$`) }).click();
  await expect(spending.getByRole("listitem")).toHaveText([/Gemüse.*100\s%.*3,98\s€/]);
});

test("without a receipt the balance says how the breakdown fills", async ({ page }) => {
  const householdId = await signIn(page);

  await page.goto(`/h/${householdId}/waste`);

  await expect(page.getByRole("region", { name: "Ausgaben nach Kategorie" })).toContainText(
    "Fügt einen Kassenbon hinzu.",
  );
});
