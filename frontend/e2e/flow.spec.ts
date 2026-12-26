import { expect, type Page, test } from "@playwright/test";
import { signIn, skipDemo } from "./support";

const FREQUENT = "Häufig";

async function addMilkFromGrid(page: Page, { close = true } = {}) {
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await page.getByRole("group", { name: FREQUENT }).getByRole("button", { name: "Milch" }).click();
  await page.getByRole("button", { name: /MHD eintragen/ }).click();
  const setDate = page.getByRole("dialog", { name: "Was steht auf der Packung?" });
  await setDate.getByRole("button", { name: "+2 Tage" }).click();
  await setDate.getByRole("button", { name: /^Speichern/ }).click();
  await page.getByRole("button", { name: "Hinzufügen", exact: true }).click();
  const progress = page.getByRole("button", { name: /^1 (hinzugefügt|von 1 aus deiner Liste)$/ });
  await expect(progress).toBeVisible();
  if (close) await page.getByRole("button", { name: "Auspacken beenden" }).click();
  return progress;
}

test("unpack, eat, restock from the list, undo, and add offline", async ({ page, context }) => {
  await signIn(page);

  // The milk that was drunk is named among the savings too, so the stock row is asked for.
  const milk = page.getByRole("link", { name: "Milch mindestens haltbar bis 2 Tage", exact: true });
  await addMilkFromGrid(page);
  await expect(page.getByText("1 Sache in den nächsten 3 Tagen", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Bald essen · 1" })).toBeVisible();
  await expect(milk).toBeVisible();

  await page.getByRole("button", { name: "Trinken · Milch" }).click();
  await expect(page.getByText("Milch zur Einkaufsliste hinzugefügt")).toBeVisible();

  await page.getByRole("link", { name: "Einkaufen", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: /Milch/ })).toBeVisible();

  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  const fromList = page.getByRole("group", { name: /deiner Liste$/ });
  await fromList.getByRole("button", { name: "Milch" }).click();
  await expect(page.getByText("Milch hinzugefügt")).toBeVisible();
  await expect(fromList.getByRole("button", { name: "Milch" })).toBeHidden();
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(fromList.getByRole("button", { name: "Milch" })).toBeVisible();
  await page.getByRole("button", { name: "Auspacken beenden" }).click();
  await page.getByRole("link", { name: "Einkaufen", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: /Milch/ })).toBeVisible();

  await page.getByRole("link", { name: "Zuhause" }).click();
  // The offline count below needs an empty outbox. An undo sends nothing when the server never
  // got the add (a busy run can hold it back), so wait for the outbox rather than a request.
  await expect(page.getByText(/noch nicht gesendet$/)).toBeHidden();
  await context.setOffline(true);
  const progress = await addMilkFromGrid(page, { close: false });
  const offline = page.getByText("Offline, 1 Änderung wird synchronisiert");
  await expect(offline).toBeInViewport({ ratio: 1 });
  await expect(page.getByText("1 noch nicht gesendet")).toBeHidden();
  const close = page.getByRole("button", { name: "Auspacken beenden" });
  const bottom = await offline.evaluate((el) => el.getBoundingClientRect().bottom);
  for (const control of [close, progress]) {
    await expect(control).toBeVisible();
    expect(await control.evaluate((el) => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(
      bottom,
    );
  }
  await page.getByRole("button", { name: "Fertig ausgepackt" }).click();
  await expect(milk).toBeVisible();
  await expect(page.getByText("1 noch nicht gesendet")).toBeVisible();
  await expect(page.getByText("Offline, 1 Änderung wird synchronisiert")).toBeVisible();

  await context.setOffline(false);
  await expect(page.getByText("1 noch nicht gesendet")).toBeHidden({ timeout: 35_000 });
  await page.reload();
  await expect(milk).toBeVisible();
});

test("signed-out people follow one invite link, sign in and all join", async ({
  page,
  browser,
}) => {
  await signIn(page);
  await page.getByRole("link", { name: "Haushalt und Einstellungen" }).click();
  const members = page.getByRole("link", { name: /^Mitglieder/ });
  await expect(members).toBeVisible();
  const householdName = (await page.getByRole("heading", { level: 1 }).textContent()) ?? "";
  await members.click();
  await page.getByRole("button", { name: "Jemanden einladen" }).click();
  const code = (await page.getByText(/^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/).textContent()) ?? "";
  await page.goto(`/invite/${code}`);
  await expect(page.getByText("Du bist schon dabei.")).toBeVisible();

  const guest = await browser.newPage({ locale: "de-DE" });
  await guest.goto(`/invite/${code}`);
  await expect(guest).toHaveURL(/\/login\?redirect=/);
  await expect(guest.getByText("Melde dich an, um dem Haushalt beizutreten.")).toBeVisible();
  await guest.getByLabel("Dein Name").fill(`Gast ${crypto.randomUUID().slice(0, 8)}`);
  await guest.getByRole("button", { name: "Dev-Anmeldung" }).click();
  await expect(guest.getByRole("heading", { name: householdName })).toBeVisible();
  await guest.getByRole("button", { name: "Beitreten" }).click();
  await skipDemo(guest);
  await expect(guest).toHaveURL(/\/h\/[0-9a-f-]+$/);
  await guest.getByRole("link", { name: "Haushalt und Einstellungen" }).click();
  await expect(guest.getByRole("heading", { level: 1 })).toHaveText(householdName);
  await guest.getByRole("link", { name: /^Mitglieder/ }).click();
  await expect(guest.getByText("(du)")).toBeVisible();
  await expect(guest.getByText("Mitglied", { exact: true })).toBeVisible();
  await expect(guest.getByText("Verwaltet den Haushalt", { exact: true })).toBeVisible();

  await guest.goto(`/invite/${code}`);
  await expect(guest.getByText("Du bist schon dabei.")).toBeVisible();

  const second = await browser.newPage({ locale: "de-DE" });
  await second.goto(`/invite/${code}`);
  await second.getByLabel("Dein Name").fill(`Gast ${crypto.randomUUID().slice(0, 8)}`);
  await second.getByRole("button", { name: "Dev-Anmeldung" }).click();
  await second.getByRole("button", { name: "Beitreten" }).click();
  await skipDemo(second);
  await expect(second).toHaveURL(/\/h\/[0-9a-f-]+$/);
  await second.getByRole("link", { name: "Haushalt und Einstellungen" }).click();
  await expect(second.getByRole("heading", { level: 1 })).toHaveText(householdName);
  await second.getByRole("link", { name: /^Mitglieder/ }).click();
  await expect(second.getByText("Mitglied", { exact: true })).toHaveCount(2);
  await guest.close();
  await second.close();
});

test("someone who just signed in reaches the welcome steps while the homepage is still loading", async ({
  page,
}) => {
  await page.goto("/login");
  await page.route(
    (url) => url.pathname === "/",
    () => {},
  );
  await page.getByLabel("Dein Name").fill(`E2E ${crypto.randomUUID().slice(0, 8)}`);
  await page.getByRole("button", { name: "Dev-Anmeldung" }).click();
  await expect(page).toHaveURL(/\/welcome\?step=intro/);
  await expect(page.getByRole("button", { name: "Zeig mir, wie’s geht" })).toBeVisible();
});

test("a full page load after signing in elsewhere opens the welcome steps", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("button", { name: "Dev-Anmeldung" })).toBeVisible();
  const response = await page.request.post("/api/auth/dev-login", {
    headers: { origin: new URL(page.url()).origin },
    data: { name: `Reload ${crypto.randomUUID().slice(0, 8)}` },
  });
  expect(response.ok()).toBe(true);
  await page.goto("/");
  await expect(page).toHaveURL(/\/welcome\?step=intro$/);
});

