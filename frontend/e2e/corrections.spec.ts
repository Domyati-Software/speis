import { expect, type Page, test } from "@playwright/test";
import { receiptPdf, signIn } from "./support";

const HAM_SALT = receiptPdf("MEERSALZSCHINKEN    2,49 B");
const MILK_PDF = receiptPdf("BIO LEICHTMILCH     1,29 B");

async function readReceipt(page: Page, householdId: string, pdf: Buffer = HAM_SALT) {
  await page.goto(`/h/${householdId}/add`);
  await page.getByLabel("Kassenbon einlesen").setInputFiles({
    name: "ebon.pdf",
    mimeType: "application/pdf",
    buffer: pdf,
  });
  return page.getByRole("region", { name: "Kassenbon" });
}

test("a receipt line added as the wrong food is fixed from the lot, and Speis remembers the fix", async ({
  page,
}) => {
  const member = `Corrie ${crypto.randomUUID().slice(0, 6)}`;
  const householdId = await signIn(page, member);

  // Speis guesses ham, and the member mistakenly makes it salt.
  let list = await readReceipt(page, householdId);
  await list.getByRole("button", { name: /^Schinken · MEERSALZSCHINKEN/ }).click();
  await page.getByRole("button", { name: "Lebensmittel ändern", exact: true }).click();
  const other = page.getByRole("dialog", { name: "Anderes Lebensmittel wählen" });
  await other.getByRole("searchbox").fill("Salz");
  await other
    .getByRole("button", { name: /^Salz / })
    .first()
    .click();
  await page
    .getByRole("dialog", { name: "MEERSALZSCHINKEN" })
    .getByRole("button", { name: "Fertig" })
    .click();
  await expect(list.getByRole("checkbox", { name: /^Salz · MEERSALZSCHINKEN/ })).toBeChecked();
  await list.getByRole("button", { name: "1 hinzufügen" }).click();
  await expect(page.getByText("1 Teil dazu")).toBeVisible();

  // It is ham: a right click on the lot is the long press, and the sheet offers the fix.
  await page.goto(`/h/${householdId}/inventory`);
  await page.getByRole("link", { name: /^Salz/ }).click({ button: "right" });
  const sheet = page.getByRole("dialog", { name: /^Wohin mit Salz/ });
  await expect(sheet.getByText("Vom Bon bei REWE")).toBeVisible();
  await sheet.getByRole("button", { name: /^Nicht Salz\?/ }).click();
  const fix = page.getByRole("dialog", { name: "Was ist MEERSALZSCHINKEN?" });
  await fix.getByRole("searchbox").fill("Schinken");
  await fix
    .getByRole("button", { name: /^Schinken Wurst & Aufschnitt/ })
    .first()
    .click();
  await expect(page.getByText("MEERSALZSCHINKEN ist jetzt Schinken")).toBeVisible();
  await expect(page.getByRole("link", { name: /^Schinken/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Salz/ })).toBeHidden();

  // The next receipt with the line knows it is ham.
  list = await readReceipt(page, householdId);
  await expect(list.getByRole("checkbox", { name: /^Schinken · MEERSALZSCHINKEN/ })).toBeChecked();
  page.once("dialog", (dialog) => dialog.accept());
  await list.getByRole("button", { name: "Kassenbon schließen" }).click();

  // What Speis remembers lists the line, what it becomes, and who linked it.
  await page.goto(`/h/${householdId}/settings`);
  await page
    .getByRole("main")
    .getByRole("link", { name: /^Speis Intelligence/ })
    .click();
  await page.getByRole("link", { name: /^Küchenwissen ansehen/ }).click();
  const chosen = page.getByRole("region", { name: "Von euch gewählt" });
  const row = chosen.getByRole("button", { name: /^MEERSALZSCHINKEN/ });
  await expect(row).toContainText(`Schinken · REWE · ${member}, heute`);
  await expect(page.getByRole("region", { name: "Geraten, bitte prüfen" })).toBeHidden();
});

