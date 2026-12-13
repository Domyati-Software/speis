import { expect, test } from "@playwright/test";
import { signIn } from "./support";

const banner = "Neue Version verfügbar.";

test("the app offers to refresh when the server has a newer build", async ({ page }) => {
  await page.route("/version.json", (route) => route.fulfill({ json: { id: "newer" } }));
  await signIn(page);

  await expect(page.getByText(banner)).toBeVisible();
  await expect(page.getByRole("button", { name: "Neu laden" })).toBeVisible();

  await page.getByRole("link", { name: "Einkaufen" }).click();
  const field = page.getByRole("combobox");
  await field.fill("Geburtstagskerzen");
  await field.press("Enter");
  const undo = page.getByRole("button", { name: "Rückgängig" });
  await expect(undo).toBeVisible();
  await expect(page.getByText(banner)).toBeHidden();
  await undo.click();
  await expect(page.getByText(banner)).toBeVisible();
});

test("the same build on the server shows nothing", async ({ page }) => {
  // The dev server runs the build "dev".
  let asked = false;
  await page.route("/version.json", (route) => {
    asked = true;
    return route.fulfill({ json: { id: "dev" } });
  });
  await signIn(page);

  await expect.poll(() => asked).toBe(true);
  await expect(page.getByText(banner)).toHaveCount(0);
});
