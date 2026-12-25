import { type Browser, expect, type Page, test } from "@playwright/test";
import { signIn, signUp } from "./support";

/** Lets someone new join the household with a fresh invite code. */
async function join(page: Page, browser: Browser, householdId: string, name: string) {
  const code = await page.evaluate(async (id) => {
    const response = await fetch(`/api/households/${id}/invites`, { method: "POST" });
    return (await response.json()).code as string;
  }, householdId);
  const context = await browser.newContext({ locale: "de-DE" });
  const guest = await context.newPage();
  await signUp(guest, name);
  const status = await guest.evaluate(
    async (code) => (await fetch(`/api/invites/${code}/accept`, { method: "POST" })).status,
    code,
  );
  expect(status).toBe(201);
  await context.close();
}

async function addLocation(page: Page, householdId: string, name: string) {
  const status = await page.evaluate(
    async ({ id, name }) =>
      (
        await fetch(`/api/households/${id}/locations`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name, kind: "other" }),
        })
      ).status,
    { id: householdId, name },
  );
  expect(status).toBeLessThan(300);
}

// Full-page shots, without the tab bar that stays fixed over the middle of them.
const SHOT = "nav { display: none }";

const PAGES = [
  { row: "Mitglieder", path: "members", shows: "Jemanden einladen" },
  { row: "Orte", path: "locations", shows: "Ort hinzufügen" },
  { row: "Kassenbons per E-Mail", path: "receipt-mail", shows: "Neue Adresse" },
  { row: "iPhone-Kurzbefehl", path: "receipt-shortcut", shows: "Neuer Link" },
  { row: "Mitteilungen", path: "reminder", shows: "Ablauferinnerungen" },
  { row: "Deine Haushalte", path: "households", shows: "Mit Einladungscode beitreten" },
] as const;

test("the household screen sums up each section and opens it on its own page", async ({
  page,
  browser,
}) => {
  const suffix = crypto.randomUUID().slice(0, 4);
  const householdId = await signIn(page, `Anna ${suffix}`);
  await join(page, browser, householdId, `Ben ${suffix}`);
  await join(page, browser, householdId, `Cleo ${suffix}`);
  await addLocation(page, householdId, "Keller");

  const hub = `/h/${householdId}/settings`;
  await page.goto(hub);
  const row = (name: string) =>
    page.getByRole("main").getByRole("link", { name: new RegExp(`^${name}`) });
  const title = page.getByRole("heading", { level: 1 });
  await expect(row("Mitglieder")).toContainText(`Anna ${suffix}, Ben ${suffix}, Cleo ${suffix}`);
  await expect(row("Orte")).toContainText("Keller");
  await expect(row("Mitglieder").getByText("3", { exact: true })).toBeVisible();
  await expect(row("Orte").getByText("4", { exact: true })).toBeVisible();
  await expect(row("Kassenbons per E-Mail")).toContainText("Noch nicht eingerichtet");
  await expect(row("iPhone-Kurzbefehl")).toContainText("iPhone · Apple Intelligence");
  await expect(row("Speis Intelligence")).toBeInViewport();
  await expect(page.getByText("Was Speis sich merkt", { exact: true })).toHaveCount(0);
  await expect(row("Mitteilungen")).toContainText("Täglich um 08:00");
  const householdName = (await title.textContent()) ?? "";
  await expect(row("Deine Haushalte")).toContainText(householdName);
  // Language switches in place, and there is nothing to install in this browser.
  await expect(
    page.getByRole("group", { name: "Sprache" }).getByRole("button", { name: "Deutsch" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: /^Speis installieren/ })).toBeHidden();
  // Before any food was eaten or thrown away, a plain row leads to the numbers.
  await expect(page.getByRole("link", { name: "Eure Bilanz & Weggeworfen" })).toBeVisible();
  await page.screenshot({ path: "test-results/settings-hub.png", fullPage: true, style: SHOT });

  for (const { row: name, path, shows } of PAGES) {
    await row(name).click();
    await expect(page).toHaveURL(`${hub}/${path}`);
    await expect(title).toHaveText(name);
    await expect(page.getByText(shows, { exact: true }).first()).toBeVisible();
    await page.screenshot({
      path: `test-results/settings-${path}.png`,
      fullPage: true,
      style: SHOT,
    });
    await page.getByRole("button", { name: "Zurück zum Haushalt" }).click();
    await expect(page).toHaveURL(hub);
    await expect(title).toHaveText(householdName);
  }

  await row("Speis Intelligence").click();
  await expect(page).toHaveURL(`/h/${householdId}/intelligence`);
  await row("Küchenwissen ansehen").click();
  await expect(page).toHaveURL(`/h/${householdId}/remembers`);
  await expect(title).toHaveText("Was Speis sich merkt");
  await page.getByRole("button", { name: "Zurück", exact: true }).click();
  await expect(page).toHaveURL(`/h/${householdId}/intelligence`);
  await page.getByRole("button", { name: "Zurück zur Startseite", exact: true }).click();
  await expect(page).toHaveURL(hub);

  // A section opened from a link, with nothing to go back to, still leads to the hub.
  await page.goto(`${hub}/locations`);
  await page.getByRole("button", { name: "Zurück zum Haushalt" }).click();
  await expect(page).toHaveURL(hub);

  await page.goto(`${hub}/no-such-section`);
  await expect(page).toHaveURL(hub);
  await expect(title).toHaveText(householdName);

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({
    path: "test-results/settings-hub-desktop.png",
    fullPage: true,
    style: SHOT,
  });
});

