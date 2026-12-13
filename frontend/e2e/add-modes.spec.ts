import { expect, test } from "@playwright/test";
import { day, foodId, sendCommands, signIn } from "./support";

test("basket dates and removals stay local until the shopper adds the basket", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 812 });
  const id = await signIn(page);
  const items = ["Brot", "Zitronen", "Tomaten", "Kaffee", "Butter"];
  const foods = await Promise.all(items.map((name) => foodId(page, id, name)));
  await sendCommands(
    page,
    id,
    foods.flatMap((food_id) => [
      { type: "shopping_add", food_id },
      { type: "shopping_check", food_id, checked: true },
    ]),
  );

  await page.getByRole("link", { name: "Einkaufen" }).click();
  await page.getByRole("link", { name: "Jetzt auspacken" }).click();
  const add = page.getByRole("button", { name: "5 Teile in den Vorrat" });
  await expect(page.getByRole("heading", { name: "5 von 5 aus deiner Liste" })).toBeVisible();
  await expect(page.getByRole("heading", { name: /Aus deinem Korb \(5\)/i })).toBeVisible();
  await expect(page.getByRole("button", { name: "Datum eintragen" })).toHaveCount(5);
  await expect(add).toBeInViewport();
  await expect(page.getByRole("button", { name: "Bon-Foto" })).toBeInViewport();

  const bread = page.getByRole("listitem").filter({ hasText: "Brot" });
  await bread.getByRole("button", { name: "Datum eintragen" }).click();
  const date = page.getByRole("dialog", { name: "Was steht auf der Packung?" });
  await date.getByRole("button", { name: "+2 Tage" }).click();
  await date.getByRole("button", { name: /^Speichern/ }).click();
  await expect(bread).not.toContainText("~");

  await page.getByRole("button", { name: "Butter entfernen" }).click();
  await expect(page.getByRole("heading", { name: "4 von 5 aus deiner Liste" })).toBeVisible();
  await expect(page.getByRole("button", { name: "4 Teile in den Vorrat" })).toBeInViewport();
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(add).toBeInViewport();

  const stock = async () => (await page.request.get(`/api/households/${id}/stock`)).json();
  expect(await stock()).toMatchObject({ lots: [] });
  await add.click();
  await expect.poll(stock).toMatchObject({
    shopping: [],
    lots: expect.arrayContaining([
      expect.objectContaining({ food_id: foods[0], expires_on: day(2), estimated: false }),
    ]),
  });
  expect((await stock()).lots).toHaveLength(5);
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect.poll(stock).toMatchObject({ lots: [] });
  expect((await stock()).shopping).toHaveLength(5);
  await expect(page.getByRole("checkbox", { checked: true })).toHaveCount(5);
});

test("after the first item, quick add takes loose items in one go, with estimated dates", async ({
  page,
}) => {
  await signIn(page);
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await page.getByRole("group", { name: "Häufig" }).getByRole("button", { name: "Milch" }).click();
  await page.getByRole("button", { name: "Hinzufügen & weiter" }).click();
  await page.getByRole("button", { name: "Schnell hinzufügen" }).click();

  const quick = page.getByRole("region", { name: "Schnell hinzufügen" });
  await quick.getByRole("button", { name: /^Tomaten/ }).click();
  await quick.getByRole("button", { name: /^Tomaten/ }).click();
  await quick.getByRole("button", { name: /^Gurke/ }).click();
  await expect(quick.getByText("3 Teile gewählt")).toBeVisible();
  await quick.getByRole("button", { name: "Ein Tomaten weniger" }).click();
  await quick.getByRole("button", { name: /^Tomaten/ }).click();
  await quick.getByRole("button", { name: "In den Vorrat" }).click();

  await expect(page.getByText("3 Teile dazu")).toBeVisible();
  const list = page.getByRole("region", { name: "In diesem Einkauf gescannt" });
  await expect(list.getByRole("button", { name: /^Tomaten ×2 ~/ })).toBeVisible();
  await expect(list.getByRole("button", { name: /^Gurke ~/ })).toBeVisible();
});

test("the wrong suggestion can become a new food of its own", async ({ page }) => {
  await signIn(page);
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await page.getByRole("group", { name: "Häufig" }).getByRole("button", { name: "Brot" }).click();
  await page.getByRole("button", { name: "Nicht das?" }).click();

  const other = page.getByRole("region", { name: "Anderes Lebensmittel wählen" });
  await expect(other.getByRole("button", { name: /als neues Lebensmittel/ })).toHaveCount(0);
  await other.getByRole("searchbox").fill("Semmelknödel");
  await other.getByRole("button", { name: "„Semmelknödel“ als neues Lebensmittel" }).click();
  const product = page.getByRole("region", { name: "Neues Produkt" });
  await product.getByLabel("Name").fill("Semmelknödel");
  await product.getByLabel("Kategorie", { exact: true }).selectOption("pantry");
  await product.getByRole("button", { name: "Hinzufügen & weiter" }).click();

  const list = page.getByRole("region", { name: "In diesem Einkauf gescannt" });
  await expect(list.getByRole("button", { name: /^Semmelknödel .*gerade eben/ })).toBeVisible();
  await expect(list.getByRole("button", { name: /^Brot / })).toBeHidden();
});

