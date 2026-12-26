import { expect, test } from "@playwright/test";
import { day, foodId, fridge, press, sendCommands, setTextSize, signIn } from "./support";

test("food detail shows a shopping quantity only for one unchecked variant", async ({ page }) => {
  const id = await signIn(page);
  const food_id = await foodId(page, id, "Joghurt");
  const item = { type: "shopping_add", food_id, occurred_at: new Date().toISOString() };
  await sendCommands(page, id, [
    { ...item, variant: "Mango", quantity: 2 },
    { ...item, variant: "Natur", quantity: 5 },
  ]);
  await page.goto(`/h/${id}/food/${food_id}`);
  const label = "Steht auf der Einkaufsliste";
  const link = page.getByRole("link", { name: label });
  await expect.soft(link).toHaveText(label);

  await link.click();
  await page.getByText("Joghurt · Mango", { exact: true }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Sorte", { exact: true }).fill("Vanille");
  await sheet.getByRole("button", { name: "Sorte speichern" }).click();
  const vanilla = page.getByRole("checkbox", { name: /Joghurt · Vanille/ });
  await expect(vanilla).toBeVisible();
  await page.goBack();
  await expect.soft(link).toHaveText(label);

  await link.click();
  await vanilla.click();
  await expect(vanilla).toBeChecked();
  await page.goBack();
  await expect(link).toHaveText(`${label} ×5`);
});

test("adding several onions increases only the selected batch and can be undone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 338, height: 648 });
  const id = await signIn(page);
  const food_id = await foodId(page, id, "Zwiebeln");
  const lot = {
    food_id,
    location_id: await fridge(page, id),
    expires_on: day(25),
    date_kind: "best_before",
    estimated: true,
  };
  await sendCommands(page, id, [
    { type: "add", ...lot, variant: "rot", units: 2 },
    { type: "add", ...lot, variant: "weiß", units: 1 },
  ]);
  await page.goto(`/h/${id}/food/${food_id}`);
  const red = page.getByRole("article").filter({ hasText: "rot" });
  const adjust = red.getByRole("button", { name: /Menge von/ });
  const dialog = page.getByRole("dialog", { name: "Menge ändern" });
  if (process.env.E2E_SHOTS) {
    await adjust.scrollIntoViewIfNeeded();
    await red.screenshot({
      animations: "disabled",
      path: `${process.env.E2E_SHOTS}/onion-batch.png`,
    });
  }
  await adjust.click();
  await dialog.getByRole("button", { name: "Eins mehr", exact: true }).click();
  await dialog.getByRole("button", { name: "Schließen" }).click();
  await expect(red.getByText("×2")).toBeVisible();

  await adjust.click();
  await dialog.getByRole("button", { name: "Eins mehr", exact: true }).click();
  await dialog.getByRole("button", { name: "Eins mehr", exact: true }).click();
  await dialog.getByRole("button", { name: "Eins mehr", exact: true }).click();
  await expect(dialog.getByText("2 → 5")).toBeVisible();
  if (process.env.E2E_SHOTS)
    await page.screenshot({ animations: "disabled", path: `${process.env.E2E_SHOTS}/onions.png` });

  const saved = page.waitForResponse((response) => response.url().endsWith("/commands"));
  await dialog.getByRole("button", { name: "3 hinzufügen" }).click();
  await expect(red.getByText("×5")).toBeVisible();
  await expect(page.getByText("6 im Haus")).toBeVisible();
  await saved;
  const stock = await page.request.get(`/api/households/${id}/stock`);
  const { lots } = await stock.json();
  expect(lots).toHaveLength(2);
  expect(lots).toContainEqual(expect.objectContaining({ ...lot, variant: "rot", units: 5 }));
  expect(lots).toContainEqual(expect.objectContaining({ ...lot, variant: "weiß", units: 1 }));

  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(red.getByText("×2")).toBeVisible();
  await expect(page.getByText("3 im Haus")).toBeVisible();
});

