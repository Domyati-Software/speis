import { readFileSync } from "node:fs";
import { expect, type Page, type Request, test } from "@playwright/test";
import type { ApiReceipt } from "../src/data/speis";
import { foodId, openAdd, openGallery, pickCategory, receiptPdf, textPdf } from "./support";

/** A redacted photo of a paper Aldi receipt with 35 lines, two of them printed twice. */
const ALDI_PHOTO = readFileSync(
  new URL("../../backend/tests/receipts/corpus/aldi-sued/1.jpg", import.meta.url),
);
const TORN_REWE_PHOTO = readFileSync(
  new URL("../../backend/tests/receipts/corpus/rewe-torn-single-item/1.jpg", import.meta.url),
);
const TORN_REWE_SIZE = { width: 1500, height: 2000 };

function upload(page: Page, name: string, buffer: Buffer) {
  return page.getByLabel("Kassenbon einlesen").setInputFiles({
    name,
    mimeType: "application/pdf",
    buffer,
  });
}

const SCANNED = "In diesem Einkauf gescannt";

const MILK_AND_CREAM = receiptPdf("H-MILCH MINUS L     1,89 B", "SCHLAGSAHNE         0,99 B");

test("a REWE receipt opens as a list and adds its checked lines", async ({ page }) => {
  await openAdd(page);

  await upload(
    page,
    "ebon.pdf",
    receiptPdf(
      "H-MILCH MINUS L     3,78 B",
      "     2 Stk x    1,89",
      "PFAND 0,25 EURO     0,25 B *",
      "SCHLAGSAHNE         0,99 B",
      "XQZJ VWKY           1,00 B",
    ),
  );

  const list = page.getByRole("region", { name: "Kassenbon" });
  await expect(list.getByText("3 Zeilen")).toBeVisible();
  await expect(list.getByText("PFAND")).toBeHidden();
  const milk = list.getByRole("checkbox", { name: "H-Milch · MINUS L · H-MILCH MINUS L" });
  await expect(milk).toBeChecked();
  await expect(
    list.getByRole("button", { name: /^×2 H-Milch · MINUS L Geraten H-MILCH MINUS L / }),
  ).toBeVisible();
  await expect(list.getByRole("checkbox", { name: "Sahne · SCHLAGSAHNE" })).toBeChecked();
  await expect(list.getByRole("button", { name: /^Lebensmittel ändern: / }).first()).toBeVisible();
  await expect(list.getByText("XQZJ VWKY")).toBeVisible();
  await expect(page.getByRole("region", { name: SCANNED })).toBeHidden();
  await list.getByRole("button", { name: "So geht’s" }).click();
  await expect(
    list.getByRole("listitem").filter({ hasText: "Lebensmittel zuordnen" }),
  ).toContainText("1 offen");

  // A line still without a food is left out, so adding asks first.
  await list.getByRole("button", { name: "3 hinzufügen" }).click();
  const skip = page.getByRole("dialog", { name: "1 Zeile ohne Lebensmittel" });
  await expect(skip.getByText("XQZJ VWKY")).toBeVisible();
  await skip.getByRole("button", { name: "Zurück zum Kassenbon" }).click();
  await expect(skip).toBeHidden();
  await expect(list).toBeVisible();
  await list.getByRole("button", { name: "3 hinzufügen" }).click();
  await skip.getByRole("button", { name: "Trotzdem 3 hinzufügen" }).click();

  await expect(list).toBeHidden();
  await expect(page.getByText("3 Teile dazu")).toBeVisible();
  await expect(page.getByRole("link", { name: "Auspacken oder scannen" })).toBeVisible();
  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  await expect(page.getByRole("link", { name: /^×2 H-Milch · MINUS L/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Sahne/ })).toBeVisible();
});

test("the add screen names the stores whose receipts it reads", async ({ page }) => {
  await openAdd(page);

  const stores = page.getByRole("list", { name: "Kassenbons von" });
  for (const store of [
    "Kaufland",
    "REWE",
    "Nahkauf",
    "EDEKA",
    "dm",
    "Rossmann",
    "BILLA",
    "Wolt Market",
    "Flink",
  ]) {
    await expect(stores.getByRole("img", { name: store })).toBeVisible();
  }
  await expect(page.getByLabel("Kassenbon einlesen")).toHaveAccessibleDescription(
    "Den digitalen eBon als PDF, einen Bon von Aldi, Lidl, Netto, Kaufland, REWE, Nahkauf, EDEKA, dm, Rossmann, BILLA, SPAR oder HOFER als Foto, den Bon in der EDEKA-App als Screenshots und den Bon aus der Lidl-Plus-App als Bild. Bons anderer Läden gehen, wenn Speis jeden Preis lesen kann.",
  );
});

