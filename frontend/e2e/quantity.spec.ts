import { expect, test } from "@playwright/test";
import { day, foodId, fridge, sendCommands, signIn } from "./support";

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
  const adjust = red.getByRole("group", { name: /Menge von/ });
  await expect(adjust.getByRole("status")).toHaveText("2");
  await expect(red.getByRole("group", { name: "Füllstand" })).toHaveCount(0);
  await expect(red.getByRole("button", { name: "Geöffnet" })).toBeEnabled();
  await expect(red.getByRole("button", { name: /Echtes Datum/ })).toHaveCount(0);
  await expect(red.getByRole("button", { name: /Datum ändern/ })).toBeVisible();
  if (process.env.E2E_SHOTS) {
    await adjust.scrollIntoViewIfNeeded();
    await red.screenshot({
      animations: "disabled",
      path: `${process.env.E2E_SHOTS}/onion-batch.png`,
    });
  }

  for (const next of ["3", "4", "5"]) {
    await adjust.getByRole("button", { name: "Eins mehr" }).click();
    await expect(adjust.getByRole("status")).toHaveText(next);
  }
  await expect(page.getByText("6 im Haus")).toBeVisible();
  const stock = async () => (await page.request.get(`/api/households/${id}/stock`)).json();
  await expect.poll(stock).toMatchObject({
    lots: expect.arrayContaining([
      expect.objectContaining({ ...lot, variant: "rot", units: 5 }),
      expect.objectContaining({ ...lot, variant: "weiß", units: 1 }),
    ]),
  });
  for (const next of ["4", "3", "2"]) {
    await page.getByRole("button", { name: "Rückgängig" }).click();
    await expect(adjust.getByRole("status")).toHaveText(next);
  }
  await expect(page.getByText("3 im Haus")).toBeVisible();
  await expect.poll(stock).toMatchObject({
    lots: expect.arrayContaining([
      expect.objectContaining({ ...lot, variant: "rot", units: 2 }),
      expect.objectContaining({ ...lot, variant: "weiß", units: 1 }),
    ]),
  });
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
  ]);
  await page.goto(`/h/${id}/food/${food_id}`);
  const adjust = page.getByRole("group", { name: /Menge von/ });
  await adjust.getByRole("button", { name: "Eins mehr" }).click();
  await adjust.getByRole("button", { name: "Eins mehr" }).click();
  await expect(page.getByRole("article").getByText("8 Stück")).toBeVisible();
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
    const adjust = page.getByRole("group", { name: /Menge von/ });
    const decrease = adjust.getByRole("button", { name: "Eins weniger" });
    const dialog = page.getByRole("dialog", { name: "Was ist passiert?" });
    const minus = dialog.getByRole("button", { name: "Eins weniger" });
    const save = dialog.getByRole("button", { name: "Speichern" });
    await decrease.click();
    await expect(save).toBeDisabled();
    await dialog.getByRole("button", { name: reason }).click();
    await expect(save).toBeEnabled();
    await dialog.getByRole("button", { name: "Abbrechen" }).click();
    await expect(adjust.getByRole("status")).toHaveText(String(initial));
    await decrease.click();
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
    await save.click();
    const response = await saved;
    expect(response.request().postDataJSON()).toMatchObject([{ type, units: 2, lot }]);
    await expect(dialog).toBeHidden();
    const stock = await page.request.get(`/api/households/${id}/stock`);
    expect(await stock.json()).toMatchObject({
      lots: initial === 2 ? [] : [{ ...lot, units: initial - 2 }],
    });
    await page.getByRole("button", { name: "Rückgängig" }).click();
    await expect(adjust.getByRole("status")).toHaveText(String(initial));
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
  const adjust = page.getByRole("group", { name: /Menge von/ });
  await page.getByRole("button", { name: /Weg.*geworfen/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveAccessibleName("Was ist passiert?");
  await expect(dialog.getByRole("button", { name: /Weg.*geworfen/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const minus = dialog.getByRole("button", { name: "Eins weniger" });
  const split = dialog.getByRole("button", { name: "Aufteilen" });
  await expect(split).toBeDisabled();
  await minus.click();
  await split.click();
  await expect(dialog).toHaveAccessibleName("Wie viele jeweils?");
  await dialog.getByRole("button", { name: "Zurück" }).click();
  await expect(dialog.getByText("3 → 1")).toBeVisible();
  await minus.click();
  await split.click();
  await expect(dialog.getByText("3 → 0")).toBeVisible();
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
    { type: "use_up", units: 2, lot },
    { type: "discard", units: 1, lot },
  ]);
  const stock = async () => (await page.request.get(`/api/households/${id}/stock`)).json();
  await expect
    .poll(stock)
    .toMatchObject({ lots: [], shopping: [{ food_id, auto: true, quantity: 3 }] });
  await expect(page.getByText("2 gegessen, 1 weggeworfen")).toBeVisible();
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(adjust.getByRole("status")).toHaveText("3");
  await expect.poll(stock).toMatchObject({ lots: [{ ...lot, units: 3 }], shopping: [] });
});

test("adding from food detail reviews all batches before changing the list", async ({ page }) => {
  const id = await signIn(page);
  const food_id = await foodId(page, id, "Joghurt");
  const location_id = await fridge(page, id);
  await sendCommands(
    page,
    id,
    ["Erdbeere", "Natur"].map((variant, i) => ({
      type: "add",
      food_id,
      location_id,
      date_kind: "best_before",
      expires_on: day(i + 1),
      variant,
      units: i + 1,
    })),
  );
  await page.goto(`/h/${id}/food/${food_id}`);
  await page.getByRole("button", { name: "Auf die Einkaufsliste" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveAccessibleName("Du hast noch 3 Joghurt zu Hause");
  await dialog.getByRole("button", { name: "Leer", exact: true }).click();
  await expect(dialog).toHaveAccessibleName("Du hast noch 2 Joghurt zu Hause");
  await dialog.getByRole("button", { name: "Aktualisieren & auf die Liste" }).click();
  const stock = async () => (await page.request.get(`/api/households/${id}/stock`)).json();
  await expect.poll(stock).toMatchObject({
    lots: [{ variant: "Natur", units: 2 }],
    shopping: [{ food_id, quantity: 1 }],
  });
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect.poll(stock).toMatchObject({
    lots: [
      { variant: "Erdbeere", units: 1 },
      { variant: "Natur", units: 2 },
    ],
    shopping: [],
  });
});
