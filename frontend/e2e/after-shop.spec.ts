import { expect, type Page, test } from "@playwright/test";
import { daysAgo, foodId, fridge, receiptPdf, sendCommands, signIn } from "./support";

const CREAM = receiptPdf("SCHLAGSAHNE         0,99 B");

/** Cream opened last week, and a milk nobody has looked at for three weeks. */
async function lastWeeksFridge(page: Page, householdId: string) {
  const location_id = await fridge(page, householdId);
  const cream = {
    food_id: await foodId(page, householdId, "Sahne"),
    location_id,
    expires_on: null,
  };
  const milk = { ...cream, food_id: await foodId(page, householdId, "Milch") };
  await sendCommands(page, householdId, [
    { type: "add", occurred_at: daysAgo(6), ...cream, date_kind: "best_before", units: 1 },
    { type: "open", occurred_at: daysAgo(5), lot: cream },
    { type: "add", occurred_at: daysAgo(20), ...milk, date_kind: "best_before", units: 1 },
  ]);
}

/** A browser that receives this person's pushes, as far as the server knows. */
async function phoneSignedUp(page: Page) {
  const response = await page.request.put("/api/me/push-subscriptions", {
    headers: { origin: new URL(page.url()).origin },
    data: {
      endpoint: `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`,
      keys: { p256dh: "p", auth: "a" },
    },
  });
  expect(response.ok()).toBe(true);
  await page.reload();
}

async function addReceipt(page: Page) {
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await page.getByLabel("Kassenbon einlesen").setInputFiles({
    name: "ebon.pdf",
    mimeType: "application/pdf",
    buffer: CREAM,
  });
  await page
    .getByRole("region", { name: "Kassenbon" })
    .getByRole("button", { name: "1 hinzufügen" })
    .click();
}

const card = (page: Page) => page.getByRole("region", { name: "Nach dem Einkauf" });

test("after a receipt, the card asks about the old cream and books a check reminder", async ({
  page,
}) => {
  const householdId = await signIn(page);
  await lastWeeksFridge(page, householdId);
  await phoneSignedUp(page);
  await addReceipt(page);

  const question = card(page).getByRole("group", {
    name: /^Noch Sahne vom .+ da\? War schon offen\.$/,
  });
  await expect(question).toBeVisible();
  await expect(card(page).getByText("1 Sache ist vielleicht schon weg.")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("after-shop-de.png") });

  await question.getByRole("button", { name: "Aufgebraucht" }).click();
  await expect(question).toBeHidden();

  await card(page).getByRole("button", { name: "In 1 Std. erinnern" }).click();
  await expect(
    card(page).getByText(/^Check-Erinnerung um \d\d:\d\d$/),
  ).toBeVisible();
  await expect(card(page).getByRole("button", { name: "In 1 Std. erinnern" })).toBeHidden();
  await page.screenshot({ path: test.info().outputPath("after-shop-booked-de.png") });

  // The booking is the server's: it is still there after a reload, and can be cancelled.
  await page.reload();
  await card(page).getByRole("button", { name: "Absagen" }).click();
  await expect(card(page)).toBeHidden();
});

test("without a phone signed up, the card offers the check but no reminder", async ({ page }) => {
  const householdId = await signIn(page);
  await lastWeeksFridge(page, householdId);
  await addReceipt(page);

  await expect(card(page).getByRole("link", { name: "Jetzt prüfen" })).toBeVisible();
  await expect(card(page).getByRole("button", { name: "In 1 Std. erinnern" })).toBeHidden();

  await card(page).getByRole("button", { name: "Schließen" }).click();
  await expect(card(page)).toBeHidden();
});

test("a receipt with nothing to ask about shows no card", async ({ page }) => {
  await signIn(page);
  await addReceipt(page);

  await expect(page.getByText("1 Teil dazu")).toBeVisible();
  await expect(card(page)).toBeHidden();
});

test("undoing the receipt takes the card away", async ({ page }) => {
  const householdId = await signIn(page);
  await lastWeeksFridge(page, householdId);
  await addReceipt(page);
  await expect(card(page)).toBeVisible();

  await page.getByRole("button", { name: "Rückgängig" }).click();

  await expect(card(page)).toBeHidden();
});