test("each file that is no receipt Speis reads says why", async ({ page }) => {
  await openAdd(page);
  const uploads: string[] = [];
  page.on("request", (r) => r.method() === "POST" && uploads.push(r.url()));
  const receiptUploads = () => uploads.filter((url) => new URL(url).pathname.endsWith("/receipts"));

  await upload(
    page,
    "big.pdf",
    Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(2 * 1024 * 1024)]),
  );
  await expect.soft(page.getByText("Die Datei ist zu groß für einen Kassenbon.")).toBeVisible();
  expect.soft(receiptUploads()).toEqual([]);

  await upload(page, "lidl.pdf", textPdf("LIDL", "Milch 1,19 A", "zu zahlen 1,19"));
  await expect
    .soft(
      page.getByText(
        "Speis findet in diesem PDF keine Artikel, die die Summe ergeben. Jeden eBon liest es von Kaufland, REWE, Nahkauf, EDEKA, dm, Rossmann, BILLA, Wolt Market und Flink.",
      ),
    )
    .toBeVisible();
  // The PDF went up, so the check above would have seen the large one go.
  expect.soft(receiptUploads()).toHaveLength(1);

  await upload(page, "scan.pdf", textPdf());
  await expect
    .soft(
      page.getByText(
        "Das sieht nach einem Scan aus. Speis liest den digitalen eBon als PDF, einen Bon von Aldi, Lidl, Netto, Kaufland, REWE, Nahkauf, EDEKA, dm, Rossmann, BILLA, SPAR oder HOFER als Foto, den Bon in der EDEKA-App als Screenshots und den Bon aus der Lidl-Plus-App als Bild.",
      ),
    )
    .toBeVisible();

  await openGallery(page, Buffer.from("not a photo"));
  await expect.soft(page.getByText("Das ist kein Foto.")).toBeVisible();
});

test("a line nobody knows is named once on New product", async ({ page }) => {
  await openAdd(page);
  await upload(page, "ebon.pdf", receiptPdf("XQZJ VWKY           1,00 B"));
  const list = page.getByRole("region", { name: "Kassenbon" });
  const product = page.getByRole("region", { name: "Neues Produkt" });
  const picker = page.getByRole("dialog", { name: "Welches Lebensmittel ist das?" });

  // The line's words find no food, so the search starts empty and a new food is typed.
  await list.getByRole("button", { name: /^XQZJ VWKY/ }).click();
  await expect(picker.getByText("Auf dem Bon: XQZJ VWKY")).toBeVisible();
  await expect(picker.getByRole("searchbox")).toHaveValue("");
  await expect(picker.getByRole("button", { name: /als neues Lebensmittel/ })).toHaveCount(0);
  await picker.getByRole("searchbox").fill("XQZJ VWKY");
  await picker.getByRole("button", { name: "„XQZJ VWKY“ als neues Lebensmittel" }).click();
  await expect(product.getByLabel("Name")).toHaveValue("XQZJ VWKY");
  await product.getByRole("button", { name: "Zurück zum Kassenbon" }).click();
  await expect(list.getByText("Braucht ein Lebensmittel")).toBeVisible();

  await list.getByRole("button", { name: /^XQZJ VWKY/ }).click();
  await picker.getByRole("searchbox").fill("XQZJ VWKY");
  await picker.getByRole("button", { name: "„XQZJ VWKY“ als neues Lebensmittel" }).click();
  await product.getByLabel("Name").fill("Bio Feldsalat");
  await pickCategory(page, product, "Gemüse");
  await product.getByRole("button", { name: "Für Bon verwenden" }).click();

  await expect(product).toBeHidden();
  await expect(list.getByRole("checkbox", { name: "Bio Feldsalat · XQZJ VWKY" })).toBeChecked();
  await list.getByRole("button", { name: "1 hinzufügen" }).click();
  await expect(page.getByText("1 Teil dazu")).toBeVisible();
  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  await expect(page.getByRole("link", { name: /^Bio Feldsalat · XQZJ VWKY/ })).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({ isMobile: true });

  test("New product leads through each missing step to the receipt", async ({ page }) => {
    await openAdd(page);
    await upload(page, "ebon.pdf", receiptPdf("XQZJ VWKY           2,49 B"));
    const list = page.getByRole("region", { name: "Kassenbon" });
    const picker = page.getByRole("dialog", { name: "Welches Lebensmittel ist das?" });
    const product = page.getByRole("region", { name: "Neues Produkt" });
    const use = product.getByRole("button", { name: "Für Bon verwenden" });

    await list.getByRole("button", { name: /^XQZJ VWKY/ }).click();
    await picker.getByRole("searchbox").fill("Käse");
    await picker.getByRole("button", { name: "„Käse“ als neues Lebensmittel" }).click();
    await product.getByLabel("Sorte", { exact: true }).fill("Maxx");

    const name = product.getByLabel("Name", { exact: true });
    await name.clear();
    await product.getByRole("button", { name: "Name eingeben" }).click();
    await expect(name).toBeFocused();
    await name.fill("Käse");

    await expect(product.getByText("Fehlt noch")).toBeVisible();
    await expect(product.getByText("Bestimmt Haltbarkeit & Datumsart")).toBeVisible();
    await expect(product.getByText("Danach: „Für Bon verwenden“")).toBeVisible();
    await expect(use).toHaveCount(0);
    const similar = product.getByRole("group", { name: "Oder ist es eins davon?" });
    await expect(similar.getByRole("button", { name: "Käse in Scheiben" })).toBeVisible();

    // The sheet opens for browsing: focusing the search would raise the keyboard over the list.
    await product.getByRole("button", { name: "Kategorie auswählen", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "Kategorie auswählen" });
    await expect(sheet.getByRole("heading", { name: "Kategorie auswählen" })).toBeFocused();
    await expect(sheet.getByRole("heading", { name: "Passend" })).toBeVisible();
    await sheet.getByRole("button", { name: "Schließen" }).click();
    await expect(sheet).toBeHidden();
    await expect(product.getByLabel("Kategorie", { exact: true })).toBeFocused();

    await product
      .getByRole("group", { name: "Passend dazu" })
      .getByRole("button", { name: "Käse", exact: true })
      .click();
    await expect(product.getByText("Fehlt noch")).toBeHidden();
    await expect(product.getByText("~ 2 Wochen, prüfen")).toBeVisible();
    await expect(product.getByRole("button", { name: /^MHD eintragen/ })).toBeVisible();
    await expect(similar.getByRole("button", { name: "Käse in Scheiben" })).toBeHidden();

    await use.click();
    await expect(product).toBeHidden();
    await expect(list.getByRole("checkbox", { name: "Käse · Maxx · XQZJ VWKY" })).toBeChecked();
    await list.getByRole("button", { name: "1 hinzufügen" }).click();
    await expect(page.getByText("1 Teil dazu")).toBeVisible();
    await page.getByRole("link", { name: "Vorrat", exact: true }).click();
    await expect(page.getByRole("link", { name: /^Käse · Maxx/ })).toBeVisible();
  });
});

