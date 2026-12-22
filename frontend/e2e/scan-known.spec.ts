import { expect, test } from "@playwright/test";
import { fakeCamera, stopBarcodeCamera } from "./camera";
import { finishAndOpenInventory, foodId, sendCommands, signIn } from "./support";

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
  await finishAndOpenInventory(page);
  await expect(page.getByRole("link", { name: /^Milch / })).toBeVisible();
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

  await stopBarcodeCamera(page);
  await list.getByRole("button", { name: "Milch entfernen" }).click();
  await expect(list.getByRole("button", { name: /^Milch / })).toBeHidden();
  await expect(page.getByText("Milch entfernt")).toBeVisible();
  await expect(page.getByRole("button", { name: "0 hinzugefügt" })).toBeVisible();

  await page.getByRole("button", { name: "Auspacken beenden" }).click();
  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Was willst du nicht doppelt kaufen?" }),
  ).toBeVisible();
  // Milk the household had for a moment is listed as one it is out of.
  await expect(page.getByRole("link", { name: /^Milch / })).toHaveText(/nichts mehr da$/);
});
