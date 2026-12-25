import { expect, type Page, test } from "@playwright/test";
import { foodId, fridge, openAdd, receiptPdf, sendCommands, settledShot, signIn } from "./support";

function upload(page: Page, ...lines: string[]) {
  return page.getByLabel("Kassenbon einlesen").setInputFiles({
    name: "ebon.pdf",
    mimeType: "application/pdf",
    buffer: receiptPdf(...lines),
  });
}

test("a household's first receipt gets one recap on Home that asks for nothing", async ({
  page,
}) => {
  const householdId = await openAdd(page);
  await upload(page, "H-MILCH MINUS L     3,78 B", "     2 Stk x    1,89", "SCHLAGSAHNE  0,99 B");
  const list = page.getByRole("region", { name: "Kassenbon" });
  await list.getByRole("button", { name: "3 hinzufügen" }).click();

  await expect(page).toHaveURL(`/h/${householdId}`);
  const recap = page.getByRole("region", { name: "Dein erster Bon ist drin" });
  await expect(recap.getByText("3 Teile sind jetzt im Vorrat.")).toBeVisible();
  await expect(recap.getByRole("listitem")).toHaveText(["Vorratskammer2", "Kühlschrank1"]);
  await expect(recap.getByText(/^Zuerst dran: Sahne · SCHLAGSAHNE, /)).toBeVisible();
  await expect(page.getByRole("button", { name: "Rückgängig" })).toBeVisible();

  // Nothing has to be closed: the next tap goes where it points, and the recap is gone after.
  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  await expect(page).toHaveURL(`/h/${householdId}/inventory`);
  await page.getByRole("link", { name: "Zuhause", exact: true }).click();
  await expect(page).toHaveURL(`/h/${householdId}`);
  await expect(
    page.getByRole("link", { name: /^Nächstes Datum Sahne · SCHLAGSAHNE ~ \d{1,2}\. \S+$/ }),
  ).toBeVisible();
  await expect(recap).toBeHidden();

  // Every later receipt stays as it was.
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await upload(page, "BIO EIER 10ER       2,99 B");
  await expect(list.getByRole("checkbox", { name: /^Eier/ })).toBeChecked();
  await expect(list.getByRole("region", { name: "So geht’s" })).toBeHidden();
  await list.getByRole("button", { name: "1 hinzufügen" }).click();
  await expect(page.getByText("1 Teil dazu")).toBeVisible();
  await expect(recap).toBeHidden();
});

test("taking a first receipt back takes its recap along, and the next receipt is the first again", async ({
  page,
}) => {
  await openAdd(page);
  await upload(page, "SCHLAGSAHNE  0,99 B");
  const list = page.getByRole("region", { name: "Kassenbon" });
  await list.getByRole("button", { name: "1 hinzufügen" }).click();
  const recap = page.getByRole("region", { name: "Dein erster Bon ist drin" });
  await expect(recap).toBeVisible();

  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(recap).toBeHidden();

  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await upload(page, "BIO EIER 10ER       2,99 B");
  await list.getByRole("button", { name: "1 hinzufügen" }).click();
  await expect(recap.getByText("1 Teil ist jetzt im Vorrat.")).toBeVisible();

  await recap.getByRole("button", { name: "Hinweis schließen" }).click();
  await expect(recap).toBeHidden();
});

const RECEIPT = ["H-MILCH MINUS L     1,89 B", "SCHLAGSAHNE         0,99 B", "XQZJ VWKY  1,00 B"];

test("a new household's first receipt says what to do and counts it down", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openAdd(page);
  await upload(page, ...RECEIPT);
  const list = page.getByRole("region", { name: "Kassenbon" });
  const steps = list.getByRole("region", { name: "So geht’s" });
  await expect(steps).toHaveText("So geht’sSchritt 1 von 3");
  await settledShot(page, "first-receipt-folded");
  await steps.getByRole("button", { name: "So geht’s" }).click();
  await expect(steps.getByRole("listitem")).toHaveText([
    /^1Lebensmittel zuordnen1 offenTipp bei jeder offenen Zeile/,
    "2Vorschläge prüfen2 geraten",
    "3Zum Vorrat hinzufügen2 Teile",
  ]);
  await settledShot(page, "first-receipt-open");

  await list.getByRole("button", { name: "Kein Lebensmittel", exact: true }).click();
  await expect(steps.getByRole("listitem")).toHaveText([
    "Lebensmittel zuordnenErledigt",
    /^2Vorschläge prüfen2 geratenLies die ganze Zeile/,
    "3Zum Vorrat hinzufügen2 Teile",
  ]);
  for (const [printed, food] of [
    ["H-MILCH MINUS L", "H-Milch"],
    ["SCHLAGSAHNE", "Sahne"],
  ] as const) {
    await list
      .getByRole("button", { name: new RegExp(`^Lebensmittel ändern: .*${printed}$`) })
      .click();
    const other = page.getByRole("dialog", { name: "Anderes Lebensmittel wählen" });
    await other.getByRole("searchbox").fill(food);
    await other
      .getByRole("button", { name: new RegExp(`^${food} `) })
      .first()
      .click();
    await expect(other).toBeHidden();
  }
  await expect(steps.getByRole("listitem")).toHaveText([
    "Lebensmittel zuordnenErledigt",
    "Vorschläge prüfenErledigt",
    /^3Zum Vorrat hinzufügen2 TeileWähl die Artikel aus/,
  ]);
  await settledShot(page, "first-receipt-done");

  // With nothing selected the button adds nothing, and the last step says so instead of "tap Add".
  for (const box of await list.getByRole("checkbox").all()) await box.uncheck();
  await expect(list.getByRole("button", { name: "Nichts ausgewählt" })).toBeDisabled();
  await expect(steps.getByRole("listitem").last()).toHaveText(
    "3Zum Vorrat hinzufügen0 TeileHier ist nichts für den Vorrat ausgewählt.",
  );
});