test("clearing a new food's variety keeps the printed line out of the variety", async ({
  page,
}) => {
  await openAdd(page);
  await upload(page, "ebon.pdf", receiptPdf("XQZJ VWKY           1,00 B"));
  const list = page.getByRole("region", { name: "Kassenbon" });
  await list.getByRole("button", { name: /^XQZJ VWKY/ }).click();
  const picker = page.getByRole("dialog", { name: "Welches Lebensmittel ist das?" });
  await picker.getByRole("searchbox").fill("Bio Feldsalat");
  await picker.getByRole("button", { name: "„Bio Feldsalat“ als neues Lebensmittel" }).click();
  const product = page.getByRole("region", { name: "Neues Produkt" });
  const variety = product.getByLabel("Sorte", { exact: true });
  await variety.fill("Grün");
  await variety.clear();
  await pickCategory(page, product, "Gemüse");
  await product.getByRole("button", { name: "Für Bon verwenden" }).click();
  await list.getByRole("button", { name: "1 hinzufügen" }).click();
  await expect(page.getByText("1 Teil dazu")).toBeVisible();
  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  const row = page.getByRole("link", { name: /^Bio Feldsalat/ });
  await expect(row).toBeVisible();
  await expect(row).not.toContainText("XQZJ VWKY");
});

test("a row's form changes that line, and an unchecked line stays out", async ({ page }) => {
  await openAdd(page);
  await upload(page, "ebon.pdf", MILK_AND_CREAM);
  const list = page.getByRole("region", { name: "Kassenbon" });

  await list.getByRole("button", { name: /^H-Milch/ }).click();
  const form = page.getByRole("dialog", { name: "H-MILCH MINUS L" });
  await form.getByRole("button", { name: "Eins mehr" }).click();
  await form.getByRole("button", { name: "Fertig" }).click();
  await list.getByRole("checkbox", { name: "Sahne · SCHLAGSAHNE" }).uncheck();
  await list.getByRole("button", { name: "2 hinzufügen" }).click();

  await expect(page.getByText("2 Teile dazu")).toBeVisible();
  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  await expect(page.getByRole("link", { name: /^×2 H-Milch · MINUS L/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Sahne/ })).toBeHidden();
});