test("adding two eggs increases the count by pieces", async ({ page }) => {
  const id = await signIn(page);
  const food_id = await foodId(page, id, "Eier");
  await sendCommands(page, id, [
    {
      type: "add",
      food_id,
      location_id: await fridge(page, id),
      expires_on: day(7),
      date_kind: "best_before",
      units: 6,
      pack_size: 6,
    },
    { type: "shopping_add", food_id, quantity: 1 },
  ]);
  await page.goto(`/h/${id}/food/${food_id}`);
  await page.getByRole("button", { name: /Menge von/ }).click();
  const dialog = page.getByRole("dialog", { name: "Menge ändern" });
  await dialog.getByRole("button", { name: "Eins mehr", exact: true }).click();
  await dialog.getByRole("button", { name: "Eins mehr", exact: true }).click();
  const saved = page.waitForResponse((r) => r.url().endsWith("/commands"));
  await dialog.getByRole("button", { name: "2 Stück hinzufügen" }).click();
  await saved;
  const stock = await page.request.get(`/api/households/${id}/stock`);
  expect(await stock.json()).toMatchObject({ lots: [{ units: 8 }], shopping: [{ quantity: 1 }] });
  await expect(page.getByRole("button", { name: /Menge von/ })).toHaveText("8 / 6 Stück");
  const undo = page.waitForResponse((r) => r.url().endsWith("/commands"));
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await undo;
  const catalog = await (await page.request.get(`/api/households/${id}/foods`)).json();
  expect(catalog.foods.find((food: { id: string }) => food.id === food_id).add_count).toBe(1);
  const restored = await page.request.get(`/api/households/${id}/stock`);
  expect(await restored.json()).toMatchObject({
    lots: [{ units: 6 }],
    shopping: [{ quantity: 1 }],
  });
});

