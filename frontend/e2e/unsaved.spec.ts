import { expect, type Page, test } from "@playwright/test";
import { day, foodId, fridge, sendCommands, signIn } from "./support";

const leave = (page: Page) => page.getByRole("dialog", { name: "Rezept nicht speichern?" });

async function newRecipe(page: Page) {
  const householdId = await signIn(page);
  await page.getByRole("link", { name: "Rezepte" }).click();
  await page.getByRole("link", { name: "Rezept anlegen" }).click();
  await expect(page.getByLabel("Rezeptname")).toBeVisible();
  return householdId;
}

test("closing a recipe someone started asks before it throws the text away", async ({ page }) => {
  await newRecipe(page);
  await page.getByLabel("Rezeptname").fill("Linsensuppe");

  await page.getByRole("button", { name: "Abbrechen" }).click();
  await leave(page).getByRole("button", { name: "Weiter bearbeiten" }).click();

  await expect(leave(page)).toBeHidden();
  await expect(page.getByLabel("Rezeptname")).toHaveValue("Linsensuppe");

  await page.getByRole("button", { name: "Abbrechen" }).click();
  await leave(page).getByRole("button", { name: "Verwerfen" }).click();

  await expect(page.getByText("Dein erstes Rezept")).toBeVisible();
});

test("the browser's Back asks too", async ({ page }) => {
  await newRecipe(page);
  await page.getByLabel("Zubereitung und Notizen").fill("Linsen waschen.");

  await page.goBack();

  await expect(leave(page)).toBeVisible();
  await expect(page.getByLabel("Zubereitung und Notizen")).toHaveValue("Linsen waschen.");
});

test("an untouched recipe closes without a question", async ({ page }) => {
  await newRecipe(page);
  await page.getByLabel("Rezeptname").fill("Linsensuppe");
  await page.getByLabel("Rezeptname").fill("");

  await page.getByRole("button", { name: "Abbrechen" }).click();

  await expect(page.getByText("Dein erstes Rezept")).toBeVisible();
  await expect(leave(page)).toHaveCount(0);
});

test("saving and deleting an edited recipe ask nothing", async ({ page }) => {
  await newRecipe(page);
  await page.getByLabel("Rezeptname").fill("Linsensuppe");
  await page.getByRole("button", { name: "Rezept speichern" }).click();
  await expect(page.getByRole("heading", { name: "Linsensuppe" })).toBeVisible();

  await page.getByRole("button", { name: "Rezept bearbeiten" }).click();
  await page.getByLabel("Rezeptname").fill("Rote Linsensuppe");
  await page.getByRole("button", { name: "Rezept löschen" }).click();

  await expect(page.getByText("Linsensuppe gelöscht")).toBeVisible();
  await expect(leave(page)).toHaveCount(0);
});

test("a tap beside the cook sheet keeps it open once something was chosen", async ({ page }) => {
  const householdId = await signIn(page);
  const mince = await foodId(page, householdId, "Hackfleisch");
  const recipeId = crypto.randomUUID();
  await sendCommands(page, householdId, [
    {
      type: "add",
      food_id: mince,
      location_id: await fridge(page, householdId),
      expires_on: day(1),
      date_kind: "use_by",
      units: 1,
    },
    {
      type: "save_recipe",
      recipe_id: recipeId,
      name: "Bolognese",
      servings: 2,
      steps: "",
      ingredients: [{ food_id: mince, amount: "500 g", staple: false }],
    },
  ]);
  await page.goto(`/h/${householdId}/recipe/${recipeId}`);
  const sheet = page.getByRole("dialog", { name: "Was hast du verbraucht?" });
  const beside = () => page.mouse.click(10, 10);

  await page.getByRole("button", { name: "Das koche ich" }).click();
  await expect(sheet).toBeVisible();
  await beside();
  await expect(sheet).toBeHidden();

  await page.getByRole("button", { name: "Das koche ich" }).click();
  const some = sheet.getByRole("group", { name: "Hackfleisch" }).getByRole("button", {
    name: "Rest übrig",
  });
  await some.click();
  await beside();
  await expect(some).toHaveAttribute("aria-pressed", "true");

  await sheet.getByRole("button", { name: "Schließen" }).click();
  await expect(sheet).toBeHidden();
});
