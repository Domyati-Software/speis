import { expect, type Locator, type Page, test } from "@playwright/test";
import { day, doubleText, foodId, fridge, sendCommands, signIn } from "./support";

const SHOTS = process.env.E2E_SHOTS;

/** Turns the wheel over the sheet until its end, as a finger would push it up. */
async function toTheEnd(page: Page, sheet: Locator) {
  const box = await sheet.boundingBox();
  if (!box) throw new Error("The sheet is not on the page");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 20);
  await page.mouse.wheel(0, 5000);
}

for (const height of [568, 640])
  test(`every action of a sheet can be reached on a phone ${height} px high with doubled text`, async ({
    page,
  }) => {
    const id = await signIn(page);
    const food = crypto.randomUUID();
    const add = {
      type: "add",
      food_id: food,
      location_id: await fridge(page, id),
      variant: "ZARTBITTERSCHOKOLADENSPLITTER MIT NÜSSEN",
      date_kind: "best_before",
      units: 123,
      pack_size: 6,
    };
    await sendCommands(page, id, [
      {
        type: "create_food",
        id: food,
        name: "WEIHNACHTSPLÄTZCHEN WEIHNACHTSSCHOKOLADE MIT MANDELSPLITTERN UND MARZIPANFÜLLUNG",
        category: "sweets",
        location_kind: "fridge",
      },
      { ...add, expires_on: day(5) },
      { ...add, expires_on: day(9) },
    ]);
    await doubleText(page);
    await page.setViewportSize({ width: 320, height });
    await page.goto(`/h/${id}/inventory`);
    await page.getByRole("button", { name: "Als Bilder zeigen" }).click();
    await page.getByRole("button", { name: /^Alle WEIHNACHTS.* zeigen$/ }).click();

    // The batches of a food, the second with its own menu.
    const sheet = page.getByRole("dialog");
    const menu = sheet.getByRole("button", { name: /^Aktionen für/ }).last();
    const shot = async (name: string) => {
      if (!SHOTS) return;
      await sheet.evaluate((panel) => Promise.all(panel.getAnimations().map((a) => a.finished)));
      await page.screenshot({ path: `${SHOTS}/large-text-${name}-${height}.png` });
    };
    await expect(sheet).toBeVisible();
    await shot("batches-top");
    await toTheEnd(page, sheet);
    await expect(menu).toBeInViewport({ ratio: 1 });
    await shot("batches-end");
    await menu.click();

    // The menu of that batch.
    const discard = sheet.getByRole("button", { name: "Wegwerfen" });
    await expect(discard).toBeVisible();
    await shot("menu-top");
    await toTheEnd(page, sheet);
    await expect(discard).toBeInViewport({ ratio: 1 });
    await shot("menu-end");
    await discard.click();
    await expect(page.getByRole("dialog", { name: /^Wie viele .*wegwerfen\?$/ })).toBeVisible();
  });

test("a sheet with a list of its own scrolls as one on a short phone with doubled text", async ({
  page,
}) => {
  const id = await signIn(page);
  const foods = await Promise.all(
    ["Milch", "Brot", "Karotten", "Äpfel", "Reis"].map((name) => foodId(page, id, name)),
  );
  await sendCommands(
    page,
    id,
    foods.map((food_id) => ({ type: "shopping_add", food_id })),
  );
  await doubleText(page);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(`/h/${id}/shopping`);
  await page.getByRole("button", { name: "Reihenfolge" }).click();
  const sheet = page.getByRole("dialog", { name: "Reihenfolge" });
  await expect(sheet).toBeVisible();
  await toTheEnd(page, sheet);
  const done = sheet.getByRole("button", { name: "Fertig" });
  await expect(done).toBeInViewport({ ratio: 1 });
  await done.click();
  await expect(sheet).toBeHidden();
});
