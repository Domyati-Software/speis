import { expect, type Page, test } from "@playwright/test";
import { receiptPdf, signIn } from "./support";

const HAM_SALT = receiptPdf("MEERSALZSCHINKEN    2,49 B");

async function readReceipt(page: Page, householdId: string) {
  await page.goto(`/h/${householdId}/add`);
  await page.getByLabel("eBon einlesen (PDF)").setInputFiles({
    name: "ebon.pdf",
    mimeType: "application/pdf",
    buffer: HAM_SALT,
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
  await page.getByRole("button", { name: "Nicht das?", exact: true }).click();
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
  await page.getByRole("button", { name: "Fertig ausgepackt" }).click();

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
  const milkPdf = receiptPdf("BIO LEICHTMILCH     1,29 B");

  const uploadMilk = async () => {
    await page.goto(`/h/${householdId}/add`);
    await page.getByLabel("eBon einlesen (PDF)").setInputFiles({
      name: "ebon.pdf",
      mimeType: "application/pdf",
      buffer: milkPdf,
    });
    return page.getByRole("region", { name: "Kassenbon" });
  };

  let list = await uploadMilk();
  await list.getByRole("button", { name: "1 hinzufügen" }).click();
  await page.getByRole("button", { name: "Fertig ausgepackt" }).click();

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

  list = await uploadMilk();
  await expect(
    list.getByRole("checkbox", { name: "Milch · 0,9 % · BIO LEICHTMILCH" }),
  ).toBeChecked();
});
