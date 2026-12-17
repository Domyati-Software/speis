import { expect, test } from "@playwright/test";
import { day, foodId, fridge, sendCommands, signIn } from "./support";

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
  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  await page.getByRole("link", { name: "Hab ich noch …?" }).click();
  await page.getByRole("link", { name: /^Reiseproviant/ }).click();
  await expect(page.getByRole("heading", { name: "Reiseproviant" })).toBeVisible();
  await expect(page.getByText("Reiseproviantmix", { exact: true })).toBeVisible();
});

test("urgent stock replaces setup shortcuts while keeping every lot and setup progress", async ({
  page,
}) => {
  const householdId = await signIn(page);
  const milk = {
    type: "add",
    food_id: await foodId(page, householdId, "Milch"),
    location_id: await fridge(page, householdId),
    date_kind: "best_before",
    units: 1,
  };
  const lots = page.getByRole("link", { name: /^Milch / });
  const shortcut = page.getByRole("link", { name: /^Bon fotografieren/ });
  const progress = page.getByRole("progressbar", { name: "Küchen-Start" });

  await sendCommands(page, householdId, [{ ...milk, expires_on: day(8) }]);
  await page.reload();
  await expect(lots).toHaveCount(1);
  await expect(shortcut).toBeVisible();
  await expect(progress).toHaveAttribute("aria-valuenow", "1");

  await sendCommands(page, householdId, [{ ...milk, expires_on: day(1) }]);
  await page.reload();
  await expect(lots).toHaveCount(2);
  await expect(shortcut).toBeHidden();
  await expect(progress).toHaveAttribute("aria-valuenow", "2");
  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  await expect(page).toHaveURL(`/h/${householdId}/inventory`);
  await expect(progress).toHaveAttribute("aria-valuenow", "2");
});

test("receipt practice stays available until the tenth addition", async ({ page }) => {
  const householdId = await signIn(page);
  const demo = page.getByRole("link", { name: "Bon-Scan üben" });
  const milk = {
    type: "add",
    food_id: await foodId(page, householdId, "Milch"),
    location_id: await fridge(page, householdId),
    date_kind: "best_before",
    expires_on: day(1),
    units: 1,
  };
  await expect(demo).toBeVisible();
  await sendCommands(page, householdId, Array(9).fill(milk));
  await page.reload();
  await expect(demo).toBeVisible();
  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  await expect(demo).toBeVisible();
  await sendCommands(page, householdId, [milk]);
  await page.reload();
  await expect(page.getByRole("link", { name: /^×10 Milch / })).toBeVisible();
  await expect(demo).toBeHidden();
  await page.goto(`/h/${householdId}`);
  await expect(page.getByRole("link", { name: "Jemanden einladen" })).toBeVisible();
  await expect(demo).toBeHidden();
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
  await page.getByRole("link", { name: /^Lebensmittel suchen/ }).click();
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
  await expect(page.getByRole("button", { name: "Bon-Foto" })).toBeFocused();
  await page.goForward();
  await expect(scanner).toBeHidden();
  await expect(page.locator("video")).toHaveCount(0);
  await page.goBack();
  await page.reload();
  await expect(barcode).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("video")).toHaveCount(0);
  await expect(scanner).toBeHidden();
  await close.click();

  await page.getByRole("link", { name: "Lebensmittel hinzufügen", exact: true }).click();
  await expect(page.getByRole("group", { name: "Häufig" })).toBeVisible();
  await expect(page.locator("video")).toHaveCount(0);
  expect(await cameraRequests()).toBe(requests);
});

test("the receipt scanner stays above updates and returns focus to the photo button", async ({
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
  await expect(refresh).not.toBeFocused();
  await close.click();
  const dock = page.getByRole("button", { name: "Bon-Foto" });
  await expect(dock).toBeFocused();
  await dock.press("Enter");
  await expect(close).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dock).toBeFocused();
  await dock.click();
  const scanner = page.getByRole("dialog", { name: "Kassenbon fotografieren" });
  await scanner.evaluate((dialog: HTMLDialogElement) => dialog.requestClose());
  await expect(scanner).toBeHidden();
  await expect(dock).toBeFocused();
  await expect(refresh).toBeVisible();
});