test("a guessed line that is not food is marked from its search, and taken back", async ({
  page,
}) => {
  await openAdd(page);
  await upload(page, "ebon.pdf", MILK_AND_CREAM);
  const list = page.getByRole("region", { name: "Kassenbon" });

  await list.getByRole("button", { name: "Lebensmittel ändern: Sahne · SCHLAGSAHNE" }).click();
  const other = page.getByRole("dialog", { name: "Anderes Lebensmittel wählen" });
  await other.getByRole("searchbox").fill("Sahne");
  await other.getByRole("button", { name: "Kein Lebensmittel", exact: true }).click();

  await expect(other).toBeHidden();
  await expect(page.getByRole("dialog", { name: "SCHLAGSAHNE" })).toHaveCount(0);
  await expect(list.getByRole("checkbox", { name: "Sahne · SCHLAGSAHNE" })).toHaveCount(0);
  await list.getByRole("button", { name: "Kein Lebensmittel · 1" }).click();
  await expect(list.getByText("SCHLAGSAHNE", { exact: true })).toBeVisible();
  // Adding the receipt saves that answer. With nothing to add there is no way to save it, so the
  // line makes no promise.
  const note = list.getByText("Gemerkt für den nächsten Bon");
  await expect(note).toBeVisible();
  const milk = list.getByRole("checkbox", { name: /^H-Milch/ });
  await milk.uncheck();
  await expect(list.getByRole("button", { name: "Nichts ausgewählt" })).toBeDisabled();
  await expect(note).toHaveCount(0);
  await milk.check();
  await expect(note).toBeVisible();
  // Taken back, the line needs a food again, as from the form.
  await list.getByRole("button", { name: "Ist ein Lebensmittel" }).click();
  await expect(list.getByRole("button", { name: /^Kein Lebensmittel · / })).toHaveCount(0);
  await expect(list.getByText("Braucht ein Lebensmittel")).toBeVisible();
  await list.getByRole("button", { name: /^SCHLAGSAHNE/ }).click();
  const picker = page.getByRole("dialog", { name: "Welches Lebensmittel ist das?" });
  await expect(picker.getByRole("button", { name: "Kein Lebensmittel", exact: true })).toHaveCount(
    0,
  );
  await picker
    .getByRole("button", { name: /^Sahne / })
    .first()
    .click();
  await expect(list.getByRole("checkbox", { name: "Sahne · SCHLAGSAHNE" })).toBeChecked();
});

test("closing a receipt says it stays saved, and only throwing it away removes it", async ({
  page,
}) => {
  await openAdd(page);
  await upload(page, "ebon.pdf", MILK_AND_CREAM);
  const list = page.getByRole("region", { name: "Kassenbon" });

  const milk = list.getByRole("checkbox", { name: /^H-Milch/ });
  await milk.uncheck();
  const warning = page.getByRole("dialog", { name: "Kassenbon schließen?" });
  await list.getByRole("button", { name: "Kassenbon schließen" }).click();
  await expect(warning).toContainText(
    "Er wartet 14 Tage unter „Kassenbons zum Ansehen“, bis ihn jemand hinzufügt oder wegwirft.",
  );
  // The unchecked line is a change the waiting receipt does not keep, and the sheet says so.
  await expect(warning).toContainText("Was du hier geändert hast, wird nicht gespeichert.");
  await warning.getByRole("button", { name: "Weiter prüfen" }).click();
  await expect(milk).not.toBeChecked();
  await page.goBack();
  await expect(warning).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(warning).toBeHidden();
  await expect(milk).not.toBeChecked();
  await page.goBack();
  await warning.getByRole("button", { name: "Kassenbon wegwerfen" }).click();

  await expect(list).toBeHidden();
  await expect(page.getByText("Kassenbon weggeworfen")).toBeVisible();
  await expect(page.getByRole("region", { name: "Kassenbons zum Ansehen" })).toBeHidden();
  await page.reload();
  await expect(page.getByLabel("Kassenbon einlesen")).toBeEnabled();
  await expect(page.getByRole("region", { name: "Kassenbons zum Ansehen" })).toBeHidden();
});

test("a line marked as not food is not food on the next receipt", async ({ page }) => {
  await openAdd(page);
  const bag = receiptPdf("XQZJ TRAGETASCHE    0,20 B", "SCHLAGSAHNE         0,99 B");
  await upload(page, "ebon.pdf", bag);
  const list = page.getByRole("region", { name: "Kassenbon" });

  await list
    .getByRole("listitem")
    .filter({ hasText: "XQZJ TRAGETASCHE" })
    .getByRole("button", { name: "Kein Lebensmittel" })
    .click();
  await expect(list.getByRole("button", { name: "Kein Lebensmittel · 1" })).toBeVisible();

  // The link is still on its way when the next receipt is read. A read that went out before the
  // link arrived would answer without it once the link has left the outbox.
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/commands", async (route) => {
    await held;
    await route.continue();
  });
  const linked = page.waitForResponse("**/commands");
  await page.route("**/receipts?*", async (route) => {
    const response = await route.fetch();
    release();
    await linked;
    await page.waitForTimeout(200);
    await route.fulfill({ response });
  });
  await list.getByRole("button", { name: "1 hinzufügen" }).click();
  await expect(page.getByText("1 Teil dazu")).toBeVisible();
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();

  await upload(page, "again.pdf", bag);
  setTimeout(release, 300);

  await expect(list.getByRole("button", { name: "Kein Lebensmittel · 1" })).toBeVisible();
  await expect(list.getByText("XQZJ TRAGETASCHE")).toBeHidden();
  await list.getByRole("button", { name: "Kein Lebensmittel · 1" }).click();
  await list.getByRole("button", { name: "Ist ein Lebensmittel" }).click();
  await expect(list.getByText("Braucht ein Lebensmittel")).toBeVisible();
  await expect(list.getByText("XQZJ TRAGETASCHE")).toBeVisible();
});

