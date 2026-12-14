import { expect, type Page, test } from "@playwright/test";
import { day, foodId, fridge, sendCommands, signIn } from "./support";

async function setup(page: Page, counts: number[], offset = 10) {
  const id = await signIn(page);
  const food_id = await foodId(page, id, "Sahne");
  const location_id = await fridge(page, id);
  const path = `/api/households/${id}`;
  const read = async (endpoint: string) => (await page.request.get(`${path}/${endpoint}`)).json();
  await sendCommands(
    page,
    id,
    counts.map((units, index) => ({
      type: "add",
      food_id,
      location_id,
      units,
      date_kind: "best_before",
      expires_on: day(offset + Math.floor(index / 2)),
      unit_price_cents: 159,
    })),
  );
  await page.goto(`/h/${id}/shopping`);
  const field = page.getByRole("combobox", { name: "Etwas hinzufügen" });
  await field.fill("Sahne");
  await page.getByRole("option", { name: /Sahne .*zu Hause/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const submit = async (name: RegExp) => {
    const saved = page.waitForResponse((r) => r.url().endsWith("/commands"));
    await dialog.getByRole("button", { name }).click();
    const response = await saved;
    expect(await response.json()).toMatchObject([{ status: "applied" }]);
    return response;
  };
  return { id, food_id, read, dialog, submit };
}

test("skipping a purchase preserves a manual request made while the sheet was open", async ({
  page,
}) => {
  const { id, food_id, read, dialog, submit } = await setup(page, [1]);
  await dialog.getByRole("button", { name: "Eins mehr im Haus" }).click();
  await sendCommands(page, id, [{ type: "shopping_add", food_id, quantity: 5 }]);
  await submit(/Doch nicht/);
  expect((await read("stock")).shopping).toMatchObject([{ quantity: 5, auto: false }]);
});

test("an intervening addition leaves the requested replacement on the list", async ({ page }) => {
  const { id, food_id, read, submit } = await setup(page, [1]);
  await sendCommands(page, id, [
    {
      type: "add",
      food_id,
      location_id: await fridge(page, id),
      expires_on: day(10),
      date_kind: "best_before",
      units: 1,
    },
  ]);
  await submit(/Ja, ist alle/);
  expect(await read("stock")).toMatchObject({ lots: [{ units: 1 }], shopping: [{ quantity: 1 }] });
});

test("clearing all lots without buying records no saving", async ({ page }) => {
  const { read, dialog, submit } = await setup(page, [1, 1, 1]);
  await dialog.getByRole("button", { name: "Alle leer" }).click();
  await submit(/nicht kaufen/);
  expect((await read("stock")).lots).toEqual([]);
  expect(await read("impact")).toMatchObject({ rescued_cents: 0, rescued_items: 0 });
});

test("one undo preserves the newer minimum and list and reports a conflict", async ({ page }) => {
  const { id, food_id, read, dialog, submit } = await setup(page, [1]);
  const min = async () =>
    (await read("foods")).foods.find((f: { id: string }) => f.id === food_id).min_quantity;
  await dialog.getByRole("button", { name: "Eins mehr im Haus" }).click();
  await submit(/mehr kaufen/);
  expect(await min()).toEqual(2);
  await sendCommands(page, id, [{ type: "set_min_quantity", food_id, min_quantity: 5 }]);
  expect(await min()).toEqual(5);
  expect((await read("stock")).shopping).toMatchObject([{ quantity: 4 }]);
  const undo = page.waitForResponse((response) => response.url().endsWith("/commands"));
  await page.getByRole("button", { name: "Rückgängig" }).click();
  const response = await undo;
  expect(response.request().postDataJSON()).toMatchObject([{ type: "undo" }]);
  expect(await response.json()).toMatchObject([{ status: "rejected", reason: "stock_changed" }]);
  await expect(page.getByText(/Liste hat sich geändert/)).toBeVisible();
  expect(await min()).toEqual(5);
  expect((await read("stock")).shopping).toMatchObject([{ quantity: 4 }]);
});

test("clearing a merged lot above 999 units and a smaller lot is all or nothing", async ({
  page,
}) => {
  const { read, dialog, submit } = await setup(page, [999, 1, 1]);
  await dialog.getByRole("button", { name: "Alle leer" }).click();
  const response = await submit(/auf die Liste/);
  expect(response.request().postDataJSON()).toMatchObject([
    { type: "check_stock", edits: [{ gone: 1000 }, { gone: 1 }] },
  ]);
  expect(await read("stock")).toMatchObject({ lots: [], shopping: [{ quantity: 1 }] });
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect
    .poll(() => read("stock"))
    .toMatchObject({
      lots: expect.arrayContaining([
        expect.objectContaining({ units: 1000 }),
        expect.objectContaining({ units: 1 }),
      ]),
      shopping: [],
    });
});

test("food and note survive navigation while stock loads", async ({ page }) => {
  const id = await signIn(page);
  const food_id = await foodId(page, id, "Sahne");
  let unblock!: () => void;
  const hold = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  await page.route("**/stock", async (route) => {
    await hold;
    await route.continue();
  });
  await page.goto(`/h/${id}/shopping`);
  const field = page.getByRole("combobox", { name: "Etwas hinzufügen" });
  await field.fill("Sahne");
  await page
    .getByRole("option", { name: /^Sahne/ })
    .first()
    .click();
  await field.fill("Zahnpasta und Seife");
  await field.press("Enter");
  await expect(field).toHaveValue("");
  await page.getByRole("link", { name: "Rezepte" }).click();
  await expect(field).toHaveCount(0);
  unblock();
  const shopping = async () =>
    (await (await page.request.get(`/api/households/${id}/stock`)).json()).shopping;
  await expect
    .poll(shopping)
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({ food_id, quantity: 1 }),
        expect.objectContaining({ text: "Zahnpasta und Seife", quantity: 1 }),
      ]),
    );
});

