import { devices, expect, type Page, test } from "@playwright/test";
import { settledShot, signIn, signUp, skipDemo, toHousehold } from "./support";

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
  await expect(page.getByText("E2E's Zuhause", { exact: true })).toBeVisible();
  await expect(page.getByRole("textbox")).toHaveCount(1);
  await expect(page.getByLabel("Mit Einladungscode beitreten")).toBeVisible();
  await page.getByRole("button", { name: "Haushalt erstellen" }).click();
}

test("the language chosen on the welcome screen is saved for the account", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await signUp(page);
  const english = page.getByRole("button", { name: "English", exact: true });
  await expect(page.getByRole("button", { name: "Deutsch" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await english.click();
  await expect(page.getByRole("heading", { name: "42 items. One receipt scan." })).toBeVisible();
  await expect(page.getByText("42 items", { exact: true })).toHaveCount(2);
  await expect(page.locator(".intro-beam")).toHaveCSS("animation-duration", "6s");
  await expect(english).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Show me how" }).click();
  await expect(page.getByRole("heading", { name: "Try it with our sample receipt" })).toBeVisible();
  const useSample = page.getByRole("button", { name: "Scan the sample receipt" });
  await expect(useSample).toBeVisible();
  await expect
    .poll(async () => (await (await page.request.get("/api/me")).json()).locale)
    .toBe("en");
  await page.reload();
  await expect(useSample).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await page.getByRole("button", { name: "Skip", exact: true }).click();
  await page.getByRole("button", { name: "Create household" }).click();
  await page.getByRole("button", { name: "Skip", exact: true }).click();
  await expect(page).toHaveURL(/\/h\/[0-9a-f-]+$/);
  expect((await (await page.request.get("/api/me")).json()).households[0].name).toBe("E2E's Home");
});

test("a long first name wraps above the intro heading on a narrow phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await signUp(page, `AlexandriaCatherine ${crypto.randomUUID().slice(0, 8)}`);
  const greeting = page.getByText("Willkommen, AlexandriaCatherine", { exact: true });
  await expect(greeting).toBeInViewport({ ratio: 1 });
  const text = await greeting.evaluate(async (el) => {
    await document.fonts.ready;
    const range = document.createRange();
    range.selectNodeContents(el);
    return {
      lines: range.getClientRects().length,
      fits: el.scrollWidth <= el.clientWidth,
      bottom: range.getBoundingClientRect().bottom,
    };
  });
  expect(text.lines).toBeGreaterThan(1);
  expect(text.fits).toBe(true);
  const heading = page.getByRole("heading", { level: 1 });
  expect(text.bottom).toBeLessThan(await heading.evaluate((el) => el.getBoundingClientRect().top));
});

test("the intro remembers the chosen theme across reloads", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await signUp(page);
  await page.getByRole("button", { name: "Hellen Modus aktivieren" }).click();
  await expect(page.getByRole("main")).toHaveCSS("background-color", "rgb(248, 248, 243)");
  await page.reload();
  await page.getByRole("button", { name: "Dunklen Modus aktivieren" }).click();
  await expect(page.getByRole("main")).toHaveCSS("background-color", "rgb(21, 26, 23)");
});