test("signing out clears an already open household in another tab", async ({ page, context }) => {
  const name = `Member ${crypto.randomUUID().slice(0, 8)}`;
  const id = await signIn(page, name);
  const other = await context.newPage();
  await other.goto(`/h/${id}/settings`);
  await expect(other.getByText(name).first()).toBeVisible();
  await page.getByRole("link", { name: "Haushalt und Einstellungen" }).click();
  await page.getByRole("button", { name: "Abmelden" }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect(other).toHaveURL(/\/login/);
  await expect(other.getByText(name)).toHaveCount(0);
  expect((await other.request.get("/api/me")).status()).toBe(401);
});

test("expiry reminders can be disabled independently of shopping trips", async ({ page }) => {
  const id = await signIn(page);
  await page.goto(`/h/${id}/settings/reminder`);
  const expiry = page.getByRole("switch", { name: /^Ablauferinnerungen/ });
  const trips = page.getByRole("switch", { name: /^Wenn jemand einkaufen ist/ });
  await expect(expiry).toBeChecked();
  await expect(trips).toBeChecked();
  const saved = page.waitForResponse(
    (r) => r.url().endsWith("/membership") && r.request().method() === "PATCH",
  );
  await expiry.locator("..").click();
  // The main household asks before it goes quiet on every device.
  const confirm = page.getByRole("dialog", { name: /^Ablauferinnerungen für .* ausschalten\?$/ });
  await confirm.getByRole("checkbox", { name: "Auf allen meinen Geräten ausschalten" }).check();
  await confirm.getByRole("button", { name: "Ablauferinnerungen ausschalten" }).click();
  expect((await saved).ok()).toBe(true);
  await page.reload();
  await expect(expiry).not.toBeChecked();
  await expect(trips).toBeChecked();
});

test("cancelling sign-out preserves a pending edit through reload", async ({ page }) => {
  const id = await signIn(page);
  await page.route("**/commands", (route) => route.abort());
  await addMilkFromGrid(page);
  await expect(page.getByText("1 noch nicht gesendet")).toBeVisible();
  await page.getByRole("link", { name: "Haushalt und Einstellungen" }).click();
  const warning = page.waitForEvent("dialog");
  const signOut = page.getByRole("button", { name: "Abmelden" }).click();
  const prompt = await warning;
  expect(prompt.message()).toContain("noch nicht bestätigt");
  await prompt.dismiss();
  await signOut;
  expect((await page.request.get("/api/me")).status()).toBe(200);
  await page.unroute("**/commands");
  const sent = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/commands"),
  );
  await page.goto(`/h/${id}`);
  expect((await sent).ok()).toBe(true);
  await expect(page.getByText("1 noch nicht gesendet")).toHaveCount(0);
  await expect(page.getByText("Milch", { exact: true })).toBeVisible();
});

