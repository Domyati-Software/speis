import { expect, type Page, test } from "@playwright/test";
import {
  asGmail,
  day,
  daysAgo,
  foodId,
  fridge,
  receiptPdf,
  sendCommands,
  settledShot,
  signIn,
} from "./support";

/** A forwarded eBon mail as Cloudflare Email Routing hands it on: its results field first. */
function ebonMail(from: string, ...items: string[]): string {
  const domain = from.split("@")[1];
  const boundary = "speis-e2e";
  return [
    `Authentication-Results: mx.cloudflare.net; dkim=pass header.d=${domain}; dmarc=pass header.from=${domain}`,
    `From: ${from}`,
    "Subject: WG: Dein REWE eBon",
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Weitergeleitet.",
    `--${boundary}`,
    'Content-Type: application/pdf; name="eBon.pdf"',
    "Content-Transfer-Encoding: base64",
    'Content-Disposition: attachment; filename="eBon.pdf"',
    "",
    receiptPdf(...items).toString("base64"),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

/** Sends an eBon to the household's address the way the mail worker does, from the member's
 * own address unless `from` names another. */
async function forward(page: Page, householdId: string, ...items: string[]) {
  await forwardFrom(page, householdId, undefined, ...items);
}

async function forwardFrom(
  page: Page,
  householdId: string,
  from: string | undefined,
  ...items: string[]
) {
  const { email, address } = await page.evaluate(
    async ([id, from]) => {
      const me = await (await fetch("/api/me")).json();
      const mail = await (await fetch(`/api/households/${id}/receipt-address`)).json();
      return { email: (from ?? me.email) as string, address: mail.address as string };
    },
    [householdId, from] as const,
  );
  const response = await page.request.post("/api/inbound/receipts", {
    headers: {
      authorization: `Bearer ${process.env.EMAIL_INGEST_SECRET}`,
      "x-speis-to": address,
      "x-speis-from": email,
    },
    data: ebonMail(email, ...items),
  });
  expect(response.status()).toBe(204);
}

test("a failed forward offers recovery even with no waiting receipts", async ({ page }) => {
  const id = await signIn(page);
  await forward(page, id, "PFAND 0,25 EURO  0,25 B *");
  await page.goto(`/h/${id}/add`);
  const retry = page.getByRole("button", { name: "PDF oder Foto auswählen" });
  await expect(page.getByText(/Bon nicht lesbar/)).toBeVisible();
  const choose = async () => {
    const picker = page.waitForEvent("filechooser");
    await retry.click();
    return picker;
  };
  await (await choose()).setFiles({
    name: "broken.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("broken"),
  });
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(retry).toBeEnabled();
  await (await choose()).setFiles({
    name: "bon.pdf",
    mimeType: "application/pdf",
    buffer: receiptPdf("SCHLAGSAHNE   0,99 B"),
  });
  await expect(page.getByRole("button", { name: "1 hinzufügen" })).toBeVisible();
  await expect
    .poll(async () => (await page.request.get(`/api/households/${id}/receipts/failures`)).json())
    .toEqual([]);
});

test("a forwarded eBon waits on Eat soon until someone reviews it", async ({ page }) => {
  const householdId = await signIn(page);
  const card = page.getByRole("article", { name: "REWE-Kassenbon" });

  await forward(page, householdId, "H-MILCH MINUS L     1,89 B");
  await page.reload();
  await expect(card.getByText("heute angekommen · 1 Artikel")).toBeVisible();

  await forward(page, householdId, "H-MILCH MINUS L     1,89 B", "SCHLAGSAHNE    0,99 B");
  await page.reload();
  await expect(card).toHaveCount(2);
  await page.getByRole("button", { name: "2 Kassenbons warten Einklappen" }).click();
  await expect(card).toHaveCount(0);
  await page.reload();
  const expand = page.getByRole("button", { name: "2 Kassenbons warten Aufklappen" });
  await expect(expand).toBeVisible();
  await expect(card).toHaveCount(0);
  await expand.click();
  await expect(card).toHaveCount(2);
  await card.filter({ hasText: "1 Artikel" }).getByRole("button", { name: "Wegwerfen" }).click();
  await expect(card).toHaveCount(1);

  await card.getByRole("button", { name: "Ansehen" }).click();
  const list = page.getByRole("region", { name: "Kassenbon" });
  await expect(list.getByText("2 Zeilen")).toBeVisible();
  await list.getByRole("button", { name: "2 hinzufügen" }).click();

  await expect(page).toHaveURL(`/h/${householdId}`);
  await expect(page.getByText("2 Teile dazu")).toBeVisible();
  await expect(card).toHaveCount(0);
  // The discarded receipt stays on the server until its undo window closes.
  await expect
    .poll(async () =>
      (await page.request.get(`/api/households/${householdId}/receipts/waiting`)).json(),
    )
    .toEqual([]);
  await expect(card).toHaveCount(0);
  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  await expect(page.getByRole("link", { name: /^H-Milch · MINUS L/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Sahne · SCHLAGSAHNE/ })).toBeVisible();
});

test("Add links to the receipt address until an eBon arrives", async ({ page }) => {
  const householdId = await signIn(page);
  const setUp = page.getByRole("link", { name: /eBons per Mail bekommen/ });

  await page.goto(`/h/${householdId}/add`);
  await setUp.click();
  await expect(page).toHaveURL(`/h/${householdId}/settings/receipt-mail`);
  const { address } = await addresses(page, householdId);
  await expect(page.getByText(address, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Zurück", exact: true }).click();
  await expect(page).toHaveURL(`/h/${householdId}/add`);
  await expect(setUp).toBeVisible();

  await forward(page, householdId, "H-MILCH MINUS L     1,89 B");
  await page.reload();
  await expect(page.getByLabel("Kassenbon einlesen")).toBeVisible();
  await expect(setUp).toBeHidden();
});

test("an automatic eBon asks on Eat soon about the opened milk it replaced", async ({ page }) => {
  const id = await signIn(page);
  const milk = {
    food_id: await foodId(page, id, "Milch"),
    location_id: await fridge(page, id),
    expires_on: day(1),
  };
  await sendCommands(page, id, [
    { type: "link_receipt_text", text: "MILCH", food_id: milk.food_id },
    { type: "add", occurred_at: daysAgo(6), ...milk, date_kind: "best_before", units: 1 },
    { type: "open", occurred_at: daysAgo(5), lot: milk },
  ]);
  await openReceiptMail(page, id);
  const toggle = page.getByRole("switch", { name: "Bekannte eBons automatisch hinzufügen" });
  await toggle.press("Space");
  await expect(toggle).toBeChecked();
  await forward(page, id, "MILCH     1,89 B");

  await page.goto(`/h/${id}`);

  const card = page.getByRole("region", { name: "Nach dem Einkauf" });
  const summary = "REWE · 1 Artikel automatisch hinzugefügt";
  const entry = card.getByRole("article").filter({ hasText: summary });
  await expect(entry).toBeVisible();
  await expect(entry.getByRole("button", { name: "Artikel ansehen" })).toBeVisible();
  await expect(entry.getByRole("button", { name: "Rückgängig", exact: true })).toBeVisible();
  // No duplicate second banner on Eat soon while the card hosts the automatic import.
  await expect(page.getByRole("article").filter({ hasText: summary })).toHaveCount(1);

  const question = card.getByRole("group", {
    name: /^Noch Milch vom .+ da\? War schon offen\.$/,
  });
  await question.getByRole("button", { name: "Aufgebraucht" }).click();
  await expect(page.getByText("Milch getrunken")).toBeVisible();
  await expect(card).toBeHidden();
});

test("turning off After your shop hides the card for automatic eBons but keeps the import banner", async ({
  page,
}) => {
  const id = await signIn(page);
  const milk = {
    food_id: await foodId(page, id, "Milch"),
    location_id: await fridge(page, id),
    expires_on: day(1),
  };
  await sendCommands(page, id, [
    { type: "link_receipt_text", text: "MILCH", food_id: milk.food_id },
    { type: "add", occurred_at: daysAgo(6), ...milk, date_kind: "best_before", units: 1 },
    { type: "open", occurred_at: daysAgo(5), lot: milk },
  ]);

  await page.goto(`/h/${id}/settings/reminder`);
  await page.getByText("Nach dem Einkauf", { exact: true }).click();
  await expect(page.getByRole("switch", { name: /Nach dem Einkauf/ })).not.toBeChecked();

  await openReceiptMail(page, id);
  const toggle = page.getByRole("switch", { name: "Bekannte eBons automatisch hinzufügen" });
  await toggle.press("Space");
  await expect(toggle).toBeChecked();
  await forward(page, id, "MILCH     1,89 B");

  await page.goto(`/h/${id}`);

  const banner = page
    .getByRole("article")
    .filter({ hasText: "REWE · 1 Artikel automatisch hinzugefügt" });
  await expect(banner).toBeVisible();
  await expect(banner.getByRole("button", { name: "Artikel ansehen" })).toBeVisible();
  await expect(banner.getByRole("button", { name: "Rückgängig", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Nach dem Einkauf" })).toBeHidden();
});

/** Opens "Receipts by email" the way a member does: from the household screen's row. */
async function openReceiptMail(page: Page, householdId: string) {
  await page.goto(`/h/${householdId}/settings`);
  await page.getByRole("link", { name: /^Kassenbons per E-Mail/ }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Kassenbons per E-Mail");
}

/** The signed-in member's real address and the household's receipt address, as the server
 * has them. */
async function addresses(page: Page, householdId: string) {
  const me = await (await page.request.get("/api/me")).json();
  const mail = await (
    await page.request.get(`/api/households/${householdId}/receipt-address`)
  ).json();
  return { email: me.email as string, address: mail.address as string };
}

/** Sends Gmail's mail that asks the receipt address to confirm forwarding from `email`. */
async function gmailConfirmation(page: Page, email: string, address: string, link: string) {
  const response = await page.request.post("/api/inbound/receipts", {
    headers: {
      authorization: `Bearer ${process.env.EMAIL_INGEST_SECRET}`,
      "x-speis-to": address,
      "x-speis-from": "forwarding-noreply@google.com",
    },
    data: [
      "Authentication-Results: mx.cloudflare.net; dkim=pass header.d=google.com; dmarc=pass header.from=google.com",
      "From: Gmail Team <forwarding-noreply@google.com>",
      `Subject: (#987654321) Gmail Forwarding Confirmation - Receive Mail from ${email}`,
      "Content-Type: text/plain; charset=utf-8",
      "",
      `${email} has requested to automatically forward mail to your email address ${address}.`,
      "",
      link,
      "",
    ].join("\r\n"),
  });
  expect(response.status()).toBe(204);
}

test("Gmail's forwarding confirmation shows on the Household screen", async ({ page }) => {
  const householdId = await signIn(page);
  const { email, address } = await addresses(page, householdId);
  const link = "https://mail-settings.google.com/mail/vf-%5BABC%5D-e2e";
  await gmailConfirmation(page, email, address, link);

  await page.goto(`/h/${householdId}/settings`);
  await expect(page.getByRole("link", { name: /^Kassenbons per E-Mail/ })).toContainText(
    "1 Bestätigung wartet",
  );
  await openReceiptMail(page, householdId);
  await expect(page.getByText(/^Leite eine eBon-Mail von /)).toBeVisible();
  await expect(page.getByRole("list", { name: "Gmail einrichten" })).toHaveCount(0);
  await expect(
    page.getByText(`Gmail fragt, bevor ${email} Mails hierher weiterleitet.`),
  ).toBeVisible();
  await expect(page.getByText("Oder gib in Gmail den Code 987654321 ein.")).toBeVisible();
  await expect(page.getByRole("link", { name: "In Gmail bestätigen" })).toHaveAttribute(
    "href",
    link,
  );
  await page.screenshot({ path: "test-results/forwarding-confirmation.png", fullPage: true });

  await page.getByRole("button", { name: "Erledigt" }).click();
  await expect(page.getByText("In Gmail bestätigen")).toBeHidden();
});

test("a Gmail member sets up forwarding step by step", async ({ page }) => {
  await asGmail(page);
  const householdId = await signIn(page);
  const { email, address } = await addresses(page, householdId);
  const gmail = email.replace("@dev.localhost", "@gmail.com");
  const account = `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(gmail)}`;

  await openReceiptMail(page, householdId);
  const steps = page.getByRole("list", { name: "Gmail einrichten" });
  const card = page.locator("section").filter({ has: steps });
  await expect(steps.getByRole("listitem")).toHaveText([
    /^1Speis als Weiterleitungsadresse hinzufügen/,
    /^2Weiterleitung bestätigen/,
    /^3Nur eBons weiterleiten/,
  ]);
  await expect(steps.getByRole("link", { name: "Gmail-Einstellungen öffnen" })).toHaveAttribute(
    "href",
    `${account}#settings/fwdandpop`,
  );
  await expect(steps.getByRole("link", { name: "eBon in Gmail suchen" })).toHaveAttribute(
    "href",
    `${account}#search/eBon`,
  );
  await expect(steps.getByText(/^Gmail schickt dann eine Bestätigung/)).toBeVisible();
  await card.screenshot({
    path: "test-results/gmail-steps-waiting.png",
    style: "nav { display: none }",
  });

  const link = "https://mail-settings.google.com/mail/vf-%5BABC%5D-gmail";
  await gmailConfirmation(page, email, address, link);
  await page.reload();
  const confirm = page.getByRole("link", { name: "In Gmail bestätigen" });
  await expect(confirm).toHaveCount(1);
  await expect(steps.getByRole("listitem").nth(1).getByRole("link")).toHaveAttribute("href", link);
  await expect(steps.getByText("Oder gib in Gmail den Code 987654321 ein.")).toBeVisible();
  await expect(steps.getByText(/^Gmail schickt dann eine Bestätigung/)).toBeHidden();
  await card.screenshot({
    path: "test-results/gmail-steps-confirmation.png",
    style: "nav { display: none }",
  });
});

test("an eBon from a member's other mailbox arrives once they add it", async ({ page }) => {
  const householdId = await signIn(page);
  const card = page.getByRole("article", { name: "REWE-Kassenbon" });
  await forwardFrom(page, householdId, "anna@web.de", "H-MILCH MINUS L     1,89 B");

  await openReceiptMail(page, householdId);
  await page.getByLabel("Ein anderes Postfach von dir").fill(" Anna@Web.de ");
  await page.getByRole("button", { name: "Hinzufügen", exact: true }).click();
  await expect(page.getByText("anna@web.de", { exact: true })).toBeVisible();
  await page
    .locator("section")
    .filter({ hasText: "Deine anderen Postfächer" })
    .screenshot({ path: "test-results/other-mailboxes.png", style: "nav { display: none }" });
  await forwardFrom(page, householdId, "anna@web.de", "H-MILCH MINUS L     1,89 B");

  await page.goto(`/h/${householdId}`);
  await expect(card).toHaveCount(1);
  await page.goto(`/h/${householdId}/settings/receipt-mail`);
  await page.getByRole("button", { name: "anna@web.de entfernen" }).click();
  await expect(page.getByText("anna@web.de", { exact: true })).toBeHidden();
});

test("the automatic eBon switch keeps what was saved when an older refresh ends late", async ({
  page,
}) => {
  const id = await signIn(page);
  const isHousehold = (url: string) => url.endsWith(`/api/households/${id}`);
  const isStats = (url: string) => url.endsWith(`/api/households/${id}/stats`);
  const loaded = Promise.all([
    page.waitForResponse((response) => isHousehold(response.url())),
    page.waitForResponse((response) => isStats(response.url())),
  ]);
  await page.goto(`/h/${id}/settings`);
  await loaded;

  // Opening a screen refreshes the household. This refresh reads the household before the
  // change and ends after it, because its second request is slow.
  let finish = () => {};
  const saved = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route(
    (url) => isStats(url.href),
    async (route) => {
      await saved;
      await route.continue();
    },
  );
  const before = page.waitForResponse((response) => isHousehold(response.url()));
  const slow = page.waitForRequest((request) => isStats(request.url()));
  await page.getByRole("link", { name: /^Kassenbons per E-Mail/ }).click();
  await before;
  const refresh = await slow;

  const toggle = page.getByRole("switch", { name: "Bekannte eBons automatisch hinzufügen" });
  const save = page.waitForResponse((response) => response.url().endsWith("/auto-add-ebons"));
  await toggle.press("Space");
  await save;
  await expect(toggle).toBeChecked();
  finish();
  await (await refresh.response())?.finished();
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  await expect(toggle).toBeChecked();
});

test("opt in, inspect, correct and undo an automatic eBon from Receipt Mail after departure", async ({
  page,
}) => {
  // Includes a real 12-second visibility window and two full receipt editor visits.
  test.setTimeout(90_000);
  const id = await signIn(page);
  await sendCommands(page, id, [
    { type: "link_receipt_text", text: "MILCH", food_id: await foodId(page, id, "Milch") },
  ]);
  await openReceiptMail(page, id);
  const toggle = page.getByRole("switch", { name: "Bekannte eBons automatisch hinzufügen" });
  await expect(toggle).not.toBeChecked();
  await toggle.press("Space");
  await expect(toggle).toBeChecked();
  await expect(toggle).toBeFocused();
  await forward(page, id, "MILCH     1,89 B");
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto(`/h/${id}`);
  const summary = "REWE · 1 Artikel automatisch hinzugefügt";
  const entry = page.getByRole("article").filter({ hasText: summary });
  await expect(entry).toBeVisible();
  const view = entry.getByRole("button", { name: "Artikel ansehen" });
  await view.click();
  const review = page.getByRole("region", { name: "Kassenbon" });
  await expect(review.getByText("Milch", { exact: true })).toBeVisible();
  const save = review.getByRole("button", { name: "Änderungen speichern" });
  await expect(save).toBeDisabled();
  // The food is in the stock already, so the last step saves changes instead of adding.
  await expect(review.getByRole("region", { name: "So geht’s" }).getByRole("listitem")).toHaveText([
    "Lebensmittel zuordnenErledigt",
    "Vorschläge prüfenErledigt",
    /^3Änderungen speichern1 Teil/,
  ]);
  await settledShot(page, "ebon-steps");
  await page.keyboard.press("Escape");
  await expect(view).toBeFocused();
  await expect(page.evaluate(() => document.documentElement.scrollWidth)).resolves.toBe(320);
  const seen = page.waitForResponse(
    (response) => response.url().endsWith("/dismiss") && response.status() === 204,
    { timeout: 20000 },
  );
  await view.blur();
  await entry.scrollIntoViewIfNeeded();
  await seen;
  await expect(entry).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(entry).toHaveCount(0);
  await openReceiptMail(page, id);
  await expect(toggle).toBeChecked();
  await expect(entry.getByText(/Rückgängig bis/)).toBeVisible();
  await view.click();
  await review.getByText("Milch", { exact: true }).click();
  await page.getByRole("button", { name: "Eins mehr", exact: true }).click();
  await page.getByRole("button", { name: "Fertig", exact: true }).click();
  await save.click();
  const corrected = page
    .getByRole("article")
    .filter({ hasText: "REWE · 2 Artikel automatisch hinzugefügt" });
  await expect(corrected).toBeVisible();
  const stock = async () => (await page.request.get(`/api/households/${id}/stock`)).json();
  expect((await stock()).lots).toMatchObject([{ units: 2 }]);
  await corrected.getByRole("button", { name: "Rückgängig", exact: true }).click();
  await expect(page.getByRole("article").getByText(/Import rückgängig gemacht/)).toBeVisible();
  expect((await stock()).lots).toEqual([]);
});
