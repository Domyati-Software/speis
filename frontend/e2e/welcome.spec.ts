import { devices, expect, type Page, test } from "@playwright/test";
import { signIn, signUp } from "./support";

/** Records every request that writes, from now on: a POST to commands, an invite, a rename. */
function writes(page: Page): string[] {
  const seen: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET")
      seen.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  return seen;
}

async function createHousehold(page: Page, name = "WG Küche"): Promise<string> {
  await signUp(page);
  await expect(
    page.getByRole("heading", { name: "Dein Geld gehört dir, nicht dem Biomüll." }),
  ).toBeVisible();
  const field = page.getByLabel("Haushalt anlegen");
  await expect(field).toHaveValue("Zuhause");
  await field.fill(name);
  await page.getByRole("button", { name: "Haushalt erstellen" }).click();
  await expect(page.getByRole("heading", { name: "Speis lernt von dir" })).toBeVisible();
  const me = await (await page.request.get("/api/me")).json();
  return me.main_household_id as string;
}

test("someone new fixes a sample receipt, and nothing of it reaches the stock", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["notifications"]);
  const householdId = await createHousehold(page);
  const sent = writes(page);

  await expect(page.getByRole("img", { name: "Schritt 2 von 4" })).toBeVisible();
  await expect(page.getByRole("img", { name: "Beispiel-Kassenbon" })).toContainText(
    "MEERSALZSCHINKEN",
  );
  await page.getByRole("button", { name: "Bon prüfen" }).click();

  const list = page.getByRole("region", { name: "Kassenbon" });
  await expect(list.getByText(/Speis hat eine Zeile falsch geraten/)).toBeVisible();
  await expect(list.getByText(/kennt Speis noch nicht/)).toBeHidden();
  await expect(list.getByRole("checkbox", { name: /^Milch · BIO VOLLMILCH 1L/ })).toBeChecked();
  const pickOther = list.getByRole("button", {
    name: /^Geraten, anderes Lebensmittel wählen: /,
  });
  await expect(pickOther).toHaveCount(1);

  // The wrong guess: salt for a ham line, fixed from the row's chip, which opens neither the
  // row's sheet nor its checkbox. The search starts with the line.
  await expect(pickOther).toHaveAccessibleName(
    "Geraten, anderes Lebensmittel wählen: Salz · MEERSALZSCHINKEN",
  );
  await pickOther.click();
  await expect(page.getByRole("dialog", { name: "MEERSALZSCHINKEN" })).toHaveCount(0);
  await expect(list.getByRole("checkbox", { name: /^Salz · MEERSALZSCHINKEN/ })).toBeChecked();
  const other = page.getByRole("dialog", { name: "Anderes Lebensmittel wählen" });
  await expect(other.getByText("Auf dem Bon: MEERSALZSCHINKEN")).toBeVisible();
  await expect(other.getByRole("searchbox")).toHaveValue("MEERSALZSCHINKEN");
  await other
    .getByRole("button", { name: /^Schinken Wurst & Aufschnitt/ })
    .first()
    .click();
  await expect(other).toBeHidden();
  await expect(page.getByRole("dialog", { name: "MEERSALZSCHINKEN" })).toHaveCount(0);
  await expect(list.getByRole("checkbox", { name: /^Schinken · MEERSALZSCHINKEN/ })).toBeChecked();
  await expect(pickOther).toHaveCount(0);

  // The unknown line: its words find nothing, so the search starts empty, and feta is typed.
  await list.getByRole("button", { name: /^PATROS NATUR 150G/ }).click();
  const picker = page.getByRole("dialog", { name: "Welches Lebensmittel ist das?" });
  await expect(picker.getByText("Auf dem Bon: PATROS NATUR 150G")).toBeVisible();
  await expect(picker.getByRole("searchbox")).toHaveValue("");
  await expect(picker.getByRole("button", { name: /als neues Lebensmittel/ })).toHaveCount(0);
  await picker.getByRole("searchbox").fill("Feta");
  await picker
    .getByRole("button", { name: /^Feta Käse/ })
    .first()
    .click();
  await expect(list.getByRole("checkbox", { name: /^Feta · PATROS NATUR 150G/ })).toBeChecked();
  await expect(list.getByText("Braucht ein Lebensmittel")).toBeHidden();
  await list.getByRole("button", { name: "Fertig" }).click();

  await expect(page.getByRole("heading", { name: "So lernt Speis dazu" })).toBeVisible();
  const taught = page.getByRole("list").filter({ hasText: "MEERSALZSCHINKEN" });
  await expect(taught.getByRole("listitem")).toHaveText([
    /MEERSALZSCHINKEN.*Schinken/,
    /PATROS NATUR 150G.*Feta/,
  ]);
  expect(sent).toEqual([]);
  const stock = await (await page.request.get(`/api/households/${householdId}/stock`)).json();
  expect(stock.lots).toEqual([]);
  await page.getByRole("button", { name: "Weiter" }).click();

  await expect(page.getByRole("heading", { name: "Wer wohnt noch bei dir?" })).toBeVisible();
  await page.getByRole("button", { name: "Ich wohne allein" }).click();
  await expect(page.getByRole("heading", { name: "Erinnerungen zu deinen Zeiten" })).toBeVisible();
  await expect(page.getByRole("img", { name: "Schritt 4 von 4" })).toBeVisible();
  await page.getByRole("button", { name: "17:00" }).click();
  await expect(page.getByRole("img", { name: "Beispiel-Mitteilung" })).toContainText("17:00");
  await page.getByRole("button", { name: "Mitteilungen erlauben" }).click();

  await expect(page).toHaveURL(`/h/${householdId}`);
  expect(sent.filter((write) => write.endsWith("/invites"))).toEqual([]);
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
  await expect(page).toHaveURL(`/h/${householdId}`);
});

