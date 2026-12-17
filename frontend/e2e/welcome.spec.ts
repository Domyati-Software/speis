import { devices, expect, type Page, test } from "@playwright/test";
import { signIn, signUp, skipDemo, toHousehold } from "./support";

/** Records every request that writes, from now on: a POST to commands, an invite, a rename. */
function writes(page: Page): string[] {
  const seen: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET")
      seen.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  return seen;
}

async function createHousehold(page: Page) {
  const field = page.getByLabel("Haushalt anlegen");
  await expect(field).toHaveValue("Zuhause");
  await field.fill("WG Küche");
  await expect(page.getByText("WG Küche", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Haushalt erstellen" }).click();
}

test("the store logos scroll, pause and stay browsable with reduced motion", async ({ page }) => {
  await signUp(page);
  const stores = page.getByRole("list", { name: "Kassenbons von" });
  await expect(stores.getByRole("img", { name: "Flink" })).toHaveCount(1);
  const track = stores.locator("..");
  await expect(track).toHaveCSS("animation-name", "store-scroll");
  const animations = page.locator(".intro-total, .intro-beam");
  await expect(animations).toHaveCount(2);
  for (const animation of await animations.all()) {
    await expect(animation).toHaveCSS("animation-iteration-count", "1");
  }
  const pause = page.getByRole("button", { name: "Ladenlogos anhalten" });
  await expect(pause).toBeHidden();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(track).toHaveCSS("animation-name", "none");
  for (const animation of await animations.all()) {
    await expect(animation).toHaveCSS("animation-name", "none");
  }
  await stores.getByRole("img", { name: "Flink" }).scrollIntoViewIfNeeded();
  await expect(stores.getByRole("img", { name: "Flink" })).toBeInViewport();
  await page.getByRole("button", { name: "Ladenlogos weiterlaufen lassen" }).click();
  await expect(track).toHaveCSS("animation-duration", "32s");
  await expect(track).toHaveCSS("animation-play-state", "running");
  await pause.click();
  await expect(track).toHaveCSS("animation-play-state", "paused");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(page.getByRole("button", { name: /Ladenlogos/ })).toBeHidden();
  await expect(track).toHaveCSS("animation-play-state", "running");
});

test("someone new fixes a sample receipt, and nothing of it reaches the stock", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["notifications"]);
  await signUp(page);
  await expect(
    page.getByRole("heading", { name: "Vorräte im Blick. So einfach wie nie." }),
  ).toBeVisible();
  await expect(page.getByRole("definition")).toHaveText([
    /30Einzeleingaben/,
    /1Bon-Scan.*30 Artikel/s,
  ]);
  for (const grid of await page.locator(".intro-grid").all()) {
    await expect(grid.locator("span")).toHaveCount(30);
  }
  await expect(page.getByText(/Deutschland und Österreich/)).toBeVisible();
  await expect(page.getByLabel("Haushalt anlegen")).toHaveCount(0);
  await page.getByRole("button", { name: "Zeig mir, wie’s geht" }).click();
  await expect(page.getByRole("heading", { name: "Probier den Bon-Scan aus" })).toBeVisible();
  const me = await (await page.request.get("/api/me")).json();
  const householdId = me.main_household_id;

  const sent = writes(page);

  await expect(page.getByRole("img", { name: "Schritt 2 von 4" })).toBeVisible();
  await expect(page.getByRole("img", { name: "Beispiel-Kassenbon" })).toContainText(
    "MEERSALZSCHINKEN",
  );
  await page.getByRole("button", { name: "Beispielbon scannen" }).click();

  const list = page.getByRole("region", { name: "Kassenbon" });
  const fetaHint = list.getByText(/Patros ist eine Käsemarke/);
  const saltHint = list.getByText(/MEERSALZSCHINKEN ist Schinken, kein Salz/);
  await expect(list.getByText("Speis hat alle 7 Artikel gelesen")).toBeVisible();
  await expect(fetaHint).toBeHidden();
  await expect(saltHint).toBeHidden();
  await list.getByRole("button", { name: "4 Artikel prüfen" }).click();
  await expect(fetaHint).toBeVisible();
  await expect(saltHint).toBeHidden();

  // The unknown line: its words find nothing, so the search starts empty, and feta is typed.
  await list.getByRole("button", { name: /^PATROS NATUR 150G/ }).click();
  const picker = page.getByRole("dialog", { name: "Welches Lebensmittel ist das?" });
  await expect(picker.getByText("Auf dem Bon: PATROS NATUR 150G")).toBeVisible();
  await expect(picker.getByRole("searchbox")).toHaveValue("");
  await expect(picker.getByRole("button", { name: /als neues Lebensmittel/ })).toHaveCount(0);
  await picker.getByRole("searchbox").fill("Milch");
  await picker
    .getByRole("button", { name: /^Milch / })
    .first()
    .click();
  await expect(picker.getByRole("alert")).toContainText("Such nach Feta");
  await expect(picker.getByRole("alert")).toBeInViewport();
  await picker.getByRole("searchbox").fill("Feta");
  await expect(picker.getByRole("alert")).toBeHidden();
  const pickerTarget = picker.getByRole("button", { name: "Feta Käse", exact: true });
  await expect(pickerTarget).toHaveAccessibleDescription("Tipp hier, um Feta auszuwählen");
  await pickerTarget.click();
  await expect(fetaHint).toBeHidden();

  await expect(saltHint).toBeVisible();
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
  const other = page.getByRole("dialog", { name: "Anderes Lebensmittel wählen" });
  await expect(other.getByText("Auf dem Bon: MEERSALZSCHINKEN")).toBeVisible();
  await expect(other.getByRole("searchbox")).toHaveValue("MEERSALZSCHINKEN");
  const otherTarget = other.getByRole("button", {
    name: "Schinken Wurst & Aufschnitt",
    exact: true,
  });
  await expect(otherTarget).toHaveAccessibleDescription("Tipp hier, um Schinken auszuwählen");
  await otherTarget.click();
  await expect(other).toBeHidden();
  await expect(page.getByRole("dialog", { name: "MEERSALZSCHINKEN" })).toHaveCount(0);
  await list.getByRole("button", { name: /^WEINTRAUBEN GRÜN/ }).click();
  const create = picker.getByRole("button", { name: "„Weintrauben“ als neues Lebensmittel" });
  await expect(create).toHaveAccessibleDescription("Tipp hier, um Weintrauben anzulegen");
  await expect(picker.getByRole("button", { name: /^Weintrauben / })).toHaveCount(0);
  await create.click();
  const useFood = page.getByRole("button", { name: "Für Bon verwenden" });
  await expect(useFood).toBeDisabled();
  await page.getByRole("button", { name: "Grün", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Sorte" })).toHaveValue("Grün");
  await useFood.click();
  const grapes = list.getByRole("button", { name: /^Weintrauben · Grün/ });
  await expect(grapes.locator('[data-part="berry"]').first()).toHaveAttribute("fill", "#bcdb68");
  const sponge = list.getByRole("button", { name: "Kein Lebensmittel", exact: true });
  await expect(sponge).toHaveAccessibleDescription(/Spülschwamm/);
  await sponge.click();
  await expect(list.getByRole("button", { name: "Kein Lebensmittel · 1" })).toBeVisible();
  await expect(list.getByRole("checkbox")).toHaveCount(6);
  await expect(list.getByText("Braucht ein Lebensmittel")).toBeHidden();
  await expect(list.getByRole("checkbox", { name: /^Weintrauben · Grün/ })).toBeChecked();
  await expect(list.getByRole("checkbox", { name: /^Schinken · MEERSALZSCHINKEN/ })).toBeChecked();
  await expect(pickOther).toHaveCount(0);

  await expect(saltHint).toBeHidden();
  await expect(list.getByRole("checkbox", { name: /^Feta · PATROS NATUR 150G/ })).toBeChecked();
  await expect(list.getByRole("checkbox", { name: /^Milch · BIO VOLLMILCH 1L/ })).toBeChecked();
  await list.getByRole("button", { name: "Fertig" }).click();

  await expect(page.getByRole("heading", { name: "Speis Intelligence" })).toBeVisible();
  const recap = page.getByRole("img", { name: /Beim nächsten Scan dieses Bons.*4 Artikeln/ });
  await expect(recap).toBeVisible();
  await expect(recap.locator('[data-part="berry"]').first()).toHaveAttribute("fill", "#bcdb68");
  await expect(page.getByRole("heading", { name: "Deine Checkliste für den Bon" })).toBeVisible();
  await expect(recap.getByText("0", { exact: true })).toBeVisible();
  const scanDuration = await recap.evaluate(async (element) => {
    const sweep = element
      .getAnimations({ subtree: true })
      .find((animation) => animation.playState === "running");
    if (!sweep) throw new Error("Expected the radar to be scanning");
    const duration = sweep.effect?.getComputedTiming().activeDuration;
    if (duration !== 5000) return duration;
    await sweep.finished;
    return duration;
  });
  expect(scanDuration).toBe(5000);
  await expect(recap.getByText("0", { exact: true })).toBeVisible();
  await expect(page.getByRole("listitem")).toHaveText([
    /Lebensmittel zuordnen.*PATROS NATUR 150G.*Feta/,
    /Vorschläge prüfen.*MEERSALZSCHINKEN.*Schinken/,
    /Lebensmittel anlegen.*WEINTRAUBEN GRÜN 500G.*Weintrauben · Grün/,
    /Haushaltsartikel überspringen.*SPÜLSCHWAMM.*Kein Lebensmittel/,
    /Zum Vorrat hinzufügen.*Hinzufügen/,
  ]);
  expect(sent).toEqual([]);
  const stock = await (await page.request.get(`/api/households/${householdId}/stock`)).json();
  expect(stock.lots).toEqual([]);
  await page.getByRole("button", { name: "Weiter" }).click();

  await expect(page.getByRole("heading", { name: "So kommt dein Bon in Speis" })).toBeVisible();
  for (const name of [
    "Kassenbon fotografieren",
    "eBon als PDF hochladen",
    "Per E-Mail weiterleiten",
  ]) {
    await expect(page.getByRole("heading", { name })).toBeVisible();
  }
  await page.getByRole("button", { name: "Weiter" }).click();

  await expect(page.getByRole("heading", { name: "Erinnerungen zu deinen Zeiten" })).toBeVisible();
  await expect(page.getByRole("img", { name: "Schritt 3 von 4" })).toBeVisible();
  await page.getByRole("button", { name: "17:00" }).click();
  await expect(page.getByRole("img", { name: "Beispiel-Mitteilung" })).toContainText("17:00");
  await page.getByRole("button", { name: "Mitteilungen erlauben" }).click();

  await expect(page.getByRole("img", { name: "Schritt 4 von 4" })).toBeVisible();
  await createHousehold(page);
  await expect(page.getByRole("heading", { name: "Wer wohnt noch bei dir?" })).toBeVisible();
  await page.getByRole("button", { name: "Überspringen" }).click();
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

test("skipping the guide restores normal food search without saving practice edits", async ({
  page,
}) => {
  await signUp(page);
  await page.getByRole("button", { name: "Zeig mir, wie’s geht" }).click();
  const sent = writes(page);
  await page.getByRole("button", { name: "Beispielbon scannen" }).click();
  const list = page.getByRole("region", { name: "Kassenbon" });
  await list.getByRole("button", { name: "4 Artikel prüfen" }).click();
  await list.getByRole("button", { name: "Anleitung überspringen" }).click();
  await list.getByRole("button", { name: /^WEINTRAUBEN GRÜN/ }).click();
  const picker = page.getByRole("dialog", { name: "Welches Lebensmittel ist das?" });
  await picker.getByRole("searchbox").fill("Weintrauben");
  await picker
    .getByRole("button", { name: /^Weintrauben / })
    .first()
    .click();
  await expect(list.getByRole("checkbox", { name: /^Weintrauben/ })).toBeChecked();
  expect(sent).toEqual([]);
});

test("home replays just the receipt and lets a solo owner finish inviting", async ({ page }) => {
  const id = await signIn(page);
  const home = new URL(`/h/${id}`, page.url()).href;
  const replay = page.getByRole("link", { name: "Bon-Scan üben" });
  const invite = page.getByRole("link", { name: "Jemanden einladen" });
  await expect(invite).toBeVisible();
  const sent = writes(page);
  await replay.click();
  await page.getByRole("button", { name: "Beispielbon scannen" }).click();
  await expect(page.getByText("Speis hat alle 7 Artikel gelesen")).toBeVisible();
  await page.getByRole("button", { name: "Kassenbon schließen", exact: true }).click();
  await page.getByRole("button", { name: "Überspringen" }).click();
  await expect(page).toHaveURL(home);
  await invite.click();
  await expect(page.getByRole("heading", { name: "Wer wohnt noch bei dir?" })).toBeVisible();
  expect(sent).toEqual([]);
  await page.getByRole("button", { name: "Jemanden einladen" }).click();
  await expect(page.getByRole("button", { name: "Link teilen" })).toBeVisible();
  await page.getByRole("button", { name: "Weiter" }).click();
  await expect(page).toHaveURL(home);
  await expect(replay).toBeVisible();
  await expect(invite).toBeHidden();
  await page.reload();
  await expect(replay).toBeVisible();
  await expect(invite).toBeHidden();
});

test("someone alone in a new household invites the others, and a code is made only on the tap", async ({
  page,
}) => {
  await signUp(page);
  await toHousehold(page);
  await createHousehold(page);

  await expect(page.getByRole("heading", { name: "Wer wohnt noch bei dir?" })).toBeVisible();
  await expect(page.getByRole("img", { name: "Schritt 4 von 4" })).toBeVisible();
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
  await expect(page).toHaveURL(/\/h\/[0-9a-f-]+$/);

  const preview = await page.request.get(`/api/invites/${code}`);
  expect(preview.ok()).toBe(true);
});

test("an invite that cannot be made offline says so, and the steps go on", async ({ page }) => {
  await signUp(page);
  await toHousehold(page);
  await createHousehold(page);
  await page.route("**/invites", (route) => route.abort("internetdisconnected"));
  await page.getByRole("button", { name: "Jemanden einladen" }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "Code ließ sich nicht erstellen. Bist du online?",
  );
  await page.getByRole("button", { name: "Später einladen" }).click();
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
  await skipDemo(guest);
  await expect(guest.getByRole("heading", { name: "Speis auf den Home-Bildschirm" })).toBeVisible();
  await expect(guest.getByRole("img", { name: "Schritt 3 von 5" })).toBeVisible();
  await guest.getByRole("button", { name: "Später, im Browser weiter" }).click();
  await guest.getByRole("button", { name: "Nicht jetzt" }).click();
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
