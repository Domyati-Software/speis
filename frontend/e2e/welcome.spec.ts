import { devices, expect, test } from "@playwright/test";
import { signIn, signUp } from "./support";

test("someone new names their household and picks when the reminder comes", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["notifications"]);
  await signUp(page);
  await expect(
    page.getByRole("heading", { name: "Dein Geld gehört dir, nicht dem Biomüll." }),
  ).toBeVisible();
  const name = page.getByLabel("Haushalt anlegen");
  await expect(name).toHaveValue("Zuhause");
  await name.fill("WG Küche");
  await page.getByRole("button", { name: "Haushalt erstellen" }).click();

  await expect(page.getByRole("img", { name: "Schritt 2 von 6" })).toBeVisible();
  for (const title of ["Ein Foto. Der ganze Einkauf drin.", "Oder ganz ohne Kamera."]) {
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.getByRole("img", { name: "BILLA" })).toBeVisible();
    await expect(page.getByRole("img", { name: "Nahkauf" })).toBeVisible();
    await page.getByRole("button", { name: "Weiter" }).click();
  }
  await expect(
    page.getByRole("heading", { name: "Kein Bon? Dauert trotzdem nur Sekunden." }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Weiter" }).click();

  await expect(page.getByRole("img", { name: "Schritt 5 von 6" })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Einkaufen mit Blick in den Vorrat" }),
  ).toBeVisible();
  await expect(page.getByText("Aufgebraucht? Ein Tipp genügt.")).toBeVisible();
  await expect(page.getByText(/So sparst du bei jedem Einkauf bares Geld/)).toBeVisible();
  await expect(page.getByText("Grundvorrat automatisch auffüllen")).toBeVisible();
  await page.getByRole("button", { name: "Weiter" }).click();

  await expect(page.getByRole("heading", { name: "Erinnerungen zu deinen Zeiten" })).toBeVisible();
  await expect(page.getByRole("img", { name: "Schritt 6 von 6" })).toBeVisible();
  await page.getByRole("button", { name: "17:00" }).click();
  await expect(page.getByRole("img", { name: "Beispiel-Mitteilung" })).toContainText("17:00");
  await page.getByRole("button", { name: "Mitteilungen erlauben" }).click();

  await expect(page).toHaveURL(/\/h\/[0-9a-f-]+$/);
  await page.getByRole("link", { name: "Haushalt und Einstellungen" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("WG Küche");
  const reminder = page.getByRole("link", { name: /^Mitteilungen/ });
  await expect(reminder).toContainText("Täglich um 08:00, 17:00");
  await reminder.click();
  await expect(page.getByRole("button", { name: "08:00 ändern" })).toBeVisible();
  await page.getByRole("button", { name: "17:00 ändern" }).click();
  await page.getByLabel("Uhrzeit wählen").fill("18:15");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page.getByRole("button", { name: "18:15 ändern" })).toBeVisible();
  await page.getByRole("button", { name: "08:00 entfernen" }).click();
  await expect(page.getByRole("button", { name: "08:00 ändern" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "18:15 entfernen" })).toHaveCount(0);
  await page.getByRole("button", { name: "Uhrzeit hinzufügen" }).click();
  await page.getByLabel("Uhrzeit wählen").fill("18:15");
  await expect(page.getByRole("alert")).toHaveText("Diese Uhrzeit ist schon ausgewählt.");
  await expect(page.getByRole("button", { name: "Speichern", exact: true })).toBeDisabled();
  await page.getByLabel("Uhrzeit wählen").fill("07:45");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page.getByRole("button", { name: "07:45 ändern" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "07:45 ändern" })).toBeVisible();
  await expect(page.getByRole("button", { name: "18:15 ändern" })).toBeVisible();
  await expect(page.getByRole("button", { name: "08:00 ändern" })).toHaveCount(0);
  await page.goto("/");
  await expect(page).toHaveURL(/\/h\/[0-9a-f-]+$/);
});

test("on an iPhone, someone joins with a code and is shown the Home Screen steps", async ({
  page,
  browser,
}) => {
  const householdId = await signIn(page);
  const code = await page.evaluate(async (id) => {
    const response = await fetch(`/api/households/${id}/invites`, { method: "POST" });
    return (await response.json()).code as string;
  }, householdId);

  const phone = await browser.newContext({ ...devices["iPhone 13"], locale: "de-DE" });
  const guest = await phone.newPage();
  await signUp(guest);
  await guest.getByLabel("Mit Einladungscode beitreten").fill("AAAA-AAAA");
  await guest.getByRole("button", { name: "Beitreten" }).click();
  await expect(
    guest.getByText(
      "Diese Einladung ist abgelaufen oder wurde schon benutzt. Frag nach einem neuen Code.",
    ),
  ).toBeVisible();
  await guest.getByRole("link", { name: "Zur App" }).click();
  await guest.getByLabel("Mit Einladungscode beitreten").fill(code.toLowerCase());
  await guest.getByRole("button", { name: "Beitreten" }).click();
  await expect(guest).toHaveURL(`/invite/${code.toLowerCase()}`);
  await expect(guest.getByText("Einladung in den Haushalt")).toBeVisible();
  await guest.getByRole("button", { name: "Beitreten" }).click();
  await expect(guest.getByRole("img", { name: "Schritt 1 von 6" })).toBeVisible();
  await guest.getByRole("button", { name: "Tour überspringen" }).click();
  await expect(guest.getByRole("heading", { name: "Speis auf den Home-Bildschirm" })).toBeVisible();
  await expect(guest.getByRole("img", { name: "Schritt 5 von 6" })).toBeVisible();
  await guest.getByRole("button", { name: "Später, im Browser weiter" }).click();
  await guest.getByRole("button", { name: "Nicht jetzt" }).click();

  await expect(guest).toHaveURL(`/h/${householdId}`);
  const households = await guest.evaluate(
    async () => (await (await fetch("/api/me")).json()).households.length,
  );
  expect(households).toBe(1);
  await guest.goto("/");
  await expect(guest).toHaveURL(`/h/${householdId}`);
  await phone.close();
});

test("the public shopping example shows how an extra carton saves a purchase", async ({ page }) => {
  await page.goto("/#shopping");
  await expect(
    page.getByRole("heading", { name: "Eine Einkaufsliste, die euren Vorrat kennt." }),
  ).toBeVisible();
  await expect(page.getByText("Noch 1 Hafermilch im Vorrat")).toBeVisible();
  await expect(page.getByText("Nicht gekauft · ~1,79 € gespart")).toBeVisible();

  await page.goto("/en/#shopping");
  await expect(
    page.getByRole("heading", { name: "A shopping list that knows your home." }),
  ).toBeVisible();
  await expect(page.getByText("1 carton of oat milk in the pantry")).toBeVisible();
  await expect(page.getByText("Skipped · You saved ~€1.79")).toBeVisible();
});