test("without receipts by email on this server, its row is gone and its page leads to the hub", async ({
  page,
}) => {
  const householdId = await signIn(page);
  await page.route("**/receipt-address", (route) =>
    route.fulfill({ status: 404, json: { detail: "Not Found" } }),
  );
  const hub = `/h/${householdId}/settings`;
  await page.goto(`${hub}/receipt-mail`);
  await expect(page).toHaveURL(hub);
  await expect(page.getByRole("link", { name: /^Mitglieder/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Kassenbons per E-Mail/ })).toBeHidden();
});

test("narrow settings and Unpack keep their choices legible", async ({ page }) => {
  const id = await signIn(page);
  await addLocation(page, id, "Keller");
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(`/h/${id}/settings`);
  for (const name of ["Sprache", "Design"]) {
    const label = page.getByText(name, { exact: true });
    const picker = page.getByRole("group", { name, exact: true });
    await expect(picker).toBeVisible();
    const bottom = await label.evaluate((el) => el.getBoundingClientRect().bottom);
    expect(await picker.evaluate((el) => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(
      bottom,
    );
  }
  await page.goto(`/h/${id}/add`);
  await page.getByRole("button", { name: "Eier", exact: true }).first().click();
  const choices = page.getByRole("group", { name: "Wo", exact: true }).getByRole("button");
  await expect(choices).toHaveCount(4);
  for (const width of [320, 360, 390]) {
    await page.setViewportSize({ width, height: 640 });
    const overflow = await choices.evaluateAll((buttons) =>
      buttons.filter((button) => button.scrollWidth > button.clientWidth).map((b) => b.textContent),
    );
    expect(overflow).toEqual([]);
  }
});

test("a spice cupboard defaults to room temperature and the storage type can be changed", async ({
  page,
}) => {
  const id = await signIn(page);
  await page.goto(`/h/${id}/settings/locations`);
  await page.getByRole("button", { name: "Ort hinzufügen" }).click();
  const field = page.getByRole("textbox", { name: "Name des Orts" });
  await field.fill("Gewürze");
  const storage = page.getByRole("group", { name: "Wie lagerst du Lebensmittel hier?" });
  await expect(storage.getByRole("radio")).toHaveCount(3);
  await expect(storage.getByRole("radio", { name: "Gekühlt", exact: true })).toBeVisible();
  await expect(storage.getByRole("radio", { name: "Ungekühlt", exact: true })).toBeChecked();
  const frozen = storage.getByRole("radio", { name: "Tiefgekühlt", exact: true });
  await frozen.check();
  await field.fill("Gefriertruhe");
  await page.getByRole("button", { name: "Hinzufügen", exact: true }).click();
  await expect(page.getByText("Gefriertruhe", { exact: true })).toBeVisible();
});

test("an existing place of kind other can still be renamed", async ({ page }) => {
  const id = await signIn(page);
  await addLocation(page, id, "Keller");
  await page.goto(`/h/${id}/settings/locations`);
  await expect(page.getByText("Keller", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Ändern", exact: true }).click();
  await page.getByRole("button", { name: "Keller umbenennen" }).click();
  await page.getByRole("textbox", { name: "Name des Orts" }).fill("Weinkeller");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page.getByRole("button", { name: "Weinkeller umbenennen" })).toBeVisible();
  await page.reload();
  await expect(page.getByText("Weinkeller", { exact: true })).toBeVisible();
});
