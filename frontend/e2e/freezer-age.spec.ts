import { expect, type Page, test } from "@playwright/test";
import { day, daysAgo, foodId, fridge, sendCommands, signIn, stopClock } from "./support";

async function freezerOf(page: Page, householdId: string): Promise<string> {
  return page.evaluate(async (householdId) => {
    const detail = await (await fetch(`/api/households/${householdId}`)).json();
    return detail.locations.find((l: { kind: string }) => l.kind === "freezer").id;
  }, householdId);
}

test("a link to the freezer lists what has been in longest first and says since when", async ({
  page,
}) => {
  const householdId = await signIn(page);
  const freezer = await freezerOf(page, householdId);
  const frozen = async (name: string, ago: number, expiresIn: number) => ({
    type: "add",
    occurred_at: daysAgo(ago),
    food_id: await foodId(page, householdId, name),
    location_id: freezer,
    expires_on: day(expiresIn),
    date_kind: "best_before",
    estimated: true,
    units: 1,
  });
  // By name and by date Brot would come first. It went in last, so it comes last.
  const toast = await frozen("Toastbrot", 120, 70);
  await sendCommands(page, householdId, [await frozen("Brot", 20, 5), toast]);
  // Someone saw the toast today. Unseen for months, the row would ask whether it is still there.
  const { food_id, location_id, expires_on } = toast;
  await sendCommands(page, householdId, [
    { type: "confirm", lot: { food_id, location_id, expires_on } },
  ]);

  await page.goto(`/h/${householdId}/inventory?place=${freezer}`);

  await expect(page.getByRole("button", { name: /^Gefrierfach · 2/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.locator(".inventory-link")).toHaveText([
    /Toastbrot.*Eingefroren vor 4 Monaten/,
    /Brot.*Eingefroren vor 3 Wochen/,
  ]);
});

test("food frozen today and taken out again shows only its date", async ({ page }) => {
  const householdId = await signIn(page);
  const now = await stopClock(page);
  const [cold, freezer] = [await fridge(page, householdId), await freezerOf(page, householdId)];
  const milk = await foodId(page, householdId, "Milch");
  const fresh = { food_id: milk, location_id: cold, expires_on: day(5, now) };
  const iced = { food_id: milk, location_id: freezer, expires_on: day(90, now) };
  await sendCommands(page, householdId, [
    { type: "add", ...fresh, date_kind: "best_before", units: 1 },
    { type: "freeze", lot: fresh, to_location_id: freezer, expires_on: day(90, now) },
  ]);
  await page.goto(`/h/${householdId}/inventory`);
  const row = page.locator(".inventory-link", { hasText: "Milch" });
  await expect(row).toContainText("Eingefroren heute");

  await sendCommands(page, householdId, [{ type: "move", lot: iced, to_location_id: cold }]);
  await page.reload();

  await expect(
    page
      .getByRole("group", { name: "Ort", exact: true })
      .getByRole("button", { name: /^Kühlschrank · 1/ }),
  ).toBeVisible();
  await expect(row).not.toContainText("Eingefroren");
});
