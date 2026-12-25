import { expect, type Locator, type Page, test } from "@playwright/test";
import { day, foodId, fridge, sendCommands, signIn } from "./support";

async function expectSearchField(page: Page, input: Locator, frame: Locator, dark: boolean) {
  await input.focus();
  await expect(input).toHaveCSS("font-size", "16px");
  await expect(frame).toHaveCSS("height", "50px");
  await expect(frame).toHaveCSS("border-radius", "16px");
  await expect(frame).toHaveCSS(
    "background-color",
    dark ? "rgb(33, 40, 35)" : "rgb(255, 255, 255)",
  );
  await expect(frame).toHaveCSS("border-color", dark ? "rgb(159, 211, 180)" : "rgb(38, 115, 77)");
  await expect(frame).not.toHaveCSS("box-shadow", "none");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
}

test("the inventory shows the default places and lets an empty search reach the full catalog", async ({
  page,
}) => {
  const id = await signIn(page);
  const location_id = await fridge(page, id);
  await sendCommands(page, id, [
    {
      type: "add",
      food_id: await foodId(page, id, "Milch"),
      location_id,
      expires_on: day(2),
      date_kind: "best_before",
    },
  ]);
  await page.goto(`/h/${id}/inventory`);
  const places = page.getByRole("group", { name: "Ort", exact: true });
  const buttons = places.getByRole("button");
  await expect(buttons).toHaveCount(4);
  await page.evaluate(() => document.fonts.ready);
  for (const width of [320, 390, 768, 1024, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await places.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    for (const button of await buttons.all()) {
      await expect(button).toBeInViewport({ ratio: 1 });
    }
  }
  await page.setViewportSize({ width: 320, height: 640 });
  const freezer = places.getByRole("button", { name: "Gefrierfach · 0" });
  await freezer.click();
  await expect(freezer).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("Hier ist nichts.")).toBeVisible();
  await page.getByRole("button", { name: "Filter zurücksetzen" }).click();
  const milk = page.getByRole("link", { name: /^Milch / });
  await expect(milk).toBeVisible();
  // The date moves under the name, which would otherwise break after every letter.
  const name = await milk.getByText("Milch", { exact: true }).boundingBox();
  expect(name?.height).toBeLessThan(30);
  if (process.env.E2E_SHOTS)
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/inventory-320.png` });
  await page.getByRole("searchbox").fill("Tomaten");
  await page.getByRole("link", { name: "Alle Lebensmittel durchsuchen" }).click();
  await expect(page).toHaveURL(`/h/${id}/inventory/have?q=Tomaten`);
  await expect(page.getByRole("searchbox")).toHaveValue("Tomaten");
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`inventory and recipe controls share the ${colorScheme} theme on a narrow phone`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.setViewportSize({ width: 320, height: 680 });
    const id = await signIn(page);
    const dark = colorScheme === "dark";
    await page.goto(`/h/${id}/inventory/have`);
    await expect(page.locator("html")).toHaveAttribute("data-app-theme", colorScheme);
    const search = page.getByRole("searchbox");
    await expectSearchField(page, search, page.locator("label").filter({ has: search }), dark);

    await page.goto(`/h/${id}/recipe/new`);
    const ingredient = page.getByRole("combobox", { name: "Neue Zutat" });
    await expectSearchField(
      page,
      ingredient,
      page.locator(".field-frame").filter({ has: ingredient }),
      dark,
    );
    const save = page.getByRole("button", { name: "Rezept speichern" });
    await expect(save).toBeDisabled();
    await expect(save).toHaveCSS("height", "56px");
    await expect(save).toHaveCSS("border-radius", "18px");
    await page.getByLabel("Rezeptname").fill("Kartoffelsuppe");
    await expect(save).toBeEnabled();
    await expect(save).toHaveCSS("background-color", "rgb(46, 106, 76)");
    await expect(save).toBeInViewport({ ratio: 1 });
  });
}