test("the add screen opens without the camera, and dragging the grab bar down shows it", async ({
  page,
}) => {
  await signIn(page);
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  const video = page.locator("video");
  const scan = page.getByRole("button", { name: "Barcode", exact: true });
  await expect(page.getByRole("group", { name: "Häufig" })).toBeVisible();
  await expect(video).toHaveCount(0);
  await expect(scan).toHaveAttribute("aria-pressed", "false");

  const grabBar = page.getByRole("button", { name: "Kamera zeigen" });
  await grabBar.scrollIntoViewIfNeeded();
  const handle = await grabBar.boundingBox();
  if (!handle) throw new Error("no grab bar");
  const x = handle.x + handle.width / 2;
  const y = handle.y + handle.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 80, { steps: 5 });
  await page.mouse.up();
  await expect(video).toHaveCount(1);
  await expect(scan).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("button", { name: "Kamera ausblenden" }).click();
  await expect(video).toHaveCount(0);
  await expect(scan).toHaveAttribute("aria-pressed", "false");
});

test("searching puts the camera away and slides the dock down", async ({ page }) => {
  await signIn(page);
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  const video = page.locator("video");
  const scan = page.getByRole("button", { name: "Barcode", exact: true });
  const dock = page.getByRole("button", { name: "Bon-Foto" });
  await scan.click();
  await expect(video).toHaveCount(1);

  const search = page.getByRole("searchbox", { name: "Lebensmittel suchen" });
  await search.click();
  await expect(video).toHaveCount(0);
  await expect(dock).not.toBeInViewport();
  await expect(page.getByRole("group", { name: "Häufig" })).toBeVisible();
  await expect(page.getByRole("button", { name: /als neues Lebensmittel/ })).toHaveCount(0);

  await search.fill("Milc");
  await expect(page.getByRole("group", { name: "Häufig" })).toBeHidden();
  await expect(page.getByRole("button", { name: /^Milch/ }).first()).toBeVisible();

  await search.press("Escape");
  await expect(search).toHaveValue("");
  await expect(page.getByRole("group", { name: "Häufig" })).toBeVisible();
  await expect(scan).toHaveAttribute("aria-pressed", "false");
  await expect(dock).toBeInViewport();
});

test("Cancel leaves the search and brings back the page", async ({ page }) => {
  await signIn(page);
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  const search = page.getByRole("searchbox", { name: "Lebensmittel suchen" });
  const cancel = page.getByRole("button", { name: "Abbrechen" });
  await expect(cancel).toHaveCount(0);

  await search.fill("Milc");
  await cancel.click();

  await expect(search).toHaveValue("");
  await expect(cancel).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Häufig" })).toBeVisible();
});

test("a household category can be created, reused, and browsed in the inventory", async ({
  page,
}) => {
  const householdId = await signIn(page);
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await page.getByRole("group", { name: "Häufig" }).getByRole("button", { name: "Brot" }).click();
  await page.getByRole("button", { name: "Nicht das?" }).click();

  const other = page.getByRole("region", { name: "Anderes Lebensmittel wählen" });
  await other.getByRole("searchbox").fill("Reiseproviantmix");
  await other.getByRole("button", { name: "„Reiseproviantmix“ als neues Lebensmittel" }).click();

  const product = page.getByRole("region", { name: "Neues Produkt" });
  const categories = product.getByLabel("Kategorie", { exact: true });
  await expect(categories.getByRole("option", { name: "Kuchen & süßes Gebäck" })).toHaveCount(1);
  await categories.selectOption("meat");
  const add = product.getByRole("button", { name: "Hinzufügen & weiter" });
  const productName = product.getByLabel("Name", { exact: true });
  await productName.fill("a".repeat(61));
  await expect(product.getByRole("alert")).toContainText("60");
  await expect(add).toBeDisabled();
  await productName.fill("Reiseproviantmix");
  await expect(add).toBeEnabled();
  await product.getByRole("button", { name: "Kategorie hinzufügen" }).click();
  await expect(add).toBeDisabled();
  await product.getByLabel("Name der Kategorie").fill("Reste");
  await expect(product.getByRole("button", { name: "Speichern" })).toBeDisabled();
  await expect(product.getByRole("alert")).toContainText("reserviert");
  await expect(add).toBeDisabled();
  await product.getByLabel("Name der Kategorie").fill("Reiseproviant");
  await product.getByRole("button", { name: "Speichern" }).click();
  const customOption = categories.getByRole("option", { name: "Reiseproviant" });
  const key = await customOption.getAttribute("value");
  expect(key).toBeTruthy();
  await expect(categories).toHaveValue(key ?? "");
  await expect(product.getByText("Keine Schätzung")).toBeVisible();

  await categories.selectOption("cake");
  await categories.selectOption({ label: "Reiseproviant" });
  await product.getByRole("button", { name: "Hinzufügen & weiter" }).click();
  await page.getByRole("button", { name: "Fertig ausgepackt" }).click();

  await expect
    .poll(async () => {
      const result = await page.request.get(`/api/households/${householdId}/foods`);
      const body = await result.json();
      return body.foods.find(
        (food: { name: { de: string } }) => food.name.de === "Reiseproviantmix",
      )?.category;
    })
    .toBe(key);
  await page.reload();
  await page.getByRole("link", { name: "Vorrat" }).click();
  await page.getByRole("link", { name: "Hab ich noch …?" }).click();
  await page.getByRole("link", { name: /^Reiseproviant/ }).click();
  await expect(page.getByRole("heading", { name: "Reiseproviant" })).toBeVisible();
  await expect(page.getByText("Reiseproviantmix", { exact: true })).toBeVisible();
});
