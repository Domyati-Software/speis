import { expect, test } from "@playwright/test";
import { chooseLanguage, signIn } from "./support";

test("default places follow the app language until renamed", async ({ page }) => {
  const id = await signIn(page);
  await page.goto(`/h/${id}/settings`);
  const places = page.getByRole("link", { name: /^(Orte|Places)/ });
  await expect(places).toContainText("Kühlschrank, Gefrierfach, Vorratskammer");
  await chooseLanguage(page, "English");
  await expect(places).toContainText("Fridge, Freezer, Pantry");
  await places.click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: "Rename Fridge" }).click();
  const field = page.getByRole("textbox", { name: "Name of the place" });
  await expect(field).toHaveValue("Fridge");
  await field.fill("Cooler");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("button", { name: "Rename Cooler" })).toBeVisible();

  await page.getByRole("button", { name: "Rename Freezer" }).click();
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByRole("button", { name: "Back to the household" }).click();
  await chooseLanguage(page, "Deutsch");
  await expect(places).toContainText("Cooler, Gefrierfach, Vorratskammer");
  await page.reload();
  await expect(places).toContainText("Cooler, Gefrierfach, Vorratskammer");
});