test("the toast shows credit even outside the five biggest savings", async ({ page }) => {
  const { id, food_id, read, submit } = await setup(page, [1]);
  const location_id = await fridge(page, id);
  const variants = Array.from({ length: 5 }, (_, i) => `other${i}`);
  await sendCommands(
    page,
    id,
    variants.flatMap((variant) => [
      {
        type: "add",
        food_id,
        location_id,
        variant,
        date_kind: "best_before",
        expires_on: day(10),
        unit_price_cents: 159,
        units: 2,
      },
      { type: "avoid_duplicate", food_id, variant, units: 2 },
    ]),
  );
  const result = await submit(/Doch nicht/);
  expect(await result.json()).toMatchObject([{ saving: { value_cents: 159 } }]);
  await expect(page.getByText(/Geld gespart! Sahne übersprungen · .*1,59/)).toBeVisible();
  const report = await read("impact");
  expect(report.rescued_cents).toEqual(11 * 159);
  expect(report.biggest_saves).toHaveLength(5);
  expect(report.biggest_saves.map((s: { value_cents: number }) => s.value_cents)).toEqual(
    Array(5).fill(318),
  );
});

test("a repeat skip acknowledges the action without claiming a second saving", async ({ page }) => {
  const { id, food_id, submit, read } = await setup(page, [1]);
  await sendCommands(page, id, [{ type: "avoid_duplicate", food_id }]);
  const result = await submit(/Doch nicht/);
  expect((await result.json())[0]).not.toHaveProperty("saving");
  await expect(page.getByText("Sahne übersprungen", { exact: true })).toBeVisible();
  expect(await read("impact")).toMatchObject({ rescued_cents: 159, rescued_items: 1 });
});

test("running out without a reason records neither eating nor a saving", async ({ page }) => {
  const { read, submit } = await setup(page, [1], 1);
  await submit(/Ja, ist alle/);
  expect(await read("impact")).toMatchObject({ rescued_cents: 0, tally: { eaten: 0 } });
  expect(await read("stock")).toMatchObject({ lots: [], shopping: [{ quantity: 1 }] });
});
