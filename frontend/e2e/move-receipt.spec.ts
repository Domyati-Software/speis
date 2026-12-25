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

test("an item added by hand moves with its receipt, which waits there with it", async ({
  page,
}) => {
  const { source, destination } = await homes(page);
  const parked = await page.request.post(`/api/households/${source}/receipts/waiting`, {
    headers: { Origin: new URL(page.url()).origin },
    data: {
      store: "aldi",
      lines: [{ name: "MILCH", text: "MILCH", units: 1 }],
      missing: { type: "items_missing", count: 2 },
    },
  });
  expect(parked.ok()).toBeTruthy();
  await page.goto(`/h/${source}/add`);
  const waiting = page.getByRole("region", { name: "Kassenbons zum Ansehen" });
  await waiting.getByRole("button", { name: "Ansehen" }).click();
  const list = page.getByRole("region", { name: "Kassenbon", exact: true });
  await expect(list.getByText("2 Artikel fehlen", { exact: true })).toBeVisible();
  // It waits without a photo, so there is none to look at.
  await expect(list.getByRole("button", { name: "Foto", exact: true })).toHaveCount(0);
  await expect(list.getByRole("button", { name: "Bon-Foto prüfen" })).toHaveCount(0);
  await list.getByRole("button", { name: "Fehlenden Artikel hinzufügen" }).click();
  const search = page.getByRole("dialog", { name: "Fehlenden Artikel hinzufügen" });
  await search
    .getByRole("button", { name: /^Butter/ })
    .first()
    .click();
  const butter = list.getByRole("checkbox", { name: "Butter · Von Hand hinzugefügt" });
  await expect(butter).toBeChecked();

  await list.getByRole("button", { name: /Verschieben/ }).click();
  await choose(page);
  await expect(page).toHaveURL(new RegExp(`/h/${destination}/add$`));
  await expect(butter).toBeChecked();
  await page.reload();
  await waiting.getByRole("button", { name: "Ansehen" }).click();
  await expect(butter).toBeChecked();
  await expect(list.getByText("1 Artikel fehlt", { exact: true })).toBeVisible();
  await expect(list.getByText("1 Zeile", { exact: true })).toBeVisible();
  await list.getByRole("button", { name: "2 hinzufügen" }).click();
  const incomplete = page.getByRole("dialog", { name: "Kassenbon unvollständig" });
  await incomplete.getByRole("button", { name: "Trotzdem 2 hinzufügen" }).click();
  await expect(list).toBeHidden();
  await expect(page.getByText("2 Teile dazu")).toBeVisible();
});

test("a review does not move once somebody else added an item to its receipt", async ({ page }) => {
  const { source, destination } = await homes(page);
  const path = (id: string) => `/api/households/${id}/receipts/waiting`;
  const post = async (url: string, data: object) => {
    const headers = { Origin: new URL(page.url()).origin };
    const response = await page.request.post(url, { headers, data });
    expect(response.ok()).toBeTruthy();
    return response.json();
  };
  const milk = { name: "MILCH", text: "MILCH", units: 1 };
  const { id } = await post(path(source), {
    store: "aldi",
    lines: [milk],
    missing: { type: "items_missing", count: 2 },
  });
  await page.goto(`/h/${source}/add`);
  const waiting = page.getByRole("region", { name: "Kassenbons zum Ansehen" });
  await waiting.getByRole("button", { name: "Ansehen" }).click();
  const list = page.getByRole("region", { name: "Kassenbon", exact: true });
  await expect(list.getByRole("checkbox")).toHaveCount(1);

  await post(`${path(source)}/${id}/move`, {
    destination_id: destination,
    lines: [milk, { name: "Butter", text: null, units: 1, manual: true }],
    opened_by_hand: [],
  });
  await post(`${path(destination)}/${id}/move`, { destination_id: source });

  await list.getByRole("button", { name: /Verschieben/ }).click();
  const dialog = page.getByRole("dialog", { name: "In welchen Haushalt verschieben?" });
  await dialog.getByRole("button", { name: "Ferienhaus" }).click();
  await expect(
    page.getByText("Dieser Bon wurde inzwischen geändert. Schließ ihn und öffne ihn neu."),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Schließen" }).click();
  await list.getByRole("button", { name: "Später prüfen" }).click();
  await waiting.getByRole("button", { name: "Ansehen" }).click();
  await expect(list.getByText("Butter")).toBeVisible();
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
  await list.getByRole("button", { name: "So geht’s" }).click();
  await expect(
    list.getByRole("listitem").filter({ hasText: "Lebensmittel zuordnen" }),
  ).toContainText("1 offen");
  await expect(list.getByText("1 Artikel muss in diesem Haushalt geprüft werden.")).toBeVisible();
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(list.getByRole("checkbox", { name: /Bio Feldsalat/ })).toBeChecked();
  await list.getByRole("button", { name: "1 hinzufügen" }).click();
  await expect(page.getByText("1 Teil dazu")).toBeVisible();
});
