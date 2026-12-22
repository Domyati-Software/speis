import { expect, type Page, test } from "@playwright/test";
import {
  asGmail,
  chooseLanguage,
  day,
  foodId,
  sendCommands,
  signIn,
  signUp,
  toHousehold,
} from "./support";

const SHOTS = process.env.E2E_SHOTS;

async function shot(page: Page, name: string, fullPage = false) {
  if (!SHOTS) return;
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage });
}

async function english(page: Page, householdId: string) {
  await page.goto(`/h/${householdId}/settings`);
  await chooseLanguage(page, "English");
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}

test("an empty household asks for one item and names the signed-in account", async ({ page }) => {
  await asGmail(page);
  await signUp(page, `Bernd ${crypto.randomUUID().slice(0, 8)}`);
  await toHousehold(page);
  const hint = page.getByText(/^Angemeldet als b•••@gmail\.com · Vorrat fehlt\?/);
  await expect(hint).toBeVisible();
  await expect(page.getByRole("button", { name: "Konto wechseln" })).toBeVisible();
  await shot(page, "create-or-join-de", true);

  await page.getByRole("button", { name: "Haushalt erstellen" }).click();
  await page.getByRole("button", { name: "Überspringen" }).click();
  await expect(page).toHaveURL(/\/h\/[0-9a-f-]+$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Was willst du nicht doppelt kaufen?" }),
  ).toBeVisible();
  for (const name of ["Bon fotografieren", "Barcode scannen", "Bon-Scan üben", "Jemanden einladen"])
    await expect(page.getByRole("link", { name })).toBeVisible();
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  await expect(hint).toBeVisible();
  await shot(page, "home-empty-de");

  await page.getByRole("link", { name: "Eine Sache eintragen" }).click();
  await expect(page.getByRole("searchbox", { name: "Lebensmittel suchen" })).toBeFocused();
  await page.getByRole("button", { name: "Auspacken beenden" }).click();

  await page.getByRole("button", { name: "Konto wechseln" }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect((await page.request.get("/api/me")).status()).toBe(401);
});

test.describe("in English", () => {
  test.use({ locale: "en-US" });

  test("the one-item start and the account hint in English", async ({ page }) => {
    await asGmail(page);
    await page.goto("/login");
    await page.getByLabel("Your name").fill(`Bernd ${crypto.randomUUID().slice(0, 8)}`);
    await page.getByRole("button", { name: "Dev sign-in" }).click();
    await expect(page).toHaveURL(/\/welcome\?step=intro/);
    await page.getByRole("button", { name: "Show me how" }).click();
    await page.getByRole("button", { name: "Skip" }).click();
    await expect(page.getByText(/^Signed in as b•••@gmail\.com · Stock missing\?/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Switch account" })).toBeVisible();
    await shot(page, "create-or-join-en", true);

    await page.getByRole("button", { name: "Create household" }).click();
    await page.getByRole("button", { name: "Skip" }).click();
    await expect(page.getByRole("heading", { name: "What might you buy twice?" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Add one item" })).toBeVisible();
    await expect(page.getByText(/^Signed in as b•••@gmail\.com · Stock missing\?/)).toBeVisible();
    await shot(page, "home-empty-en");
  });
});

test("an invite names the account that is about to join", async ({ page, browser }) => {
  const householdId = await signIn(page);
  const code = await page.evaluate(async (id) => {
    const response = await fetch(`/api/households/${id}/invites`, { method: "POST" });
    return (await response.json()).code as string;
  }, householdId);

  const guest = await browser.newPage({ locale: "de-DE" });
  await asGmail(guest);
  await signUp(guest, `Dora ${crypto.randomUUID().slice(0, 8)}`);
  await guest.goto(`/invite/${code}`);
  await expect(guest.getByText(/^Angemeldet als d•••@gmail\.com/)).toBeVisible();
  await guest.getByRole("button", { name: "Konto wechseln" }).click();
  await expect(guest).toHaveURL(`/login?redirect=${encodeURIComponent(`/invite/${code}`)}`);
  await guest.close();
});

test("unpack asks fridge or freezer once an estimate only makes sense frozen", async ({ page }) => {
  const householdId = await signIn(page);
  const broccoli = await foodId(page, householdId, "Brokkoli");
  const pantry = await page.evaluate(async (id) => {
    const detail = await (await fetch(`/api/households/${id}`)).json();
    return detail.locations.find((l: { kind: string }) => l.kind === "pantry").id as string;
  }, householdId);
  // Broccoli once added to the pantry with a frozen pack's printed date: Speis learns 240 days there.
  await sendCommands(page, householdId, [
    {
      type: "add",
      food_id: broccoli,
      location_id: pantry,
      date_kind: "best_before",
      expires_on: day(240),
      units: 1,
    },
  ]);
  // The app did not send that add itself, so its saved foods learn of it with the next refresh.
  const refreshed = page.waitForResponse((response) => response.url().endsWith("/foods"));
  await page.reload();
  await (await refreshed).finished();

  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await page.getByRole("searchbox", { name: "Lebensmittel suchen" }).fill("Brokkoli");
  await page
    .getByRole("button", { name: /^Brokkoli/ })
    .first()
    .click();
  const where = page.getByRole("group", { name: "Wo", exact: true });
  const question = page.getByRole("group", { name: "Brokkoli · Kühlschrank oder Gefrierfach?" });
  // The earlier pantry add makes the pantry broccoli's usual place, so the sheet opens there.
  await expect(where.getByRole("button", { name: "Vorratskammer" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(question).toBeVisible();
  await shot(page, "unpack-question-de");
  await question.getByRole("button", { name: "Kühlschrank" }).click();
  await expect(question).toHaveCount(0);
  await expect(where.getByRole("button", { name: "Kühlschrank" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByText("~ 5 Tage", { exact: true })).toBeVisible();

  // A date from the package is never questioned, wherever the item goes.
  await page.getByRole("button", { name: /MHD eintragen/ }).click();
  const setDate = page.getByRole("dialog", { name: "Was steht auf der Packung?" });
  await setDate.getByRole("button", { name: "+2 Tage" }).click();
  await setDate.getByRole("button", { name: /^Speichern/ }).click();
  await where.getByRole("button", { name: "Vorratskammer" }).click();
  await expect(question).toHaveCount(0);
  // Left out, so the typed date teaches nothing for the English run below.
  await page.getByRole("button", { name: "Weglassen" }).click();
  await page.getByRole("button", { name: "Auspacken beenden" }).click();

  await english(page, householdId);
  await page.goto(`/h/${householdId}/add`);
  await page.getByRole("searchbox", { name: "Search foods" }).fill("Broccoli");
  await page
    .getByRole("button", { name: /^Broccoli/ })
    .first()
    .click();
  await page
    .getByRole("group", { name: "Where", exact: true })
    .getByRole("button", { name: "Pantry" })
    .click();
  const asked = page.getByRole("group", { name: "Broccoli · Fridge or Freezer?" });
  await expect(asked).toBeVisible();
  await shot(page, "unpack-question-en");
  await asked.getByRole("button", { name: "Freezer" }).click();
  await expect(asked).toHaveCount(0);
});