for (const [type, reason, initial] of [
  ["use_up", "Gegessen", 6],
  ["discard", /Weg.*geworfen/, 2],
  ["gone", "Weiß nicht", 3],
] as const) {
  test(`decreasing stock asks before recording two units as ${type}`, async ({ page }) => {
    await page.setViewportSize({ width: 338, height: 648 });
    const id = await signIn(page);
    const food_id = await foodId(page, id, type === "use_up" ? "Eier" : "Zwiebeln");
    const lot = {
      food_id,
      location_id: await fridge(page, id),
      expires_on: day(7),
      variant: "Bio",
    };
    await sendCommands(page, id, [
      { type: "add", ...lot, date_kind: "best_before", units: initial },
    ]);
    await page.goto(`/h/${id}/food/${food_id}`);
    const adjust = page.getByRole("button", { name: /Menge von/ });
    const dialog = page.getByRole("dialog", { name: "Menge ändern" });
    const minus = dialog.getByRole("button", { name: "Eins weniger", exact: true });
    await adjust.click();
    // Nothing changed yet, so the sheet offers only to close.
    await expect(dialog.getByRole("button", { name: "Schließen" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Speichern" })).toHaveCount(0);
    await minus.click();
    await expect(dialog.getByText("Was ist passiert?")).toBeVisible();
    await dialog.getByRole("button", { name: "Schließen" }).click();
    await adjust.click();
    await minus.click();
    await minus.click();
    await expect(dialog.getByText("2 weniger")).toBeVisible();
    if (initial === 2) await expect(minus).toBeDisabled();
    if (process.env.E2E_SHOTS)
      await page.screenshot({
        animations: "disabled",
        path: `${process.env.E2E_SHOTS}/${type}.png`,
      });
    const saved = page.waitForResponse((response) => response.url().endsWith("/commands"));
    await dialog.getByRole("button", { name: reason }).click();
    const response = await saved;
    expect(response.request().postDataJSON()).toMatchObject([
      {
        type: "check_stock",
        edits: [
          { lot, [type === "use_up" ? "eaten" : type === "discard" ? "discarded" : "gone"]: 2 },
        ],
      },
    ]);
    await expect(dialog).toBeHidden();
    const stock = await page.request.get(`/api/households/${id}/stock`);
    expect(await stock.json()).toMatchObject({
      lots: initial === 2 ? [] : [{ ...lot, units: initial - 2 }],
    });
    await page.getByRole("button", { name: "Rückgängig" }).click();
    await expect(adjust).toHaveText(type === "use_up" ? "6 / 10 Stück" : `×${initial}`);
  });
}

test("split three missing onions across eaten and discarded, then undo both", async ({ page }) => {
  await page.setViewportSize({ width: 338, height: 648 });
  const id = await signIn(page);
  const food_id = await foodId(page, id, "Zwiebeln");
  const lot = { food_id, location_id: await fridge(page, id), expires_on: day(18), variant: "rot" };
  await sendCommands(page, id, [
    { type: "add", ...lot, date_kind: "best_before", units: 3 },
    { type: "set_min_quantity", food_id, min_quantity: 3 },
  ]);
  await page.goto(`/h/${id}/food/${food_id}`);
  const adjust = page.getByRole("button", { name: /Menge von/ });
  await adjust.click();
  const dialog = page.getByRole("dialog", { name: "Menge ändern" });
  const minus = dialog.getByRole("button", { name: "Eins weniger", exact: true });
  const split = dialog.getByRole("button", { name: "Aufteilen" });
  await minus.click();
  await expect(split).toBeHidden();
  await minus.click();
  await split.click();
  await expect(dialog.getByText("2 aufteilen")).toBeVisible();
  await dialog.getByRole("button", { name: "Zurück" }).click();
  await minus.click();
  await split.click();
  const eaten = dialog.getByRole("group", { name: "Gegessen" });
  const discarded = dialog.getByRole("group", { name: /Weg.*geworfen/ });
  await discarded.getByRole("button", { name: "Eins mehr" }).click();
  await expect(eaten.getByText("1")).toBeVisible();
  await expect(discarded.getByText("2")).toBeVisible();
  await eaten.getByRole("button", { name: "Eins mehr" }).click();
  await expect(discarded.getByText("1")).toBeVisible();
  await expect(eaten.getByText("2")).toBeVisible();
  if (process.env.E2E_SHOTS)
    await page.screenshot({
      animations: "disabled",
      path: `${process.env.E2E_SHOTS}/split-stock.png`,
    });
  const saved = page.waitForResponse((r) => r.url().endsWith("/commands"));
  await dialog.getByRole("button", { name: "Speichern" }).click();
  expect((await saved).request().postDataJSON()).toMatchObject([
    { type: "check_stock", edits: [{ lot, eaten: 2, discarded: 1 }] },
  ]);
  const stock = async () => (await page.request.get(`/api/households/${id}/stock`)).json();
  await expect
    .poll(stock)
    .toMatchObject({ lots: [], shopping: [{ food_id, auto: true, quantity: 3 }] });
  await expect(page.getByText("Zwiebeln zur Einkaufsliste hinzugefügt")).toBeVisible();
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(adjust).toHaveText("×3");
  await expect.poll(stock).toMatchObject({ lots: [{ ...lot, units: 3 }], shopping: [] });
});

test("the size of a pack is saved as the field shows it", async ({ page }) => {
  const id = await signIn(page);
  const food_id = await foodId(page, id, "Eier");
  await sendCommands(page, id, [
    {
      type: "add",
      food_id,
      location_id: await fridge(page, id),
      expires_on: day(7),
      date_kind: "best_before",
      units: 13,
      pack_size: 6,
    },
  ]);
  await page.goto(`/h/${id}/food/${food_id}`);
  await page.getByRole("button", { name: /Menge von/ }).click();
  const dialog = page.getByRole("dialog", { name: "Menge ändern" });
  const save = dialog.getByRole("button", { name: "Speichern" });
  const field = dialog.getByRole("textbox");
  await dialog.getByRole("button", { name: "6", exact: true }).click();
  await field.selectText();
  // No pack holds nothing: the field shows the number that still counts.
  await page.keyboard.type("0");
  await expect(field).toHaveValue("");
  await expect(field).toHaveAttribute("placeholder", "6");
  await expect(save).toBeHidden();
  await page.keyboard.type("05");
  await expect(field).toHaveValue("5");
  await field.selectText();
  await page.keyboard.type("125");
  await expect(field).toHaveValue("99");
  const sent = page.waitForRequest(
    (request) => request.method() === "POST" && !!request.postData()?.includes("set_pack_size"),
  );
  await save.click();
  expect((await sent).postData()).toMatch(/"pack_size":\s*99\b/);
});

for (const text of [16, 32])
  for (const by of ["finger", "mouse"] as const) {
    test(`the first press of a ${by} after typing an amount counts, with ${text} px text`, async ({
      page,
    }) => {
      const id = await signIn(page);
      const food_id = await foodId(page, id, "Eier");
      await sendCommands(page, id, [
        {
          type: "add",
          food_id,
          location_id: await fridge(page, id),
          expires_on: day(7),
          date_kind: "best_before",
          units: 12,
          pack_size: 6,
        },
      ]);
      await page.goto(`/h/${id}/food/${food_id}`);
      await setTextSize(page, text);
      await page.getByRole("button", { name: /Menge von/ }).click();
      const dialog = page.getByRole("dialog", { name: "Menge ändern" });
      const named = (name: string) => dialog.getByRole("button", { name, exact: true });
      const [plus, minus] = [named("Eins mehr"), named("Eins weniger")];
      const field = dialog.getByRole("textbox");
      const type = async (from: number, digits: string) => {
        await named(String(from)).first().click();
        await field.selectText();
        if (digits) await page.keyboard.type(digits);
        else await page.keyboard.press("Delete");
      };
      const shows = (count: number) => expect(named(String(count)).first()).toBeVisible();

      await type(12, "15");
      await press(page, by, plus);
      await shows(16);
      await type(16, "15");
      await press(page, by, minus);
      await shows(14);
      // The edges too: nothing may move by even a few pixels.
      for (const part of [0.08, 0.92]) {
        await type(14, "125");
        await press(page, by, plus, part);
        await shows(126);
        await type(126, "15");
        await press(page, by, minus, part);
        await shows(14);
      }
      // More than the amount can be, and zeros in front.
      await type(14, "99999");
      await press(page, by, minus, 0.08);
      await shows(1010);
      await type(1010, "00015");
      await press(page, by, plus);
      await shows(16);
      await type(16, "15");
      await press(page, by, dialog.getByRole("button", { name: "Packung mit 6 entfernen" }));
      await shows(9);

      // An empty field and Escape leave the number that was there.
      await type(9, "");
      await press(page, by, plus);
      await shows(10);
      await type(10, "3");
      await page.keyboard.press("Escape");
      await shows(10);
      await type(10, "0");
      await page.keyboard.press("Enter");
      await shows(0);

      await type(0, "20");
      await press(page, by, dialog.getByRole("button", { name: /^Datum ändern/ }));
      const dates = page.getByRole("dialog", { name: "Was steht auf der Packung?" });
      await expect(dates).toBeVisible();
      await dates.getByRole("button", { name: "Schließen" }).click();
      await shows(20);
      // The size of a pack is typed the same way.
      await named("6").click();
      await field.selectText();
      await page.keyboard.type("10");
      await press(page, by, named("Eins mehr pro Packung"));
      await shows(11);
      await type(20, "17");
      await press(page, by, named("Schließen"));
      await expect(dialog).toBeHidden();
    });
  }
