import { expect, test } from "@playwright/test";
import { fakeCamera } from "./camera";
import { foodId, sendCommands, signIn } from "./support";

const LINKED = "4006381333931";

test.use({ launchOptions: fakeCamera(LINKED) });

test("a package the household scanned before is added right away", async ({ page }) => {
  const householdId = await signIn(page);
  const milk = await foodId(page, householdId, "Milch");
  await sendCommands(page, householdId, [{ type: "link_barcode", barcode: LINKED, food_id: milk }]);

  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await page.getByRole("button", { name: "Barcode", exact: true }).click();

  const list = page.getByRole("region", { name: "In diesem Einkauf gescannt" });
  await expect(list.getByRole("button", { name: /^Milch .*gerade eben/ })).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByText("Unbekannter Barcode")).toBeHidden();
  await expect(page.getByRole("button", { name: "1 hinzugefügt" })).toBeVisible();
  await page.getByRole("button", { name: "Fertig ausgepackt" }).click();
  await expect(page.getByText("Milch", { exact: true })).toBeVisible();
});

test("a scanned package can be removed directly from the list", async ({ page }) => {
  const householdId = await signIn(page);
  const milk = await foodId(page, householdId, "Milch");
  await sendCommands(page, householdId, [{ type: "link_barcode", barcode: LINKED, food_id: milk }]);

  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await page.getByRole("button", { name: "Barcode", exact: true }).click();

  const list = page.getByRole("region", { name: "In diesem Einkauf gescannt" });
  await expect(list.getByRole("button", { name: /^Milch .*gerade eben/ })).toBeVisible({
    timeout: 20_000,
  });

  await list.getByRole("button", { name: "Milch entfernen" }).click();
  await expect(list.getByRole("button", { name: /^Milch / })).toBeHidden();
  await expect(page.getByText("Milch entfernt")).toBeVisible();
  await expect(page.getByRole("button", { name: "0 hinzugefügt" })).toBeVisible();

  await page.getByRole("button", { name: "Auspacken beenden" }).click();
  await expect(page.getByText("Milch", { exact: true })).toBeHidden();
});