test("someone alone in a new household invites the others, and a code is made only on the tap", async ({
  page,
}) => {
  await createHousehold(page);
  await page.getByRole("button", { name: "Überspringen" }).click();

  await expect(page.getByRole("heading", { name: "Wer wohnt noch bei dir?" })).toBeVisible();
  await expect(page.getByRole("img", { name: "Schritt 3 von 4" })).toBeVisible();
  await expect(page.getByText(/denselben Vorrat und dieselbe Einkaufsliste/)).toBeVisible();
  await expect(page.getByText("Einladungscode")).toBeHidden();
  const created = page.waitForResponse(
    (response) => response.url().endsWith("/invites") && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Jemanden einladen" }).click();
  const { code, last_day } = await (await created).json();
  await expect(page.getByText(code)).toBeVisible();
  // The server names the household's next day, which a browser west of the household can see
  // as two days away.
  const today = await page.evaluate(() => new Date().toLocaleDateString("sv"));
  const days = (Date.parse(last_day) - Date.parse(today)) / 86_400_000;
  const day = days === 1 ? "morgen" : `in ${days} Tagen`;
  await expect(
    page.getByText(`Alle mit dem Link können bis ${day}, 24 Uhr beitreten.`),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Link teilen" })).toBeVisible();
  await page.getByRole("button", { name: "Weiter" }).click();
  await expect(page.getByRole("heading", { name: "Erinnerungen zu deinen Zeiten" })).toBeVisible();

  const preview = await page.request.get(`/api/invites/${code}`);
  expect(preview.ok()).toBe(true);
});

test("an invite that cannot be made offline says so, and the steps go on", async ({ page }) => {
  await createHousehold(page);
  await page.getByRole("button", { name: "Überspringen" }).click();
  await page.route("**/invites", (route) => route.abort("internetdisconnected"));
  await page.getByRole("button", { name: "Jemanden einladen" }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "Code ließ sich nicht erstellen. Bist du online?",
  );
  await page.getByRole("button", { name: "Später einladen" }).click();
  await expect(page.getByRole("heading", { name: "Erinnerungen zu deinen Zeiten" })).toBeVisible();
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
    guest.getByText("Diese Einladung ist abgelaufen. Frag nach einem neuen Code."),
  ).toBeVisible();
  await guest.getByRole("link", { name: "Zur App" }).click();
  await guest.getByLabel("Mit Einladungscode beitreten").fill(code.toLowerCase());
  await guest.getByRole("button", { name: "Beitreten" }).click();
  await expect(guest).toHaveURL(`/invite/${code.toLowerCase()}`);
  await expect(guest.getByText("Einladung in den Haushalt")).toBeVisible();
  await guest.getByRole("button", { name: "Beitreten" }).click();
  await expect(guest.getByRole("img", { name: "Schritt 1 von 3" })).toBeVisible();
  await guest.getByRole("button", { name: "Überspringen" }).click();
  // Whoever joined already shares a household, so the invite step is left out.
  await expect(guest.getByRole("heading", { name: "Speis auf den Home-Bildschirm" })).toBeVisible();
  await expect(guest.getByRole("img", { name: "Schritt 2 von 3" })).toBeVisible();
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
