import { expect, test } from "@playwright/test";
import { day, foodId, fridge, pickCategory, sendCommands, signIn } from "./support";

test("closing without a staged basket saves the open draft once", async ({ page }) => {
  const id = await signIn(page);
  const bread = await foodId(page, id, "Brot");
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await page.getByRole("group", { name: "Häufig" }).getByRole("button", { name: "Brot" }).click();
  await page.getByRole("button", { name: "Auspacken beenden" }).click();
  await expect(page.getByRole("link", { name: "Auspacken oder scannen" })).toBeVisible();
  const stock = async () => (await page.request.get(`/api/households/${id}/stock`)).json();
  await expect.poll(stock).toMatchObject({ lots: [{ food_id: bread, units: 1 }] });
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
  await pickCategory(page, product, "Vorrat");
  await product.getByRole("button", { name: "Hinzufügen", exact: true }).click();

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
  await expect(page.getByRole("button", { name: "Schnell hinzufügen" })).toHaveCount(0);
  await expect(video).toHaveCount(0);
  await expect(scan).toHaveAttribute("aria-pressed", "false");

  const handle = await page.getByRole("button", { name: "Kamera zeigen" }).boundingBox();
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
  // The visible picker; its file input is screen-reader only and never in the viewport.
  const dock = page.locator("label").filter({ has: page.getByLabel("Kassenbon einlesen") });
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
  await pickCategory(page, product, "Fleisch");
  const add = product.getByRole("button", { name: "Hinzufügen", exact: true });
  const productName = product.getByLabel("Name", { exact: true });
  await productName.fill("a".repeat(61));
  await expect(product.getByRole("alert")).toContainText("60");
  await expect(add).toHaveCount(0);
  await product.getByRole("button", { name: "Namen kürzen" }).click();
  await expect(productName).toBeFocused();
  await productName.fill("Reiseproviantmix");
  await expect(add).toBeEnabled();
  await categories.click();
  const categorySheet = page.getByRole("dialog", { name: "Kategorie auswählen" });
  await categorySheet.getByRole("button", { name: "Kategorie hinzufügen" }).click();
  const createSheet = page.getByRole("dialog", { name: "Kategorie hinzufügen" });
  await createSheet.getByLabel("Name der Kategorie").fill("Reste");
  await expect(createSheet.getByRole("button", { name: "Speichern" })).toBeDisabled();
  await expect(createSheet.getByRole("alert")).toContainText("reserviert");
  await createSheet.getByLabel("Name der Kategorie").fill("Reiseproviant");
  await createSheet.getByRole("button", { name: "Speichern" }).click();
  const key = await categories.getAttribute("data-category");
  expect(key).toBeTruthy();
  await expect(categories).toContainText("Reiseproviant");
  await expect(product.getByText("Keine Schätzung")).toBeVisible();

  await pickCategory(page, product, "Kuchen & süßes Gebäck");
  await pickCategory(page, product, "Reiseproviant");
  await expect(categories).toHaveAttribute("data-category", key ?? "");
  await product.getByRole("button", { name: "Hinzufügen", exact: true }).click();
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
  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  await page.getByRole("link", { name: "Hab ich noch …?" }).click();
  // The URL changes before the search page replaces the inventory, whose Reiseproviantmix row
  // would match a bare prefix; only the category tile is named "Reiseproviant" as a word.
  await expect(page).toHaveURL(`/h/${householdId}/inventory/have`);
  await page.getByRole("link", { name: /^Reiseproviant\b/ }).click();
  await expect(page).toHaveURL(new RegExp(`/h/${householdId}/inventory/have/[^/]+$`));
  await expect(page.getByRole("heading", { name: "Reiseproviant" })).toBeVisible();
  await expect(page.getByText("Reiseproviantmix", { exact: true })).toBeVisible();
});

test("the first real item replaces the one-item start on Home and in the inventory", async ({
  page,
}) => {
  const householdId = await signIn(page);
  const milk = {
    type: "add",
    food_id: await foodId(page, householdId, "Milch"),
    location_id: await fridge(page, householdId),
    date_kind: "best_before",
    expires_on: day(8),
    units: 1,
  };
  const start = page.getByRole("heading", { name: "Was willst du nicht doppelt kaufen?" });
  const practice = page.getByRole("link", { name: "Bon-Scan üben" });
  const laterMilk = page.getByRole("link", {
    name: `Nächstes Datum Milch ${Temporal.PlainDate.from(day(8)).toLocaleString("de", { day: "numeric", month: "short" })}`,
    exact: true,
  });

  await expect(start).toBeVisible();
  await expect(practice).toBeVisible();
  await expect(page.getByRole("link", { name: "Jemanden einladen" })).toBeVisible();
  await sendCommands(page, householdId, [milk]);
  await page.reload();
  await expect(laterMilk).toBeVisible();
  await expect(page.getByRole("button", { name: "Trinken · Milch" })).toBeHidden();
  await expect(start).toBeHidden();
  await expect(practice).toBeHidden();
  await expect(page.getByRole("progressbar")).toHaveCount(0);

  await sendCommands(page, householdId, [{ ...milk, expires_on: day(1) }]);
  await page.reload();
  await expect(
    page.getByRole("link", { name: "Milch mindestens haltbar bis Morgen", exact: true }),
  ).toBeVisible();
  // A pressing lot takes the card, so the later milk is counted with the stock.
  await expect(laterMilk).toBeHidden();
  await expect(
    page.getByRole("link", { name: "Vorrat 2 Sachen zu Hause Kühlschrank 2", exact: true }),
  ).toBeVisible();
  await expect(start).toBeHidden();
  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  await expect(page).toHaveURL(`/h/${householdId}/inventory`);
  await expect(page.getByRole("link", { name: /^×2 Milch .*\bin 2 Teilen\b/ })).toBeVisible();
  await expect(start).toBeHidden();
  await expect(page.getByRole("progressbar")).toHaveCount(0);
});

