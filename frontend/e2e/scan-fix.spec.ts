import { expect, test } from "@playwright/test";
import { fakeCamera, stopBarcodeCamera } from "./camera";
import { finishAndOpenInventory, foodId, sendCommands, signIn } from "./support";

const LINKED = "4006381333931";

test.use({ launchOptions: fakeCamera(LINKED) });

test("a package a remembered code added as the wrong food is fixed from its row", async ({
  page,
}) => {
  const householdId = await signIn(page);
  const [milk, yoghurt] = await Promise.all([
    foodId(page, householdId, "Milch"),
    foodId(page, householdId, "Joghurt"),
  ]);
  await sendCommands(page, householdId, [{ type: "link_barcode", barcode: LINKED, food_id: milk }]);

  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await page.getByRole("button", { name: "Barcode", exact: true }).click();
  const list = page.getByRole("region", { name: "In diesem Einkauf gescannt" });
  await expect(list.getByRole("button", { name: /^Milch .*gerade eben/ })).toBeVisible({
    timeout: 20_000,
  });

  await stopBarcodeCamera(page);
  await list.getByRole("button", { name: "Nicht Milch?" }).click();
  const search = page.getByRole("dialog", { name: "Was ist …3931?" });
  await search.getByRole("searchbox").fill("Joghurt");
  await search
    .getByRole("button", { name: /^Joghurt / })
    .first()
    .click();
  await expect(page.getByText("…3931 ist jetzt Joghurt")).toBeVisible();
  await expect(list.getByRole("button", { name: /^Joghurt .*gerade eben/ })).toBeVisible();
  await expect(list.getByRole("button", { name: /^Milch / })).toBeHidden();
  await finishAndOpenInventory(page);
  await expect(page.getByRole("link", { name: /^Joghurt / })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(async (id) => {
        const links = await (await fetch(`/api/households/${id}/barcodes`)).json();
        return links.map((l: { food_id: string; picked: boolean }) => [l.food_id, l.picked]);
      }, householdId),
    )
    .toEqual([[yoghurt, true]]);
});
