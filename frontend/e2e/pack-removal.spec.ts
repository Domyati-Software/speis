import { expect, test } from "@playwright/test";
import { day, foodId, fridge, sendCommands, signIn } from "./support";

for (const name of ["Wasser", "Eier"]) {
  test(`${name}: individual removal preserves pack mode and main action removes a pack`, async ({
    page,
  }) => {
    const household = await signIn(page);
    const food = await foodId(page, household, name);
    const location = await fridge(page, household);
    await sendCommands(page, household, [
      { type: "set_pack_size", food_id: food, pack_size: null },
      { type: "set_pack_size", food_id: food, pack_size: 6, keep_mode: true },
      {
        type: "add",
        food_id: food,
        location_id: location,
        units: 2,
        expires_on: day(60),
        date_kind: "best_before",
      },
    ]);
    await page.goto(`/h/${household}/food/${food}`);
    const card = page.getByRole("article");
    await expect(card).toContainText("2 × 6");
    await card
      .getByRole("button", {
        name: name === "Wasser" ? "Einzelne Flaschen entnehmen" : "Einzelne Stücke entnehmen",
      })
      .click();
    const consume = name === "Wasser" ? "Getrunken" : "Gegessen";
    await card.getByRole("button", { name: consume, exact: true }).last().click();
    await expect(card).toContainText("1 + 5/6");
    await expect(card.getByRole("button", { name: "Eins mehr", exact: true })).toBeHidden();
    await card.getByRole("button", { name: consume, exact: true }).click();
    await expect(card).toContainText("1 × 6");
    await page.reload();
    await expect(page.getByRole("article")).toContainText("1 × 6");
  });
}
