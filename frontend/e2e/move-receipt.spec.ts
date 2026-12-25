import { expect, type Page, test } from "@playwright/test";
import { pickCategory, receiptPdf, signIn } from "./support";

test("single-household members see no move action on a waiting receipt or its review", async ({
  page,
}) => {
  const id = await signIn(page);
  await page.goto(`/h/${id}/add`);
  await upload(page);
  const review = page.getByRole("region", { name: "Kassenbon", exact: true });
  await expect(review.getByText("2 Zeilen")).toBeVisible();
  await expect(review.getByRole("button", { name: /Verschieben/ })).toHaveCount(0);
  await review.getByRole("button", { name: "Später prüfen" }).click();
  const queue = page.getByRole("region", { name: "Kassenbons zum Ansehen" });
  await expect(queue.getByText("REWE-Kassenbon")).toBeVisible();
  await expect(queue.getByRole("button", { name: /Verschieben/ })).toHaveCount(0);
});

async function upload(page: Page) {
  await page.getByLabel("Kassenbon einlesen").setInputFiles({
    name: "receipt.pdf",
    mimeType: "application/pdf",
    buffer: receiptPdf("H-MILCH MINUS L     1,89 B", "SCHLAGSAHNE         0,99 B"),
  });
}

async function homes(page: Page) {
  const source = await signIn(page);
  const response = await page.request.post("/api/households", {
    data: { name: "Ferienhaus" },
    headers: { Origin: new URL(page.url()).origin },
  });
  expect(response.ok()).toBeTruthy();
  const destination = (await response.json()).id;
  return { source, destination };
}

async function choose(page: Page) {
  const dialog = page.getByRole("dialog", { name: "In welchen Haushalt verschieben?" });
  await dialog.getByRole("button", { name: "Ferienhaus" }).click();
  await expect(page.getByText("Bon nach „Ferienhaus“ verschoben")).toBeVisible();
}

test("move a waiting receipt and undo, then continue review in another household", async ({
  page,
}) => {
  const { source, destination } = await homes(page);
  const path = (id: string) => `/api/households/${id}/receipts/waiting`;
  const parked = await page.request.post(path(source), {
    headers: { Origin: new URL(page.url()).origin },
    data: { store: "rewe", lines: [{ name: "MILCH", text: "MILCH", units: 2 }] },
  });
  expect(parked.ok()).toBeTruthy();
  const summary = await parked.json();
  await page.goto(`/h/${source}/add`);
  const waiting = page.getByRole("region", { name: "Kassenbons zum Ansehen" });
  await waiting.getByRole("button", { name: "Verschieben" }).click();
  await choose(page);
  await expect(waiting).toBeHidden();
  expect(await (await page.request.get(path(destination))).json()).toEqual([summary]);
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await waiting.getByRole("button", { name: "Ansehen" }).click();
  const list = page.getByRole("region", { name: "Kassenbon", exact: true });
  const milk = list.getByRole("checkbox");
  await milk.uncheck();
  await list.getByRole("button", { name: /Verschieben/ }).click();
  await choose(page);
  await expect(page).toHaveURL(new RegExp(`/h/${destination}/add$`));
  await expect(list.getByText("Ferienhaus")).toBeVisible();
  await expect(milk).not.toBeChecked();
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(page).toHaveURL(new RegExp(`/h/${source}/add$`));
  await expect(list).toBeVisible();
  await expect(milk).not.toBeChecked();
  expect(await (await page.request.get(path(destination))).json()).toEqual([]);
  expect(await (await page.request.get(path(source))).json()).toEqual([summary]);
});

test("a fresh PDF can go straight to another household during review", async ({ page }) => {
  const { source, destination } = await homes(page);
  await page.goto(`/h/${source}/add`);
  await upload(page);
  const list = page.getByRole("region", { name: "Kassenbon", exact: true });
  await list.getByRole("button", { name: /^H-Milch/ }).click();
  const form = page.getByRole("dialog", { name: "H-MILCH MINUS L" });
  await form.getByRole("button", { name: "Eins mehr" }).click();
  await form.getByRole("button", { name: "Fertig" }).click();
  const cream = list.getByRole("checkbox", { name: /^Sahne/ });
  await cream.uncheck();
  await list.getByRole("button", { name: /Verschieben/ }).click();
  await choose(page);
  await expect(page).toHaveURL(new RegExp(`/h/${destination}/add$`));
  await expect(list.getByText("2 Zeilen")).toBeVisible();
  await expect(cream).not.toBeChecked();
  await expect(list.getByRole("button", { name: /^×2 H-Milch/ })).toBeVisible();
  await page.reload();
  await page
    .getByRole("region", { name: "Kassenbons zum Ansehen" })
    .getByRole("button", { name: "Ansehen" })
    .click();
  await expect(cream).not.toBeChecked();
  await expect(list.getByRole("button", { name: /^×2 H-Milch/ })).toBeVisible();
  await list.getByRole("button", { name: "2 hinzufügen" }).click();
  await expect(list).toBeHidden();
  await expect
    .poll(async () =>
      (await page.request.get(`/api/households/${destination}/receipts/waiting`)).json(),
    )
    .toEqual([]);
});

test("a pending custom food needs a destination choice, and undo restores the original creation", async ({
  page,
}) => {
  const { source } = await homes(page);
  await page.goto(`/h/${source}/add`);
  await page.getByLabel("Kassenbon einlesen").setInputFiles({
    name: "receipt.pdf",
    mimeType: "application/pdf",
    buffer: receiptPdf("XQZJ VWKY           1,00 B"),
  });
  const list = page.getByRole("region", { name: "Kassenbon", exact: true });
  await list.getByRole("button", { name: /^XQZJ VWKY/ }).click();
  const picker = page.getByRole("dialog", { name: "Welches Lebensmittel ist das?" });
  await picker.getByRole("searchbox").fill("XQZJ VWKY");
  await picker.getByRole("button", { name: "„XQZJ VWKY“ als neues Lebensmittel" }).click();
  const product = page.getByRole("region", { name: "Neues Produkt" });
  await product.getByLabel("Name").fill("Bio Feldsalat");
  await pickCategory(page, product, "Gemüse");
  await product.getByRole("button", { name: "Für Bon verwenden" }).click();
  await list.getByRole("button", { name: /Verschieben/ }).click();
  await choose(page);
  // The other household is new, so its steps show. They do not say why the food is missing.
  await expect(
    list.getByRole("listitem").filter({ hasText: "Lebensmittel zuordnen" }),
  ).toContainText("1 offen");
  await expect(list.getByText("1 Artikel muss in diesem Haushalt geprüft werden.")).toBeVisible();
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(list.getByRole("checkbox", { name: /Bio Feldsalat/ })).toBeChecked();
  await list.getByRole("button", { name: "1 hinzufügen" }).click();
  await expect(page.getByText("1 Teil dazu")).toBeVisible();
});