test("two tabs keep both edits until their original account returns", async ({ page, context }) => {
  const name = `Owner ${crypto.randomUUID().slice(0, 8)}`;
  const id = await signIn(page, name);
  const other = await context.newPage();
  await other.goto(`/h/${id}`);
  await expect(other.getByRole("link", { name: "Auspacken oder scannen" })).toBeVisible();

  await context.route("**/commands", (route) => route.abort());
  await Promise.all(
    [page, other].map(async (tab) => {
      await addMilkFromGrid(tab);
      await expect(tab.getByText("1 noch nicht gesendet")).toBeVisible();
    }),
  );
  await other.close();

  const origin = new URL(page.url()).origin;
  const switchTo = async (account: string) => {
    // An open page notices the new account and leaves for the login page by itself, which can cut
    // off the navigation below. So the page is put away before the account changes.
    await page.goto("about:blank");
    const response = await page.request.post("/api/auth/dev-login", {
      headers: { origin },
      data: { name: account },
    });
    expect(response.ok()).toBe(true);
    await page.goto("/");
  };
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/commands")) writes.push(request.url());
  });
  await switchTo(`Guest ${crypto.randomUUID().slice(0, 8)}`);
  await expect(page).toHaveURL(/\/welcome\?step=intro/);
  expect(writes).toEqual([]);

  await context.unroute("**/commands");
  const synced = page.waitForResponse((response) => response.url().endsWith("/commands"));
  await switchTo(name);
  const response = await synced;
  expect(response.url()).toContain(`/households/${id}/commands`);
  expect((await response.json()).map((r: { status: string }) => r.status)).toEqual([
    "applied",
    "applied",
  ]);
  await expect(page.getByText("Milch", { exact: true })).toBeVisible();
});