test("the closed steps stay closed, and the first receipt still gets its recap", async ({
  page,
}) => {
  await openAdd(page);
  await upload(page, ...RECEIPT);
  const list = page.getByRole("region", { name: "Kassenbon" });
  const steps = list.getByRole("region", { name: "So geht’s" });
  await steps.getByRole("button", { name: "So geht’s" }).click();
  await steps.getByRole("button", { name: "Anleitung schließen" }).click();
  await expect(steps).toBeHidden();
  await expect(list.getByText(/^1 Zeile kennt Speis noch nicht\./)).toBeVisible();

  await page.reload();
  await page.getByRole("button", { name: "Ansehen" }).click();
  await expect(list.getByText(/^1 Zeile kennt Speis noch nicht\./)).toBeVisible();
  await expect(steps).toBeHidden();

  await list.getByRole("button", { name: "Kein Lebensmittel", exact: true }).click();
  await list.getByRole("button", { name: "2 hinzufügen" }).click();
  await expect(page.getByRole("region", { name: "Dein erster Bon ist drin" })).toBeVisible();
});

test("a first receipt added next to a full basket is the last one with the steps", async ({
  page,
}) => {
  const householdId = await signIn(page);
  await sendCommands(page, householdId, [
    { type: "shopping_add", food_id: await foodId(page, householdId, "Zwiebeln") },
  ]);
  await page.getByRole("link", { name: "Einkaufen", exact: true }).click();
  await page.getByRole("checkbox", { name: "Zwiebeln", exact: true }).check();
  await page.getByRole("link", { name: "Zuhause", exact: true }).click();
  await page.getByRole("link", { name: /im Korb.*Jetzt auspacken/ }).click();
  await expect(page.getByRole("button", { name: "1 Teil in den Vorrat" })).toBeVisible();

  // Taking a receipt back puts it on the list of receipts to look at, which is a region too.
  const list = page.getByRole("region", { name: "Kassenbon", exact: true });
  const steps = list.getByRole("region", { name: "So geht’s" });
  await upload(page, "SCHLAGSAHNE         0,99 B");
  await expect(steps).toBeVisible();
  await list.getByRole("button", { name: "1 hinzufügen" }).click();
  await expect(list).toBeHidden();

  // Taking that receipt back makes the next one the first again.
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await upload(page, "BIO EIER 10ER       2,99 B");
  await expect(steps).toBeVisible();
  await list.getByRole("button", { name: "1 hinzufügen" }).click();
  await expect(list).toBeHidden();

  await upload(page, "H-MILCH MINUS L     1,89 B");
  await expect(list.getByRole("button", { name: "1 hinzufügen" })).toBeVisible();
  await expect(steps).toBeHidden();
});

test("a household with 50 items behind it reviews a receipt without the steps", async ({
  page,
}) => {
  const householdId = await openAdd(page);
  const milk = {
    type: "add",
    food_id: await foodId(page, householdId, "Milch"),
    location_id: await fridge(page, householdId),
    expires_on: null,
    date_kind: "best_before",
    units: 1,
  };
  await sendCommands(
    page,
    householdId,
    Array.from({ length: 50 }, () => milk),
  );
  await page.reload();
  await upload(page, ...RECEIPT);
  const list = page.getByRole("region", { name: "Kassenbon" });
  await expect(list.getByText(/^1 Zeile kennt Speis noch nicht\./)).toBeVisible();
  await expect(list.getByRole("region", { name: "So geht’s" })).toBeHidden();
});
