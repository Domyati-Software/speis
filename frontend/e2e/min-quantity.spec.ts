import { expect, test } from "@playwright/test";
import { day, foodId, fridge, sendCommands, signIn } from "./support";

const SHOTS = process.env.E2E_SHOTS;

test("cream kept at four goes on the list for what is missing", async ({ page }) => {
  const householdId = await signIn(page);
  const cream = await foodId(page, householdId, "Sahne");
  await sendCommands(page, householdId, [
    {
      type: "add",
      food_id: cream,
      location_id: await fridge(page, householdId),
      expires_on: day(2),
      date_kind: "best_before",
      units: 4,
    },
  ]);

  await page.goto(`/h/${householdId}/food/${cream}`);
  await page.getByRole("button", { name: /^Einstellungen/ }).click();
  const keep = page.getByText("Wie viel soll immer da sein?").locator("../..");
  await expect(keep.getByText("1", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Eins weniger im Haus" }).click();
  await expect(keep.getByText("0", { exact: true })).toBeVisible();
  await expect(page.getByText("Kommt nicht von selbst auf die Einkaufsliste.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Eins weniger im Haus" })).toBeDisabled();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/min-quantity-zero.png` });
  for (const next of ["1", "2", "3", "4"]) {
    await page.getByRole("button", { name: "Eins mehr im Haus" }).click();
    await expect(keep.getByText(next, { exact: true })).toBeVisible();
  }
  await expect(
    page.getByText("Kommt auf die Einkaufsliste, wenn weniger als 4 da sind."),
  ).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/min-quantity.png` });

  const eaten = page.getByRole("button", { name: "Gegessen" });
  await eaten.click();
  await expect(page.getByText("Sahne zur Einkaufsliste hinzugefügt")).toBeVisible();
  await expect(page.getByText("3 im Haus")).toBeVisible();
  const status = page.getByRole("status").filter({ hasText: "Sahne zur Einkaufsliste" });
  const stop = status.getByRole("button", { name: "Nicht nachkaufen" });
  await stop.focus();
  await page.waitForTimeout(5100);
  await stop.click();
  await expect(page.getByText("Automatisches Nachkaufen für Sahne deaktiviert")).toBeVisible();
  await expect(keep.getByText("0", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(keep.getByText("4", { exact: true })).toBeVisible();
  await expect(page.getByText("3 im Haus")).toBeVisible();
  await eaten.click();
  await expect(page.getByText("Sahne gegessen", { exact: true })).toBeVisible();
  await expect(page.getByText("2 im Haus")).toBeVisible();

  await page.goto(`/h/${householdId}/shopping`);
  await expect(
    page.getByRole("checkbox", { name: "Sahne×2 von selbst hinzugefügt", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("group", { name: "Wie viele Sahne" }).getByRole("status")).toHaveText(
    "2",
  );
  await expect
    .poll(async () => (await page.request.get(`/api/households/${householdId}/stock`)).json())
    .toMatchObject({
      shopping: [{ food_id: cream, quantity: 2, auto: true }],
    });
  await page.getByRole("button", { name: "Nicht nachkaufen" }).click();
  await expect(page.getByRole("checkbox", { name: /Sahne/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(page.getByRole("checkbox", { name: /Sahne×2/ })).toBeVisible();
});