test("starter shortcuts open the selected tool and leave normal unpacking camera-free", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaDevices", {
      value: {
        async getUserMedia() {
          sessionStorage.cameraRequests = String(Number(sessionStorage.cameraRequests ?? 0) + 1);
          throw new DOMException("Camera denied", "NotAllowedError");
        },
      },
    });
  });
  const cameraRequests = () => page.evaluate(() => Number(sessionStorage.cameraRequests ?? 0));
  await signIn(page);
  const close = page.getByRole("button", { name: "Auspacken beenden" });
  await page.getByRole("link", { name: "Eine Sache eintragen" }).click();
  await expect(page.getByRole("searchbox", { name: "Lebensmittel suchen" })).toBeFocused();
  await close.click();

  await page.getByRole("link", { name: /^Barcode scannen/ }).click();
  const barcode = page.getByRole("button", { name: "Barcode", exact: true });
  await expect(barcode).toHaveAttribute("aria-pressed", "true");
  await expect.poll(cameraRequests).toBeGreaterThan(0);
  const barcodeRequests = await cameraRequests();
  await barcode.click();
  await expect(barcode).toHaveAttribute("aria-pressed", "false");
  await page.reload();
  await expect(barcode).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("video")).toHaveCount(0);
  expect(await cameraRequests()).toBe(barcodeRequests);
  await close.click();

  await page.getByRole("link", { name: /^Bon fotografieren/ }).click();
  const scanner = page.getByRole("dialog", { name: "Kassenbon fotografieren" });
  await expect(scanner).toBeVisible();
  await expect.poll(cameraRequests).toBeGreaterThan(barcodeRequests);
  const requests = await cameraRequests();
  const closeScanner = scanner.getByRole("button", { name: "Kamera für den Kassenbon schließen" });
  await expect(closeScanner).toBeFocused();
  // Covered controls still have a layout box, but must reject focus.
  await close.focus();
  await expect(closeScanner).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(scanner.locator(":focus")).toHaveCount(1);
  await page.goBack();
  await expect(scanner).toBeHidden();
  await expect(page.getByLabel("Kassenbon einlesen")).toBeFocused();
  await page.goForward();
  await expect(scanner).toBeHidden();
  await expect(page.locator("video")).toHaveCount(0);
  await page.goBack();
  await page.reload();
  await expect(barcode).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("video")).toHaveCount(0);
  await expect(scanner).toBeHidden();
  await close.click();

  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await expect(page.getByRole("group", { name: "Häufig" })).toBeVisible();
  await expect(page.locator("video")).toHaveCount(0);
  expect(await cameraRequests()).toBe(requests);
});

test("Unpack defers updates and the scanner returns focus to the receipt button", async ({
  page,
}) => {
  await page.route("/version.json", (route) => route.fulfill({ json: { id: "newer" } }));
  await signIn(page);
  const refresh = page.getByRole("button", { name: "Neu laden" });
  await expect(refresh).toBeVisible();
  await page.getByRole("link", { name: /^Bon fotografieren/ }).click();
  const close = page.getByRole("button", { name: "Kamera für den Kassenbon schließen" });
  await expect(close).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(refresh).toBeHidden();
  await close.click();
  const dock = page.getByLabel("Kassenbon einlesen");
  await expect(dock).toBeFocused();
  await expect(refresh).toBeHidden();
  await page.getByRole("button", { name: "Auspacken beenden" }).click();
  await expect(refresh).toBeVisible();
  await page.getByRole("link", { name: /^Bon fotografieren/ }).click();
  await expect(close).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dock).toBeFocused();
  await page.getByRole("button", { name: "Auspacken beenden" }).click();
  await page.getByRole("link", { name: /^Bon fotografieren/ }).click();
  const scanner = page.getByRole("dialog", { name: "Kassenbon fotografieren" });
  await scanner.evaluate((dialog: HTMLDialogElement) => dialog.requestClose());
  await expect(scanner).toBeHidden();
  await expect(dock).toBeFocused();
  await expect(refresh).toBeHidden();
  await page.getByRole("button", { name: "Auspacken beenden" }).click();
  await expect(refresh).toBeVisible();
});
