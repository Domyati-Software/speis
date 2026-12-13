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
  await expect(page.getByRole("switch", { name: "Immer im Haus" })).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Füllstand" })).toBeVisible();
  const keep = page.getByRole("group", { name: "Immer mindestens" });
  await expect(keep.getByRole("status")).toHaveText("1");
  await keep.getByRole("button", { name: "Eins weniger im Haus" }).click();
  await expect(keep.getByRole("status")).toHaveText("Aus");
  for (const next of ["1", "2", "3", "4"]) {
    await keep.getByRole("button", { name: "Eins mehr im Haus" }).click();
    await expect(keep.getByRole("status")).toHaveText(next);
  }
  await expect(
    keep.getByText("Kommt automatisch auf die Einkaufsliste, wenn weniger da ist."),
  ).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/min-quantity.png` });

  const eatOne = async () => {
    await page.getByRole("button", { name: "Gegessen" }).click();
    await page
      .getByRole("dialog", { name: "Was ist passiert?" })
      .getByRole("button", { name: "Speichern" })
      .click();
  };
  await eatOne();
  await expect(page.getByText("Sahne gegessen, steht jetzt auf der Einkaufsliste")).toBeVisible();
  await expect(page.getByText("3 im Haus")).toBeVisible();
  await eatOne();
  await expect(page.getByText("Sahne gegessen", { exact: true })).toBeVisible();
  await expect(page.getByText("2 im Haus")).toBeVisible();

  await page.goto(`/h/${householdId}/shopping`);
  await expect(page.getByRole("checkbox", { name: "Sahne" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Wie viele Sahne" }).getByRole("status")).toHaveText(
    "2",
  );
  const stock = await page.request.get(`/api/households/${householdId}/stock`);
  expect(await stock.json()).toMatchObject({
    shopping: [{ food_id: cream, quantity: 2, auto: true }],
  });
});

test("dropping to one offers to skip just the new automatic order, with undo for both steps", async ({
  page,
}) => {
  const id = await signIn(page);
  const oat = await foodId(page, id, "Haferdrink");
  await sendCommands(page, id, [
    {
      type: "add",
      food_id: oat,
      location_id: await fridge(page, id),
      expires_on: day(5),
      date_kind: "best_before",
      units: 2,
    },
    { type: "set_min_quantity", food_id: oat, min_quantity: 2 },
  ]);
  await page.goto(`/h/${id}/food/${oat}`);
  await page.getByRole("button", { name: "Gegessen" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Speichern" }).click();
  const last = page.getByRole("dialog", { name: "Ist Haferdrink jetzt alle?" });
  await last.getByRole("button", { name: "Doch nicht, 1 reicht" }).click();
  await last.getByRole("button", { name: "Auswahl speichern" }).click();
  const stock = async () => (await page.request.get(`/api/households/${id}/stock`)).json();
  await expect.poll(stock).toMatchObject({ lots: [{ units: 1 }], shopping: [] });
  const undo = page.getByRole("button", { name: "Rückgängig" });
  await undo.click();
  await expect
    .poll(stock)
    .toMatchObject({ lots: [{ units: 1 }], shopping: [{ food_id: oat, quantity: 1, auto: true }] });
  await undo.click();
  await expect.poll(stock).toMatchObject({ lots: [{ units: 2 }], shopping: [] });
});

test("dropping to one leaves an existing shopping request alone", async ({ page }) => {
  const id = await signIn(page);
  const oat = await foodId(page, id, "Haferdrink");
  await sendCommands(page, id, [
    {
      type: "add",
      food_id: oat,
      location_id: await fridge(page, id),
      expires_on: day(5),
      date_kind: "best_before",
      units: 2,
    },
    { type: "set_min_quantity", food_id: oat, min_quantity: 2 },
    { type: "shopping_add", food_id: oat, quantity: 3 },
  ]);
  await page.goto(`/h/${id}/food/${oat}`);
  await page.getByRole("button", { name: "Gegessen" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByText("1 im Haus")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const stock = async () => (await page.request.get(`/api/households/${id}/stock`)).json();
  await expect.poll(stock).toMatchObject({
    lots: [{ units: 1 }],
    shopping: [{ food_id: oat, quantity: 3, auto: false }],
  });
});