test("a pending update leaves the welcome navigation usable", async ({ page }) => {
  await page.route("/version.json", (route) => route.fulfill({ json: { id: "newer" } }));
  await signUp(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.getByRole("button", { name: "Zeig mir, wie’s geht" }).click();
  await expect(page.getByRole("button", { name: "Neu laden" })).toBeHidden();
  await page.getByRole("button", { name: "Zurück", exact: true }).tap();
  await skipDemo(page);
  await expect(page.getByRole("heading", { name: "Dein Haushalt" })).toBeVisible();
});

test("receipt practice offers a retry when only the food catalog failed", async ({ page }) => {
  const catalog = /\/foods$/;
  await page.route(catalog, (route) => route.abort());
  await signUp(page);
  await page.getByRole("button", { name: "Zeig mir, wie’s geht" }).click();
  const retry = page.getByRole("button", { name: "Erneut versuchen" });
  await expect(retry).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole("button", { name: "Zurück", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Überspringen" })).toBeVisible();
  await page.unroute(catalog);
  await retry.click();
  await expect(page.getByRole("button", { name: "Beispielbon scannen" })).toBeEnabled();
});

async function renameStarter(page: Page) {
  const id = (await (await page.request.get("/api/me")).json()).main_household_id;
  const rename = await page.request.patch(`/api/households/${id}`, {
    headers: { origin: new URL(page.url()).origin },
    data: { name: "Garden flat" },
  });
  await expect(rename).toBeOK();
  return id;
}

test("retrying household setup preserves the owner's saved name", async ({ page }) => {
  await signUp(page);
  const account = async () => (await page.request.get("/api/me")).json();
  await renameStarter(page);
  await page.reload();
  await toHousehold(page);
  await expect(page.getByText("Garden flat", { exact: true })).toBeVisible();
  await page.route("/api/me", (route) =>
    route.request().method() === "PUT" ? route.fulfill({ status: 503 }) : route.continue(),
  );
  const create = page.getByRole("button", { name: "Haushalt erstellen" });
  await create.click();
  await expect(page.getByRole("alert")).toBeVisible();
  expect(await account()).toMatchObject({
    onboarded: false,
    households: [{ name: "Garden flat" }],
  });
  await page.unroute("/api/me");
  await create.click();
  await expect(page.getByRole("heading", { name: "Wer wohnt noch bei dir?" })).toBeVisible();
  expect(await account()).toMatchObject({ onboarded: true, households: [{ name: "Garden flat" }] });
});

test("a new household has its chosen name at once, before it is read again", async ({ page }) => {
  await signUp(page);
  await toHousehold(page);
  await expect(page.getByText("E2E's Zuhause", { exact: true })).toBeVisible();
  const reads: (() => void)[] = [];
  await page.route(/\/api\/households\/[0-9a-f-]+$/, async (route) => {
    await new Promise<void>((resolve) => reads.push(resolve));
    await route.continue();
  });
  await page.getByRole("button", { name: "Haushalt erstellen" }).click();
  await page.getByRole("button", { name: "Überspringen" }).click();
  await page.getByRole("link", { name: "Haushalt und Einstellungen" }).click();
  const title = page.getByRole("heading", { level: 1 });
  await expect(page.getByRole("link", { name: /^Mitglieder/ })).toBeVisible();
  await expect(title).toHaveText("E2E's Zuhause", { timeout: 1000 });
  expect(reads.length).toBeGreaterThan(0);
  for (const read of reads) read();
  await expect(title).toHaveText("E2E's Zuhause");
});

test("household setup can retry after losing the connection", async ({ page }) => {
  const household = /\/api\/households\/[^/]+$/;
  await page.route(household, (route) => route.abort());
  await signUp(page);
  await page.getByRole("button", { name: "Zeig mir, wie’s geht" }).click();
  const retry = page.getByRole("button", { name: "Erneut versuchen" });
  await expect(retry).toBeVisible({ timeout: 15000 });
  await page.unroute(household);
  await retry.click();
  await expect(page.getByRole("button", { name: "Beispielbon scannen" })).toBeEnabled();
});

test.describe("desktop welcome", () => {
  test.use({ hasTouch: false });

  test("store logos still move with reduced motion and can be paused by keyboard", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await signUp(page);
    await expect(page.getByRole("button", { name: "Zeig mir, wie’s geht" })).toBeInViewport({
      ratio: 1,
    });
    const stores = page.getByRole("list", { name: "Kassenbons von" });
    await expect(stores.getByRole("img", { name: "Flink" })).toHaveCount(1);
    const track = stores.locator("..");
    await expect(track).toHaveCSS("animation-name", "store-scroll");
    await expect(track).toHaveCSS("animation-duration", "32s");
    await expect(track).toHaveCSS("animation-iteration-count", "infinite");
    await expect(page.locator(".intro-beam")).toHaveCSS("animation-name", "none");
    await expect(page.locator(".intro-total")).toHaveCSS("opacity", "1");
    await expect(track).toHaveCSS("animation-play-state", "running");
    const pause = page.getByRole("button", { name: "Ladenlogos anhalten" });
    await expect(pause).toHaveCSS("opacity", "0");
    await track.locator("..").hover();
    await expect(pause).toHaveCSS("opacity", "1");
    await page.mouse.move(0, 0);
    await pause.focus();
    await expect(pause).toHaveCSS("opacity", "1");
    await pause.press("Enter");
    await expect(track).toHaveCSS("animation-play-state", "paused");
    await page.getByRole("button", { name: "Ladenlogos weiterlaufen lassen" }).press("Enter");
    await expect(track).toHaveCSS("animation-play-state", "running");
  });
});

test.describe("phone welcome", () => {
  const { userAgent, viewport, isMobile } = devices["Pixel 5"];
  test.use({ userAgent, viewport, isMobile });

  test("store logos can be paused and resumed with reduced motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await signUp(page);
    const track = page.getByRole("list", { name: "Kassenbons von" }).locator("..");
    await expect(track).toHaveCSS("animation-play-state", "running");
    await page.getByRole("button", { name: "Ladenlogos anhalten" }).click();
    await expect(track).toHaveCSS("animation-play-state", "paused");
    await page.getByRole("button", { name: "Ladenlogos weiterlaufen lassen" }).click();
    await expect(track).toHaveCSS("animation-play-state", "running");
  });
});

test("someone new fixes a sample receipt, and nothing of it reaches the stock", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["notifications"]);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signUp(page);
  await expect(page.getByRole("heading", { name: "42 Artikel. Ein Bon-Scan." })).toBeVisible();
  const preview = page.getByRole("img", { name: /Speis erkennt 42 Artikel auf einem Bon/ });
  await expect(preview).toBeVisible();
  await expect(preview.getByText("42 Artikel", { exact: true })).toHaveCount(2);
  await expect(preview.locator(".intro-food")).toHaveCount(3);
  for (const food of ["Milch", "Tomaten", "Joghurt"]) {
    await expect(preview.getByText(food, { exact: true })).toHaveCount(1);
  }
  await expect(page.getByText(/Deutschland und Österreich/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Haushalt erstellen" })).toHaveCount(0);
  await page.getByRole("button", { name: "Zeig mir, wie’s geht" }).click();
  await expect(
    page.getByRole("heading", { name: "Probier’s mit unserem Beispielbon" }),
  ).toBeVisible();
  const me = await (await page.request.get("/api/me")).json();
  const householdId = me.main_household_id;

  const sent = writes(page);

  await expect(page.getByRole("img", { name: "Schritt 2 von 3" })).toBeVisible();
  await settledShot(page, "practice-intro");
  await expect(page.getByRole("button", { name: "Zurück", exact: true })).toBeVisible();
  const sample = page.getByRole("img", { name: "Beispiel-Kassenbon" });
  await expect(sample).toContainText("KÄSEKUCHEN");
  await expect(sample).toContainText("KORNMARKT");
  await expect(sample.locator("li")).toHaveCount(11);
  await expect(sample).toContainText(/SUMME EUR\s*20,59/);
  const initialSize = page.viewportSize();
  for (const size of [
    { width: 320, height: 640 },
    { width: 360, height: 760 },
  ]) {
    await page.setViewportSize(size);
    await expect(sample).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("button", { name: "Beispielbon scannen" })).toBeInViewport({
      ratio: 1,
    });
    await expect(page.getByRole("button", { name: "Überspringen" })).toBeInViewport({ ratio: 1 });
    // Nothing scrolls: the whole step fits beside the receipt.
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(size.height);
  }
  if (initialSize) await page.setViewportSize(initialSize);
  await page.getByRole("button", { name: "Beispielbon scannen" }).click();

  const list = page.getByRole("region", { name: "Kassenbon" });
  const orangeJuiceHint = list.getByText(/ORANG\.SFT steht für Orangensaft/);
  const cakeHint = list.getByText("Käsekuchen oder Käse?");
  await expect(
    list.getByRole("heading", { name: "Speis hat 7 von 11 Artikeln erkannt" }),
  ).toBeVisible();
  await expect(orangeJuiceHint).toBeHidden();
  await expect(cakeHint).toBeHidden();
  await settledShot(page, "practice-recognized");
  await list.getByRole("button", { name: "4 Artikel prüfen" }).click();
  await expect(orangeJuiceHint).toBeVisible();
  await expect(cakeHint).toBeHidden();

  await list.getByRole("button", { name: /^ORANG\.SFT 1L/ }).click();
  const picker = page.getByRole("dialog", { name: "Welches Lebensmittel ist das?" });
  await expect(picker.getByText("Auf dem Bon: ORANG.SFT 1L")).toBeVisible();
  await expect(picker.getByRole("searchbox")).toHaveValue("");
  await expect(picker.getByRole("searchbox")).toHaveAccessibleDescription(
    "Gib „Orangensaft“ ins Suchfeld ein.",
  );
  await expect(picker.getByRole("status")).toBeInViewport();
  await expect(picker.getByRole("heading", { name: "Häufig" })).toBeHidden();
  await expect(picker.getByRole("button", { name: /als neues Lebensmittel/ })).toHaveCount(0);
  await picker.getByRole("searchbox").fill("Milch");
  await picker
    .getByRole("button", { name: /^Milch / })
    .first()
    .click();
  await expect(picker.getByRole("alert")).toContainText("Gib „Orangensaft“ ins Suchfeld ein");
  await expect(picker.getByRole("alert")).toBeInViewport();
  await picker.getByRole("searchbox").fill("Orangensaft");
  await expect(picker.getByRole("alert")).toBeHidden();
  const pickerTarget = picker.getByRole("button", {
    name: "Orangensaft Alkoholfreie Getränke · Vorrat Passend",
    exact: true,
  });
  await expect(pickerTarget).toHaveAccessibleDescription("Tipp in der Liste auf „Orangensaft“.");
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 360, height: 480 });
  await pickerTarget.click();
  await expect(orangeJuiceHint).toBeHidden();

  await expect(cakeHint).toBeVisible();
  const pickOther = list.getByRole("button", {
    name: /^Lebensmittel ändern: /,
  });
  await expect(pickOther).toBeInViewport();
  if (viewport) await page.setViewportSize(viewport);

  // The wrong guess: cheese for cheesecake, fixed from the row's chip, which opens neither the
  // row's sheet nor its checkbox. The search starts with the line.
  await expect(pickOther).toHaveAccessibleName("Lebensmittel ändern: Käse · KÄSEKUCHEN");
  await pickOther.click();
  await expect(page.getByRole("dialog", { name: "KÄSEKUCHEN" })).toHaveCount(0);
  const other = page.getByRole("dialog", { name: "Anderes Lebensmittel wählen" });
  await expect(other.getByText("Auf dem Bon: KÄSEKUCHEN")).toBeVisible();
  await expect(other.getByRole("searchbox")).toHaveValue("KÄSEKUCHEN");
  const otherTarget = other.getByRole("button", {
    name: "Kuchen Kuchen & süßes Gebäck · Vorrat Passend",
    exact: true,
  });
  await expect(otherTarget).toHaveAccessibleDescription("Tipp in der Liste auf „Kuchen“.");
  await otherTarget.click();
  await expect(other).toBeHidden();
  await expect(page.getByRole("dialog", { name: "KÄSEKUCHEN" })).toHaveCount(0);
  const grapeRow = list.getByRole("button", { name: /^WEINTRAUBEN GRÜN/ });
  await grapeRow.click();
  const create = picker.getByRole("button", { name: "„Weintrauben“ als neues Lebensmittel" });
  await expect(create).toHaveAccessibleDescription(
    "Tipp auf „Weintrauben“ als neues Lebensmittel.",
  );
  await expect(picker.getByRole("button", { name: /^Weintrauben / })).toHaveCount(0);
  await picker.getByRole("button", { name: "Schließen" }).click();
  await grapeRow.click();
  await create.click();
  await page.getByRole("button", { name: "Zurück zum Kassenbon", exact: true }).click();
  await grapeRow.click();
  await create.click();
  const useFood = page.getByRole("button", { name: "Für Bon verwenden" });
  await expect(useFood).toBeDisabled();
  const green = page.getByRole("button", { name: "Grün", exact: true });
  await expect(green).toHaveAccessibleDescription(/Tipp auf die grüne Schaltfläche „Grün“/);
  await expect(green).toBeInViewport();
  await green.click();
  await expect(green).toHaveAttribute("aria-pressed", "true");
  await expect(useFood).toBeEnabled();
  await green.click();
  await expect(useFood).toBeEnabled();
  await expect(page.getByRole("button", { name: "Kategorie hinzufügen" })).toHaveCount(0);
  await expect(page.locator("#new-product-category")).toHaveCount(0);
  await useFood.click();
  const grapes = list.getByRole("button", { name: /^Weintrauben · Grün/ });
  await expect(grapes.locator('[data-part="berry"]').first()).toHaveAttribute("fill", "#bcdb68");
  const sponge = list.getByRole("button", { name: "Kein Lebensmittel", exact: true });
  await expect(sponge).toHaveAccessibleDescription(/Spülschwamm/);
  await sponge.click();
  await expect(list.getByRole("button", { name: "Kein Lebensmittel · 1" })).toBeVisible();
  await expect(list.getByRole("checkbox")).toHaveCount(10);
  await expect(list.getByText("Braucht ein Lebensmittel")).toBeHidden();
  await expect(list.getByRole("checkbox", { name: /^Weintrauben · Grün/ })).toBeChecked();
  await expect(list.getByRole("checkbox", { name: /^Kuchen · KÄSEKUCHEN/ })).toBeChecked();
  await expect(pickOther).toHaveCount(0);

  await expect(cakeHint).toBeHidden();
  await expect(list.getByRole("checkbox", { name: /^Orangensaft · ORANG\.SFT 1L/ })).toBeChecked();
  await expect(list.getByRole("checkbox", { name: /^Milch · BIO VOLLMILCH 1L/ })).toBeChecked();
  await expect(list.getByRole("region", { name: "So geht’s" })).toHaveCount(0);
  // A row says it is remembered only where the person taught Speis something.
  const remembered = list.getByRole("listitem").filter({ hasText: "Gemerkt für den nächsten Bon" });
  await expect(remembered).toHaveText([/^Kuchen/, /^Orangensaft/, /^Weintrauben/]);
  await settledShot(page, "practice-review");
  await list.getByRole("button", { name: "Fertig" }).click();

  await expect(page.getByText("Speis Intelligence", { exact: true })).toBeVisible();
  const takeaway = page.getByRole("heading", { name: "Einmal korrigieren. Speis merkt es sich." });
  await expect(takeaway).toBeVisible();
  // The picture is the lesson: each corrected line as Speis read it today and reads it next time.
  const recap = page.getByRole("table", {
    name: /Beim nächsten Scan dieses Bons.*4 Artikeln/,
  });
  await expect(recap.getByRole("columnheader")).toHaveText(["Heute", "Nächstes Mal"]);
  // This spec runs with reduced motion: the underline stands there, undrawn.
  await expect(page.locator(".recap-underline")).toHaveCSS("animation-name", "none");
  await expect(recap.locator("tbody tr")).toHaveText([
    /ORANG\.SFT 1L.*Nicht erkannt.*Orangensaft/,
    /KÄSEKUCHEN.*Geraten: Käse.*Kuchen/,
    /WEINTRAUBEN GRÜN 500G.*Nicht erkannt.*Weintrauben · Grün/,
    /SPÜLSCHWAMM.*Nicht erkannt.*Kein Lebensmittel/,
  ]);
  await expect(
    recap.locator("tbody tr").nth(2).locator('[data-part="berry"]').first(),
  ).toHaveAttribute("fill", "#bcdb68");
  await expect(recap.locator("tfoot td")).toHaveText(["4 korrigiert", "0 zu prüfen"]);
  await expect(
    page.getByText("Was du heute korrigierst, erkennt Speis beim nächsten Bon von allein."),
  ).toBeVisible();
  await settledShot(page, "practice-learned");
  const checklist = page.getByText("Deine Checkliste für den Bon");
  await expect(checklist).toBeVisible();
  await expect(page.getByRole("listitem")).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 520 });
  await settledShot(page, "practice-learned-small");
  await expect(takeaway).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("img", { name: "Schritt 2 von 3" })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "Weiter" })).toBeInViewport({ ratio: 1 });
  if (viewport) await page.setViewportSize(viewport);
  await checklist.click();
  await expect(page.getByRole("listitem")).toHaveText([
    /Lebensmittel zuordnen.*ORANG\.SFT 1L.*Orangensaft/,
    /Vorschläge prüfen.*KÄSEKUCHEN.*Kuchen/,
    /Lebensmittel anlegen.*WEINTRAUBEN GRÜN 500G.*Weintrauben · Grün/,
    /Haushaltsartikel überspringen.*SPÜLSCHWAMM.*Kein Lebensmittel/,
    /Zum Vorrat hinzufügen.*Hinzufügen/,
  ]);
  await checklist.click();
  expect(sent).toEqual([]);
  const stock = await (await page.request.get(`/api/households/${householdId}/stock`)).json();
  expect(stock.lots).toEqual([]);
  await page.getByRole("button", { name: "Weiter" }).click();

  await expect(page.getByRole("img", { name: "Schritt 3 von 3" })).toBeVisible();
  await createHousehold(page);
  await expect(page.getByRole("heading", { name: "Wer wohnt noch bei dir?" })).toBeVisible();
  await page.getByRole("button", { name: "Überspringen" }).click();
  await expect(page).toHaveURL(`/h/${householdId}`);
  expect(sent.filter((write) => write.endsWith("/invites"))).toEqual([]);
  await page.getByRole("link", { name: "Haushalt und Einstellungen" }).click();
  const householdName = page.getByRole("heading", { level: 1 });
  await expect(householdName).toHaveText("E2E's Zuhause");
  await page.getByRole("button", { name: "Haushalt umbenennen" }).click();
  await page.getByLabel("Name des Haushalts").fill("WG Küche");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(householdName).toHaveText("WG Küche");
  const reminder = page.getByRole("link", { name: /^Mitteilungen/ });
  await expect(reminder).toContainText("Täglich um 08:00");
  await reminder.click();
  await page.getByRole("button", { name: "Uhrzeit hinzufügen" }).click();
  await page.getByLabel("Uhrzeit wählen").fill("17:00");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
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
  const start = page.getByRole("button", { name: "Zeig mir, wie’s geht" });
  const startBox = await start.boundingBox();
  if (!startBox) throw new Error("Missing welcome button");
  await start.tap();
  const sent = writes(page);
  const skip = page.getByRole("button", { name: "Überspringen" });
  const showItems = page.getByRole("button", { name: "Beispielbon scannen" });
  await expect(showItems).toBeEnabled();
  await expect(skip).toBeInViewport({ ratio: 1 });
  expect(await skip.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThan(startBox.y);
  // The footer ignores taps while the step settles; enabled alone does not mean tappable yet.
  await expect(showItems.locator("xpath=ancestor::*[@inert]")).toHaveCount(0);
  // A second tap in the same spot should open the sample, never skip it.
  await page.touchscreen.tap(startBox.x + startBox.width / 2, startBox.y + startBox.height / 2);
  const list = page.getByRole("region", { name: "Kassenbon" });
  const review = list.getByRole("button", { name: "4 Artikel prüfen" });
  const reviewTop = await review.evaluate((el) => el.getBoundingClientRect().top);
  await review.tap();
  const skipGuide = list.getByRole("button", { name: "Anleitung überspringen" });
  await expect(skipGuide).toBeInViewport({ ratio: 1 });
  expect(await skipGuide.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThan(
    reviewTop,
  );
  await skipGuide.tap();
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

test("analytics tell a skipped practice from a finished one", async ({ page }) => {
  await page.route("**/api/analytics/config", (route) =>
    route.fulfill({
      json: { enabled: true, api_key: "e2e", api_host: "https://analytics.invalid" },
    }),
  );
  // PostHog itself drops the events of a headless browser, so record what the app hands it.
  await page.route(/\/posthog-js\.js/, (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `
        const idle = () => {};
        let id = "";
        window.captured = [];
        export default {
          init: idle, reset: idle, opt_in_capturing: idle, opt_out_capturing: idle,
          identify: (user) => { id = user; },
          get_distinct_id: () => id,
          get_session_id: () => "",
          capture: (event, properties) => window.captured.push({ event, ...properties }),
        };`,
    }),
  );
  const practices = () =>
    page.evaluate(() =>
      (window as unknown as { captured: { event: string; step?: string }[] }).captured.filter(
        ({ event, step }) => event === "onboarding_step_completed" && step === "demo",
      ),
    );
  const completed = { event: "onboarding_step_completed", step: "demo" };
  await signUp(page);
  await skipDemo(page);
  await expect.poll(practices).toEqual([{ ...completed, outcome: "skipped" }]);

  // Leaving the guide is not leaving the practice.
  await page.getByRole("button", { name: "Zurück", exact: true }).click();
  await page.getByRole("button", { name: "Beispielbon scannen" }).click();
  const list = page.getByRole("region", { name: "Kassenbon" });
  await list.getByRole("button", { name: "4 Artikel prüfen" }).click();
  await list.getByRole("button", { name: "Anleitung überspringen" }).click();
  await list.getByRole("button", { name: "Fertig" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Fertig" }).click();
  await expect(page.getByText("Speis Intelligence", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Weiter" }).click();
  await expect.poll(practices).toEqual([
    { ...completed, outcome: "skipped" },
    { ...completed, outcome: "finished" },
  ]);
});

/** Opens the sample review as someone new, with the writes sent since. */
async function scanSample(page: Page) {
  await signUp(page);
  await page.getByRole("button", { name: "Zeig mir, wie’s geht" }).click();
  const sent = writes(page);
  await page.getByRole("button", { name: "Beispielbon scannen" }).click();
  const list = page.getByRole("region", { name: "Kassenbon" });
  await expect(list.getByRole("button", { name: "4 Artikel prüfen" })).toBeVisible();
  return { list, sent };
}

/** Finds a food in the ordinary search that the open line leads to. */
async function searchAndPick(page: Page, dialog: string, query: string, food: RegExp) {
  const picker = page.getByRole("dialog", { name: dialog });
  await picker.getByRole("searchbox").fill(query);
  await picker.getByRole("button", { name: food }).first().click();
  await expect(picker).toBeHidden();
}

test("someone who knows what to do fixes lines without the guide, which then covers the rest", async ({
  page,
}) => {
  const { list, sent } = await scanSample(page);
  const recognized = list.getByRole("heading", { name: "Speis hat 7 von 11 Artikeln erkannt" });
  await expect(recognized).toBeInViewport({ ratio: 1 });
  await expect(
    list.getByRole("img", {
      name: "Milch, Tomaten, Bananen, Joghurt, Eier, Butter und Nudeln",
      exact: true,
    }),
  ).toBeInViewport({ ratio: 1 });
  const milk = list.getByRole("checkbox", { name: /^Milch/ });
  await milk.click();
  await expect(milk).not.toBeChecked();
  await milk.click();
  await expect(milk).toBeChecked();

  await list.getByRole("button", { name: /^ORANG\.SFT 1L/ }).click();
  await searchAndPick(page, "Welches Lebensmittel ist das?", "Orangensaft", /^Orangensaft /);
  await expect(list.getByRole("checkbox", { name: /^Orangensaft/ })).toBeChecked();
  await expect(list.getByRole("button", { name: "3 Artikel prüfen" })).toBeVisible();

  const sponge = list.getByRole("listitem").filter({ hasText: "SPÜLSCHWAMM" });
  // On a short phone the line is below the fold. After the fix the page moves by no more than the
  // line that left.
  await page.setViewportSize({ width: 320, height: 640 });
  await sponge.getByRole("button", { name: "Kein Lebensmittel" }).scrollIntoViewIfNeeded();
  const scroller = list.locator(".overflow-y-auto");
  const lineHeight = (await sponge.boundingBox())?.height ?? 0;
  const before = await scroller.evaluate((element) => element.scrollTop);
  expect(before).toBeGreaterThan(0);
  await sponge.getByRole("button", { name: "Kein Lebensmittel" }).click();
  const start = list.getByRole("button", { name: "2 Artikel prüfen" });
  await expect(start).toBeVisible();
  const after = await scroller.evaluate((element) => element.scrollTop);
  expect(Math.abs(after - before)).toBeLessThanOrEqual(lineHeight);
  expect(after).toBeGreaterThan(0);
  await expect(list.getByText("Käsekuchen oder Käse?")).toBeHidden();
  await expect(recognized).toHaveCount(1);

  await start.click();
  await expect(recognized).toHaveCount(0);
  await expect(list.getByText("Käsekuchen oder Käse?")).toBeVisible();
  await expect(list.getByText("ORANG.SFT steht für Orangensaft")).toHaveCount(0);
  await expect(list.getByRole("button", { name: /^Lebensmittel ändern: Käse/ })).toBeInViewport();
  expect(sent).toEqual([]);
});

test("fixing every line directly ends the review without the guide", async ({ page }) => {
  const { list, sent } = await scanSample(page);
  await list.getByRole("button", { name: /^Lebensmittel ändern: Käse/ }).click();
  await searchAndPick(page, "Anderes Lebensmittel wählen", "Kuchen", /^Kuchen /);
  await expect(list.getByRole("button", { name: "3 Artikel prüfen" })).toBeVisible();
  await list.getByRole("button", { name: /^WEINTRAUBEN GRÜN/ }).click();
  await searchAndPick(page, "Welches Lebensmittel ist das?", "Weintrauben", /^Weintrauben /);
  await expect(list.getByRole("button", { name: "2 Artikel prüfen" })).toBeVisible();
  const spongeLine = list.getByRole("listitem").filter({ hasText: "SPÜLSCHWAMM" });
  await spongeLine.getByRole("button", { name: "Kein Lebensmittel" }).click();
  await expect(list.getByRole("button", { name: "1 Artikel prüfen" })).toBeVisible();
  await expect(list.getByRole("button", { name: "Fertig" })).toHaveCount(0);
  await expect(list.getByText(/^Tipp auf eine Zeile/)).toBeVisible();
  await list.getByRole("button", { name: /^ORANG\.SFT 1L/ }).click();
  await searchAndPick(page, "Welches Lebensmittel ist das?", "Orangensaft", /^Orangensaft /);

  await expect(list.getByRole("button", { name: /Artikel prüfen/ })).toHaveCount(0);
  await expect(
    list.getByRole("heading", { name: "Speis hat 7 von 11 Artikeln erkannt" }),
  ).toBeVisible();
  await expect(list.getByText(/^Tipp auf eine Zeile/)).toHaveCount(0);
  // A line Speis recognized can be changed too, and the last screen says how Speis had read it.
  await list.getByRole("button", { name: /^Milch BIO VOLLMILCH 1L/ }).click();
  await page
    .getByRole("dialog", { name: "BIO VOLLMILCH 1L" })
    .getByRole("button", { name: "Kein Lebensmittel" })
    .click();
  await list.getByRole("button", { name: "Fertig" }).click();
  await expect(
    page.getByRole("heading", { name: "Einmal korrigieren. Speis merkt es sich." }),
  ).toBeVisible();
  const recap = page.getByRole("table", { name: /Beim nächsten Scan dieses Bons.*5 Artikeln/ });
  await expect(recap.locator("tbody tr").filter({ hasText: "BIO VOLLMILCH 1L" })).toHaveText(
    /BIO VOLLMILCH 1L.*Erkannt: Milch.*Kein Lebensmittel/,
  );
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
  await expect(
    page.getByRole("heading", { name: "Speis hat 7 von 11 Artikeln erkannt" }),
  ).toBeVisible();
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
  await expect(page.getByRole("img", { name: "Schritt 3 von 3" })).toBeVisible();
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

async function inviteFromNewHousehold(page: Page) {
  const householdId = await signIn(page);
  const code = await page.evaluate(async (id) => {
    const response = await fetch(`/api/households/${id}/invites`, { method: "POST" });
    return (await response.json()).code as string;
  }, householdId);
  return { householdId, code };
}

test("resuming an accepted invite finishes setup and keeps the guest's renamed household", async ({
  page,
  browser,
}) => {
  const { householdId, code } = await inviteFromNewHousehold(page);
  const guest = await browser.newPage({ locale: "de-DE" });
  await signUp(guest);
  const personal = await renameStarter(guest);
  await guest.goto(`/invite/${code}`);
  await guest.route("/api/me", (route) =>
    route.request().method() === "PUT" ? route.fulfill({ status: 503 }) : route.continue(),
  );
  await guest.getByRole("button", { name: "Beitreten" }).click();
  await expect(guest.getByText(/Beitreten ging nicht/)).toBeVisible();
  await guest.unroute("/api/me");
  await guest.reload();
  await guest.getByRole("button", { name: "Haushalt öffnen" }).click();
  await expect(guest).toHaveURL(/\/welcome/);
  const account = await (await guest.request.get("/api/me")).json();
  expect(account.onboarded).toBe(true);
  expect(account.main_household_id).toBe(householdId);
  expect(account.households).toContainEqual(
    expect.objectContaining({ id: personal, name: "Garden flat" }),
  );
  await guest.close();
});

test("on an iPhone, someone joins with a code and is shown the Home Screen steps", async ({
  page,
  browser,
}) => {
  const { householdId, code } = await inviteFromNewHousehold(page);

  const phone = await browser.newContext({ ...devices["iPhone 13"], locale: "de-DE" });
  const guest = await phone.newPage();
  await signUp(guest);
  await skipDemo(guest);
  await expect(guest.getByRole("heading", { name: "Speis auf den Home-Bildschirm" })).toBeVisible();
  await expect(guest.getByRole("img", { name: "Schritt 3 von 4" })).toBeVisible();
  await guest.getByRole("button", { name: "Später, im Browser weiter" }).click();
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
  await expect(guest.getByText(/neuen Namen für euren Haushalt/)).toBeVisible();
  const households = await guest.evaluate(
    async () => (await (await fetch("/api/me")).json()).households.length,
  );
  expect(households).toBe(1);
  await guest.goto("/");
  await expect(guest).toHaveURL(`/h/${householdId}`);
  await phone.close();
});