test("a receipt read before the foods arrive still finds its foods", async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/\/api\/households\/[^/]+\/foods$/, async (route) => {
    await held;
    await route.continue();
  });
  await openAdd(page);

  const answered = page.waitForResponse("**/receipts?*");
  await upload(page, "ebon.pdf", MILK_AND_CREAM);
  await expect(page.getByLabel("Kassenbon einlesen")).toBeDisabled();
  await answered;
  release();

  const list = page.getByRole("region", { name: "Kassenbon" });
  await expect(
    list.getByRole("checkbox", { name: "H-Milch · MINUS L · H-MILCH MINUS L" }),
  ).toBeChecked();
  await expect(list.getByRole("checkbox", { name: "Sahne · SCHLAGSAHNE" })).toBeChecked();
});

test("a receipt line's variety starts as its printed name, and the next receipt remembers a new one", async ({
  page,
}) => {
  await openAdd(page);
  const yogurt = receiptPdf("ALMIGHURT ERD.      0,79 B");
  await upload(page, "ebon.pdf", yogurt);
  const list = page.getByRole("region", { name: "Kassenbon" });

  await expect(list.getByRole("checkbox", { name: "Joghurt · ALMIGHURT ERD." })).toBeChecked();
  await list.getByRole("button", { name: /^Joghurt Geraten ALMIGHURT ERD\./ }).click();
  const form = page.getByRole("dialog", { name: "ALMIGHURT ERD." });
  const variety = form.getByLabel("Sorte", { exact: true });
  await expect(variety).toHaveValue("ALMIGHURT ERD.");
  await variety.fill("Erdbeere");
  if (process.env.RECEIPT_VARIANT_SCREENSHOT) {
    await page.screenshot({ path: process.env.RECEIPT_VARIANT_SCREENSHOT });
  }
  await form.getByRole("button", { name: "Fertig" }).click();
  await expect(
    list.getByRole("checkbox", { name: "Joghurt · Erdbeere · ALMIGHURT ERD." }),
  ).toBeChecked();
  await list.getByRole("button", { name: "1 hinzufügen" }).click();
  await expect(page.getByText("1 Teil dazu")).toBeVisible();
  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  await expect(page.getByRole("link", { name: /^Joghurt · Erdbeere/ })).toBeVisible();
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();

  await upload(page, "again.pdf", yogurt);
  await list.getByRole("button", { name: "Schon hinzugefügt · 1" }).click();
  const matched = list.getByRole("checkbox", {
    name: "Joghurt · Erdbeere · ALMIGHURT ERD.",
  });
  await expect(matched).not.toBeChecked();
  await expect(matched).toHaveAccessibleDescription(/Vor .* von .* hinzugefügt/);
  await matched.check();
  await expect(list.getByRole("button", { name: "1 hinzufügen" })).toBeEnabled();
  await matched.uncheck();
  await list.getByRole("button", { name: "Fertig", exact: true }).click();
  await expect(list).toBeHidden();
});

async function uploadedImageSizes(page: Page, upload: Request) {
  const form = await new Response(new Uint8Array(upload.postDataBuffer() ?? []), {
    headers: { "content-type": upload.headers()["content-type"] ?? "" },
  }).formData();
  const images = await Promise.all(
    form
      .getAll("file")
      .map(async (file) => Buffer.from(await (file as File).arrayBuffer()).toString("base64")),
  );
  return page.evaluate(
    (all) =>
      Promise.all(
        all.map(async (base64) => {
          const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
          const { width, height } = await createImageBitmap(new Blob([bytes]));
          return { width, height };
        }),
      ),
    images,
  );
}