test("a receipt line's variant can be set in Speis Intelligence and is remembered on rescan", async ({
  page,
}) => {
  const member = `Simon ${crypto.randomUUID().slice(0, 6)}`;
  const householdId = await signIn(page, member);

  let list = await readReceipt(page, householdId, MILK_PDF);
  await list.getByRole("button", { name: "1 hinzufügen" }).click();
  await expect(page.getByText("1 Teil dazu")).toBeVisible();

  await page.goto(`/h/${householdId}/remembers`);
  await page.getByRole("button", { name: /^BIO LEICHTMILCH/ }).click();
  const sheet = page.getByRole("dialog", { name: "BIO LEICHTMILCH" });
  await sheet.getByRole("button", { name: "Sorte ändern" }).click();
  const variantDialog = page.getByRole("dialog", { name: "Welche Sorte ist Milch?" });
  await variantDialog.getByLabel("Sorte", { exact: true }).fill("0,9 %");
  await variantDialog.getByRole("button", { name: "Sorte speichern" }).click();

  const chosen = page.getByRole("region", { name: "Von euch gewählt" });
  const remembered = chosen.getByRole("button", { name: /^BIO LEICHTMILCH/ });
  await expect(remembered).toContainText(`Milch · 0,9 % · REWE · ${member}, heute`);

  list = await readReceipt(page, householdId, MILK_PDF);
  await expect(
    list.getByRole("checkbox", { name: "Milch · 0,9 % · BIO LEICHTMILCH" }),
  ).toBeChecked();
});

test("long receipt-line variants stay legible in LinkSheet and undo toast stays clear of sheet actions", async ({
  page,
}) => {
  const member = `Simon ${crypto.randomUUID().slice(0, 6)}`;
  const householdId = await signIn(page, member);
  const longVariant = "Bio Leichtmilch 0,9 % Fett";

  const list = await readReceipt(page, householdId, MILK_PDF);
  await list.getByRole("button", { name: "1 hinzufügen" }).click();
  await expect(page.getByText("1 Teil dazu")).toBeVisible();

  await page.goto(`/h/${householdId}/remembers`);
  await page.getByRole("button", { name: /^BIO LEICHTMILCH/ }).click();
  let sheet = page.getByRole("dialog", { name: "BIO LEICHTMILCH" });
  await expect(sheet.getByRole("button", { name: /^Sorte ändern/ })).toContainText(
    "BIO LEICHTMILCH",
  );
  await sheet.getByRole("button", { name: /^Sorte ändern/ }).click();

  const variantDialog = page.getByRole("dialog", { name: "Welche Sorte ist Milch?" });
  await variantDialog.getByLabel("Sorte", { exact: true }).fill(longVariant);
  await variantDialog.getByRole("button", { name: "Sorte speichern" }).click();

  // Reopen the sheet while the undo toast is visible: the toast sits above the sheet without
  // covering actions or overflowing horizontally.
  await page.getByRole("button", { name: /^BIO LEICHTMILCH/ }).click();
  sheet = page.getByRole("dialog", { name: "BIO LEICHTMILCH" });
  await expect(sheet).toContainText(`Milch · ${longVariant}`);
  await expect(sheet.getByRole("button", { name: /^Sorte ändern/ })).toContainText(longVariant);

  // The sync chip is a status too while the change is on its way.
  const toast = page
    .getByRole("status")
    .filter({ has: page.getByRole("button", { name: "Rückgängig" }) });
  await expect(toast).toContainText(`BIO LEICHTMILCH ist jetzt Milch · ${longVariant}`);
  const undoButton = toast.getByRole("button", { name: "Rückgängig" });
  const [toastBox, undoBox, sheetBox] = await Promise.all([
    toast.boundingBox(),
    undoButton.boundingBox(),
    sheet.boundingBox(),
  ]);
  expect(toastBox).not.toBeNull();
  expect(undoBox).not.toBeNull();
  expect(sheetBox).not.toBeNull();
  if (toastBox && undoBox && sheetBox) {
    expect(undoBox.x + undoBox.width).toBeLessThanOrEqual(toastBox.x + toastBox.width + 1);
    expect(toastBox.x + toastBox.width).toBeLessThanOrEqual(390);
    expect(toastBox.y + toastBox.height).toBeLessThanOrEqual(sheetBox.y + 1);
  }

  // Undoing while the sheet is open reverts the variant live.
  await undoButton.click();
  await expect(sheet.getByRole("button", { name: /^Sorte ändern/ })).toContainText(
    "BIO LEICHTMILCH",
  );
});
