import { expect, type Page, test } from "@playwright/test";
import { signIn, swipeLeft } from "./support";

const FREQUENT = "Häufig";

async function addMilkFromGrid(page: Page) {
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await page.getByRole("group", { name: FREQUENT }).getByRole("button", { name: "Milch" }).click();
  await page.getByRole("button", { name: /Echtes Datum eintragen/ }).click();
  const setDate = page.getByRole("dialog", { name: "Was steht auf der Packung?" });
  await setDate.getByRole("button", { name: "+2 Tage" }).click();
  await setDate.getByRole("button", { name: /^Speichern/ }).click();
  await page.getByRole("button", { name: "Hinzufügen & weiter" }).click();
  await expect(
    page.getByRole("button", { name: /^1 (hinzugefügt|von 1 aus deiner Liste)$/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Auspacken beenden" }).click();
}

test("unpack, eat, restock from the list, undo, and add offline", async ({ page, context }) => {
  await signIn(page);

  await addMilkFromGrid(page);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("in den nächsten 3 Tagen");
  await expect(page.getByRole("progressbar", { name: "Küchen-Start" })).toHaveAttribute(
    "aria-valuenow",
    "1",
  );
  await expect(page.getByRole("heading", { name: "Nächste 3 Tage" })).toBeVisible();
  await expect(page.getByText("Milch", { exact: true })).toBeVisible();

  await swipeLeft(page, "Milch");
  await page.getByRole("button", { name: "Gegessen" }).click();
  await expect(page.getByText("Milch gegessen")).toBeVisible();

  await page.getByRole("link", { name: "Einkaufen" }).click();
  await expect(page.getByRole("checkbox", { name: /Milch/ })).toBeVisible();

  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  const fromList = page.getByRole("group", { name: /deiner Liste$/ });
  await fromList.getByRole("button", { name: "Milch" }).click();
  await expect(page.getByText("Milch hinzugefügt")).toBeVisible();
  await expect(fromList.getByRole("button", { name: "Milch" })).toBeHidden();
  // The offline count below needs the undo on the server first, which a busy run can delay.
  const undone = page.waitForResponse(
    (r) => r.url().endsWith("/commands") && (r.request().postData() ?? "").includes('"undo"'),
  );
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(fromList.getByRole("button", { name: "Milch" })).toBeVisible();
  await page.getByRole("button", { name: "Auspacken beenden" }).click();
  await page.getByRole("link", { name: "Einkaufen" }).click();
  await expect(page.getByRole("checkbox", { name: /Milch/ })).toBeVisible();

  await page.getByRole("link", { name: "Bald essen" }).click();
  await undone;
  await context.setOffline(true);
  await addMilkFromGrid(page);
  await expect(page.getByText("Milch", { exact: true })).toBeVisible();
  await expect(page.getByText("1 noch nicht gesendet")).toBeVisible();
  await expect(page.getByText("Offline, 1 Änderung wird synchronisiert")).toBeVisible();

  await context.setOffline(false);
  await expect(page.getByText("1 noch nicht gesendet")).toBeHidden({ timeout: 35_000 });
  await page.reload();
  await expect(page.getByText("Milch", { exact: true })).toBeVisible();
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
  await guest.getByRole("button", { name: "Überspringen" }).click();
  await expect(guest.getByRole("heading", { name: "Erinnerungen zu deinen Zeiten" })).toBeVisible();
  await guest.getByRole("button", { name: "Nicht jetzt" }).click();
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
  await second.getByRole("button", { name: "Überspringen" }).click();
  await second.getByRole("button", { name: "Nicht jetzt" }).click();
  await expect(second).toHaveURL(/\/h\/[0-9a-f-]+$/);
  await second.getByRole("link", { name: "Haushalt und Einstellungen" }).click();
  await expect(second.getByRole("heading", { level: 1 })).toHaveText(householdName);
  await second.getByRole("link", { name: /^Mitglieder/ }).click();
  await expect(second.getByText("Mitglied", { exact: true })).toHaveCount(2);
  await guest.close();
  await second.close();
});

test("a full page load after signing in elsewhere opens the welcome steps", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("button", { name: "Dev-Anmeldung" })).toBeVisible();
  await page.waitForTimeout(300);
  const response = await page.request.post("/api/auth/dev-login", {
    headers: { origin: new URL(page.url()).origin },
    data: { name: `Reload ${crypto.randomUUID().slice(0, 8)}` },
  });
  expect(response.ok()).toBe(true);
  await page.goto("/");
  await expect(page).toHaveURL(/\/welcome\?step=household$/);
});