test("a photo from the gallery is cropped to the receipt before it is read", async ({ page }) => {
  await openAdd(page);

  await openGallery(page, TORN_REWE_PHOTO);

  const scanner = page.getByRole("dialog", { name: "Kassenbon fotografieren" });
  await expect(scanner.getByRole("heading", { name: "Ecken prüfen" })).toBeVisible();
  await expect(scanner.getByRole("button", { name: "Anderes Foto" })).toBeVisible();
  const photo = await scanner.locator("image").boundingBox();
  if (!photo) throw new Error("no photo");
  const scale = photo.width / TORN_REWE_SIZE.width;
  const receipt: [string, number, number][] = [
    ["oben links", 400, 250],
    ["oben rechts", 945, 195],
    ["unten rechts", 1030, 1960],
    ["unten links", 370, 1960],
  ];
  for (const [corner, x, y] of receipt) {
    const handle = await scanner.getByRole("button", { name: `Ecke ${corner}` }).boundingBox();
    if (!handle) throw new Error(`no corner ${corner}`);
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(photo.x + x * scale, photo.y + y * scale, { steps: 4 });
    await page.mouse.up();
  }
  if (process.env.GALLERY_CHECK_SCREENSHOT) {
    await page.screenshot({ path: process.env.GALLERY_CHECK_SCREENSHOT });
  }
  let upload: Request | null = null;
  await page.route("**/receipts/photo?*", (route) => {
    upload = route.request();
    return route.continue();
  });
  await scanner.getByRole("button", { name: "Bon lesen" }).click();

  const reading = page.getByRole("status").filter({ hasText: "Foto wird gelesen" });
  await expect(reading).toBeVisible();
  const list = page.getByRole("region", { name: "Kassenbon" });
  await expect(list.getByText("1 Zeile", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(reading).toBeHidden();
  await expect(list.getByRole("status")).toBeHidden();
  if (!upload) throw new Error("no upload");
  const [sent, ...more] = await uploadedImageSizes(page, upload);
  expect(more).toEqual([]);
  expect(sent?.height).toBeGreaterThan(2 * (sent?.width ?? Infinity));
  await expect(list.getByText(/FLAMMKUCHENB\./).first()).toBeVisible();
});

/** Answers photo uploads with this receipt instead of reading them. Returns the uploads. */
async function answerPhotos(page: Page, receipt: ApiReceipt): Promise<Request[]> {
  const uploads: Request[] = [];
  await page.route("**/receipts/photo?*", (route) => {
    uploads.push(route.request());
    return route.fulfill({ json: receipt });
  });
  return uploads;
}

const suggested = (name: string, units: number, foodId: string): ApiReceipt["items"][number] => ({
  text: name,
  name,
  units,
  match: { type: "suggested", food_ids: [foodId], product: null },
});

const unknown = (name: string): ApiReceipt["items"][number] => ({
  text: name,
  name,
  units: 1,
  match: { type: "unknown", product: null },
});

test("a collected photo says how many items it missed, and adding it sends how each line was left to its capture", async ({
  page,
}) => {
  const captureId = "6f9c2d4e-0b1a-4c3d-9e8f-7a6b5c4d3e2f";
  const householdId = await openAdd(page);
  await answerPhotos(page, {
    store: "aldi",
    items: [
      suggested("GARNELEN ASC NATUR", 2, await foodId(page, householdId, "Garnelen")),
      suggested("BIO LACHS 200G", 1, await foodId(page, householdId, "Lachs")),
      unknown("XQZJ VWKY"),
    ],
    missing: { type: "items_missing", count: 2 },
    capture_id: captureId,
  });
  await page.route(`**/receipts/captures/${captureId}/review`, (route) =>
    route.fulfill({ status: 204 }),
  );

  await openGallery(page, ALDI_PHOTO);
  await page.getByRole("button", { name: "Bon lesen" }).click();

  const list = page.getByRole("region", { name: "Kassenbon" });
  // Without a total, the card says only how many are missing.
  await expect(list.getByRole("status")).toHaveText("2 Artikel fehlen");

  await list.getByRole("checkbox", { name: "Garnelen · ASC NATUR · GARNELEN ASC NATUR" }).uncheck();
  const review = page.waitForRequest(`**/receipts/captures/${captureId}/review`);
  await list.getByRole("button", { name: "1 hinzufügen" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Trotzdem 1 hinzufügen" }).click();

  const sent = await review;
  expect(sent.method()).toBe("PUT");
  expect(sent.postDataJSON().lines).toMatchObject([
    { name: "GARNELEN ASC NATUR", outcome: "unchecked", read_units: 2 },
    { name: "BIO LACHS 200G", outcome: "added" },
    { name: "XQZJ VWKY", outcome: "no_food" },
  ]);
});

test("the screenshots of an EDEKA receipt go up together and open as one list that names what is missing", async ({
  page,
}) => {
  await openAdd(page);
  const uploads = await answerPhotos(page, {
    store: "edeka",
    items: [unknown("RAPPS SCHORLE 1L"), unknown("HERZ.MANDARINEN")],
    missing: { type: "amount_missing", cents: 129 },
  });

  await openGallery(
    page,
    ...[1, 2, 3, 4, 5].map((n) =>
      readFileSync(
        new URL(`../../backend/tests/receipts/corpus/edeka-c/${n}.jpg`, import.meta.url),
      ),
    ),
  );

  const list = page.getByRole("region", { name: "Kassenbon" });
  await expect(list.getByText("2 Zeilen", { exact: true })).toBeVisible();
  await expect(list.getByRole("status")).toHaveText(/^Fehlt1,29\s€$/);
  const [together, ...more] = uploads;
  expect(more).toEqual([]);
  if (!together) throw new Error("no upload");
  // Only the last screenshot is short, so this also sees them go up in order.
  const heights = (await uploadedImageSizes(page, together)).map(({ height }) => height);
  expect(heights).toEqual([2000, 2000, 2000, 2000, 735]);
  if (process.env.EDEKA_SCREENSHOT) {
    await page.waitForTimeout(400);
    await page.screenshot({ path: process.env.EDEKA_SCREENSHOT });
  }
});

test("two brand flavours on one receipt share a single new food", async ({ page }) => {
  await openAdd(page);
  await upload(
    page,
    "ebon.pdf",
    receiptPdf("CRAZY WOLF ORANGE   1,29 B", "CRAZY WOLF ZITRONE  1,29 B"),
  );

  const list = page.getByRole("region", { name: "Kassenbon" });
  await list.getByRole("button", { name: /Crazy Wolf · ORANGE.*anlegen/ }).click();
  await list.getByRole("button", { name: /Crazy Wolf · ZITRONE.*verwenden/ }).click();
  await list.getByRole("button", { name: "2 hinzufügen" }).click();

  await expect(page.getByText("2 Teile dazu")).toBeVisible();
  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  await expect(page.getByRole("link", { name: /^Crazy Wolf · ORANGE/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Crazy Wolf · ZITRONE/ })).toBeVisible();
});

test("a scanned receipt photo can be saved for later and reviewed from waiting receipts", async ({
  page,
}) => {
  await openAdd(page);

  await openGallery(page, ALDI_PHOTO);

  const scanner = page.getByRole("dialog", { name: "Kassenbon fotografieren" });
  await expect(scanner.getByRole("heading", { name: "Ecken prüfen" })).toBeVisible();
  await expect(
    scanner.getByText("Unterwegs? „Später prüfen“ sichert den Bon für zuhause."),
  ).toBeVisible();
  await scanner.getByRole("button", { name: "Später prüfen" }).click();

  await expect(scanner).toBeHidden();
  await expect(page.getByText("Kassenbon für später gespeichert")).toBeVisible({ timeout: 30_000 });

  const waiting = page.getByRole("region", { name: "Kassenbons zum Ansehen" });
  await expect(waiting.getByText("Aldi-Kassenbon")).toBeVisible();
  await waiting.getByRole("button", { name: "Ansehen" }).click();

  const list = page.getByRole("region", { name: "Kassenbon", exact: true });
  await expect(list.getByText("33 Zeilen")).toBeVisible();
  await list.getByRole("button", { name: /\d+ hinzufügen/ }).click();
  const skip = page.getByRole("dialog", { name: /ohne Lebensmittel/ });
  if (await skip.isVisible()) {
    await skip.getByRole("button", { name: /Trotzdem \d+ hinzufügen/ }).click();
  }

  await expect(list).toBeHidden();
  await expect(waiting).toBeHidden();
  await expect(page.getByText(/\d+ Teile dazu/)).toBeVisible();
  await expect(page.getByRole("link", { name: "Auspacken oder scannen" })).toBeVisible();
});

test("a read receipt survives a reload and is added once from the waiting receipts", async ({
  page,
}) => {
  await openAdd(page);
  await upload(page, "ebon.pdf", MILK_AND_CREAM);
  const list = page.getByRole("region", { name: "Kassenbon", exact: true });
  await expect(list.getByText("2 Zeilen")).toBeVisible();
  const addUrl = new URL(page.url());
  const householdId = addUrl.pathname.split("/")[2];

  // The phone closes the app, or the member reloads, before adding anything.
  await page.reload();
  await expect(list).toBeHidden();
  const waiting = page.getByRole("region", { name: "Kassenbons zum Ansehen" });
  await expect(waiting.getByText("REWE-Kassenbon")).toBeVisible();
  await waiting.getByRole("button", { name: "Ansehen" }).click();

  await expect(list.getByText("2 Zeilen")).toBeVisible();
  await list.getByRole("button", { name: "2 hinzufügen" }).click();
  await expect(list).toBeHidden();
  await expect(page.getByText("2 Teile dazu")).toBeVisible();
  await expect
    .poll(async () =>
      (await page.request.get(`/api/households/${householdId}/receipts/waiting`)).json(),
    )
    .toEqual([]);
  await page.goto(addUrl.pathname);
  await expect(page.getByLabel("Kassenbon einlesen")).toBeEnabled();
  await expect(waiting).toBeHidden();
  // Milk and cream once each, though the receipt was read, reloaded and opened again.
  const stock = await page.request.get(`/api/households/${householdId}/stock`);
  expect((await stock.json()).lots.map((lot: { units: number }) => lot.units)).toEqual([1, 1]);
});

test("leaving the page during a review asks once and then leaves", async ({ page }) => {
  const householdId = await openAdd(page);
  await upload(page, "ebon.pdf", MILK_AND_CREAM);
  const list = page.getByRole("region", { name: "Kassenbon", exact: true });
  await expect(list.getByText("2 Zeilen")).toBeVisible();

  // No link shows during a review, so navigate as the app itself would.
  await page.evaluate((to) => {
    const { __TSR_ROUTER__: router } = window as unknown as {
      __TSR_ROUTER__: { navigate: (options: { to: string }) => void };
    };
    router.navigate({ to });
  }, `/h/${householdId}`);
  const leave = page.getByRole("dialog", { name: "Kassenbon schließen?" });
  await leave.getByRole("button", { name: "Später prüfen" }).click();

  await expect(page.getByRole("link", { name: "Auspacken oder scannen" })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/h/${householdId}/?$`));
});

test("a receipt someone else threw away meanwhile adds nothing and says why", async ({ page }) => {
  const householdId = await openAdd(page);
  await upload(page, "ebon.pdf", MILK_AND_CREAM);
  const list = page.getByRole("region", { name: "Kassenbon", exact: true });
  await expect(list.getByText("2 Zeilen")).toBeVisible();
  const thrownAway = await page.evaluate(async (waiting) => {
    const [receipt] = await (await fetch(waiting)).json();
    return (await fetch(`${waiting}/${receipt.id}`, { method: "DELETE" })).status;
  }, `/api/households/${householdId}/receipts/waiting`);
  expect(thrownAway).toBe(204);

  await list.getByRole("button", { name: "2 hinzufügen" }).click();

  await expect(page.getByRole("alert")).toContainText("Dieser Kassenbon wartet nicht mehr");
  const stock = await page.request.get(`/api/households/${householdId}/stock`);
  expect((await stock.json()).lots).toEqual([]);
});

test("Später prüfen closes the review, and the same file again opens the same receipt", async ({
  page,
}) => {
  await openAdd(page);

  await upload(page, "ebon.pdf", MILK_AND_CREAM);
  const list = page.getByRole("region", { name: "Kassenbon", exact: true });
  await expect(list.getByText("2 Zeilen")).toBeVisible();
  await expect(
    list.getByText(
      "Speis hat den Bon schon gespeichert. Unterwegs? Mit „Später prüfen“ wartet er zuhause unter „Kassenbons zum Ansehen“.",
    ),
  ).toBeVisible();
  await list.getByRole("button", { name: "Später prüfen" }).click();
  await expect(list).toBeHidden();
  await expect(page.getByText("Kassenbon für später gespeichert")).toBeVisible();
  const waiting = page.getByRole("region", { name: "Kassenbons zum Ansehen" });
  await expect(waiting.getByText("1 Kassenbon wartet")).toBeVisible();

  // Uploading the same file again opens the receipt that waits, instead of a second one.
  await upload(page, "ebon.pdf", MILK_AND_CREAM);
  await expect(list.getByText("2 Zeilen")).toBeVisible();
  await list.getByRole("button", { name: "Kassenbon schließen" }).click();
  const leave = page.getByRole("dialog", { name: "Kassenbon schließen?" });
  await expect(leave).not.toContainText("nicht gespeichert");
  await leave.getByRole("button", { name: "Später prüfen" }).click();
  await expect(leave).toBeHidden();
  await expect(list).toBeHidden();
  await expect(waiting.getByText("1 Kassenbon wartet")).toBeVisible();

  // With a change made here, Später prüfen first says the change is not kept.
  await waiting.getByRole("button", { name: "Ansehen" }).click();
  await list.getByRole("checkbox", { name: /^Sahne/ }).uncheck();
  await list.getByRole("button", { name: "Später prüfen" }).click();
  await expect(leave).toContainText("Was du hier geändert hast, wird nicht gespeichert.");
  await leave.getByRole("button", { name: "Weiter prüfen" }).click();
  await list.getByRole("checkbox", { name: /^Sahne/ }).check();
  await list.getByRole("button", { name: "2 hinzufügen" }).click();
  await expect(list).toBeHidden();
  await expect(page.getByText("2 Teile dazu")).toBeVisible();

  // Undoing the add puts the receipt back to wait.
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(
    page.getByRole("region", { name: "Kassenbons zum Ansehen" }).getByText("1 Kassenbon wartet"),
  ).toBeVisible();
});

test("receipt matches keep the printed line and can be changed before saving", async ({ page }) => {
  await openAdd(page);
  await upload(page, "ebon.pdf", receiptPdf("TOM.MARK 200G       1,00 B"));
  const list = page.getByRole("region", { name: "Kassenbon" });
  await list.getByRole("button", { name: /^Lebensmittel ändern: / }).click();
  const picker = page.getByRole("dialog");
  await expect(picker.getByRole("searchbox")).toHaveValue("TOM.MARK");
  await expect(picker.getByText(/TOM.MARK 200G/)).toBeVisible();
  await expect(picker.getByText("Fein passierte Tomaten")).toBeVisible();
  await expect(picker.getByRole("button", { name: /Tomatenmark.*Tube.*Passend/ })).toBeVisible();
  await picker.getByRole("searchbox").press("Enter");
  await expect(picker).toBeHidden();
  await list.getByRole("button", { name: /^Lebensmittel ändern: Tomatenmark/ }).click();
  await picker.getByRole("searchbox").fill("Passata");
  await picker.getByRole("button", { name: /Passata.*Passend/ }).click();
  await expect(list.getByRole("checkbox", { name: /^Passata/ })).toBeChecked();
});
