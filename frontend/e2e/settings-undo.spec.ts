import { type Browser, expect, type Page, type Route, test } from "@playwright/test";
import { chooseLanguage, day, fakePush, foodId, join, sendCommands, signIn } from "./support";

test.describe.configure({ mode: "parallel" });

/** Sends a change to the server that this page does not know of, as someone else would. */
async function elsewhere(page: Page, method: string, path: string, body: object) {
  const answer = await page.evaluate(
    async ({ method, path, body }) => {
      const headers = { "content-type": "application/json" };
      const response = await fetch(path, { method, headers, body: JSON.stringify(body) });
      return { ok: response.ok, json: await response.json() };
    },
    { method, path, body },
  );
  expect(answer.ok).toBe(true);
  return answer.json;
}

type Place = { id: string; kind: string };
const placesOf = (page: Page, household: string): Promise<Place[]> =>
  page.evaluate(async (path) => (await (await fetch(path)).json()).locations, household);

const undoOf = (page: Page) => page.getByRole("button", { name: "Rückgängig" });
const removeButton = (page: Page, place: string) =>
  page.getByRole("button", { name: `${place} löschen` });

/** Rests on undo with the keyboard, which stops the toast's time until `endToast`. */
async function rest(page: Page) {
  await undoOf(page).focus();
}

async function endToast(page: Page) {
  await undoOf(page).blur();
  await page.clock.fastForward(5000);
}

async function removePlace(page: Page, place: string) {
  await removeButton(page, place).press("Enter");
  await rest(page);
}

async function openPlaces(page: Page) {
  await page.getByRole("link", { name: /^Orte/ }).click();
  await page.getByRole("button", { name: "Ändern", exact: true }).click();
}

/** What the app says about a change that waited behind a toast and was not saved. */
const notSaved = (...changes: string[]) => `Nicht gespeichert: ${changes.join(" und ")}.`;
const notConfirmed = (...changes: string[]) =>
  `Nicht bestätigt: ${changes.join(" und ")}. Das kann noch gespeichert werden.`;
const PANTRY = "„Vorratskammer“ löschen";
const FRIDGE = "„Kühlschrank“ löschen";
const REFUSED = `Ging nicht: ${PANTRY}. Da liegt noch etwas drin.`;

/** Puts yoghurt into a place, so the server refuses to delete it. */
async function putFoodIn(page: Page, id: string, place: string | undefined) {
  const food_id = await foodId(page, id, "Joghurt");
  const lot = { expires_on: day(5), date_kind: "best_before", units: 1 };
  await sendCommands(page, id, [{ type: "add", food_id, location_id: place, ...lot }]);
}

/** Holds everything this page changes in a household. `pass` lets the server have it and `lose`
 * drops it. With `lose({ after: true })` the server has it, and only its answer is lost. */
async function holdWrites(page: Page, path = "**/api/households/**") {
  const asked: string[] = [];
  const held: Route[] = [];
  await page.route(path, async (route) => {
    if (route.request().method() === "GET") return route.fallback();
    asked.push(route.request().method());
    held.push(route);
  });
  const arrived = (count: number) => expect.poll(() => asked).toHaveLength(count);
  const next = async () => {
    await expect.poll(() => held.length).toBeGreaterThan(0);
    return held.shift() as Route;
  };
  return {
    asked,
    arrived,
    pass: async () => (await next()).continue(),
    lose: async ({ after = false } = {}) => {
      const route = await next();
      if (after) expect((await route.fetch()).ok()).toBe(true);
      await route.abort("connectionreset");
    },
  };
}

/** Lets the server delete a place, and keeps its answer until `answer`. */
async function holdDeletion(page: Page) {
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  let done = false;
  await page.route("**/locations/*", async (route) => {
    const response = await route.fetch();
    done = true;
    await held;
    await route.fulfill({ response });
  });
  return { deleted: () => expect.poll(() => done).toBe(true), answer };
}

/** Signs in and opens the settings. `renameFreezer` tells an old answer from a newer one. */
async function settings(page: Page) {
  const id = await signIn(page);
  await page.goto(`/h/${id}/settings`);
  await expect(page.getByRole("link", { name: /^Orte/ })).toContainText("Vorratskammer");
  const household = `/api/households/${id}`;
  const places = await placesOf(page, household);
  const idOf = (kind: string) => places.find((place) => place.kind === kind)?.id;
  const renameFreezer = (name: string) =>
    elsewhere(page, "PATCH", `${household}/locations/${idOf("freezer")}`, { name });
  return { id, household, idOf, renameFreezer };
}

for (const [then, gone] of [
  ["undone", false],
  ["saved", true],
] as const) {
  test(`a deleted place stays off a list that is still loading, until it is ${then}`, async ({
    page,
  }) => {
    await page.clock.install();
    const { household, renameFreezer } = await settings(page);
    let load = () => {};
    const held = new Promise<void>((resolve) => {
      load = resolve;
    });
    await page.route(household, async (route) => {
      await held;
      await route.continue();
    });
    const loading = page.waitForRequest((request) => request.url().endsWith(household));
    await openPlaces(page);
    await loading;
    await removePlace(page, "Vorratskammer");
    await renameFreezer("Truhe");
    load();
    await expect(removeButton(page, "Truhe")).toBeVisible();
    await expect(removeButton(page, "Vorratskammer")).toBeHidden();

    // The toast ends, and the list asks the server again.
    await renameFreezer("Eisfach");
    if (gone) await endToast(page);
    else await undoOf(page).press("Enter");
    await expect(removeButton(page, "Eisfach")).toBeVisible();
    await expect(removeButton(page, "Vorratskammer")).toBeVisible({ visible: !gone });
    expect(await placesOf(page, household)).toHaveLength(gone ? 2 : 3);
  });
}

test("a deleted place that got food meanwhile comes back, and the app says why", async ({
  page,
}) => {
  await page.clock.install();
  const { id, household, idOf } = await settings(page);
  await openPlaces(page);
  await removePlace(page, "Vorratskammer");
  await expect(removeButton(page, "Vorratskammer")).toBeHidden();
  await putFoodIn(page, id, idOf("pantry"));
  await endToast(page);
  await expect(page.getByRole("alert")).toHaveText(REFUSED);
  await expect(removeButton(page, "Vorratskammer")).toBeVisible();
  expect(await placesOf(page, household)).toHaveLength(3);
});

test("a second deleted place stays off the list while the first is saved", async ({ page }) => {
  const { household, renameFreezer } = await settings(page);
  await openPlaces(page);
  await removePlace(page, "Vorratskammer");
  await expect(removeButton(page, "Vorratskammer")).toBeHidden();
  await renameFreezer("Truhe");
  await removePlace(page, "Kühlschrank");
  // The answer that saves the first place still lists the second.
  await expect(removeButton(page, "Truhe")).toBeVisible();
  await expect(removeButton(page, "Kühlschrank")).toBeHidden();
  await undoOf(page).press("Enter");
  await expect(removeButton(page, "Kühlschrank")).toBeVisible();
  await expect(removeButton(page, "Vorratskammer")).toBeHidden();
  expect(await placesOf(page, household)).toHaveLength(2);
});

test("a person taken out stays off the list when someone else joins", async ({ page, browser }) => {
  await page.clock.install();
  const { id, household } = await settings(page);
  await join(page, browser, id, "Ben");
  await page.goto(`/h/${id}/settings/members`);
  const more = (name: string) => page.getByRole("button", { name: `Mehr zu ${name}` });
  await more("Ben").press("Enter");
  await page.getByRole("button", { name: "Aus dem Haushalt nehmen" }).press("Enter");
  await rest(page);
  await join(page, browser, id, "Cleo");
  // Coming back to the app asks for a list that is some time old again.
  await page.clock.fastForward(60_000);
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await expect(more("Cleo")).toBeVisible();
  await expect(more("Ben")).toBeHidden();

  await endToast(page);
  await expect(undoOf(page)).toBeHidden();
  const names = () =>
    page.evaluate(
      async (path) =>
        (await (await fetch(path)).json()).members.map(
          ({ display_name }: { display_name: string }) => display_name,
        ),
      household,
    );
  await expect.poll(names).not.toContain("Ben");
  expect(await names()).toContain("Cleo");
  await expect(more("Ben")).toBeHidden();
});

test("signing out right after deleting a place still deletes it", async ({ page }) => {
  const name = `E2E ${crypto.randomUUID().slice(0, 8)}`;
  const id = await signIn(page, name);
  await page.goto(`/h/${id}/settings`);
  await openPlaces(page);
  await removePlace(page, "Vorratskammer");
  await page.getByRole("button", { name: "Zurück zum Haushalt" }).press("Enter");
  await rest(page);
  await page.getByRole("button", { name: "Abmelden" }).press("Enter");
  await expect(page).toHaveURL(/\/login/);
  // It is saved, so its undo goes long before the toast's time is up.
  await expect(undoOf(page)).toBeHidden({ timeout: 2000 });
  await page.getByLabel("Dein Name").fill(name);
  await page.getByRole("button", { name: "Dev-Anmeldung" }).click();
  await expect(page).toHaveURL(new RegExp(`/h/${id}`));
  expect(await placesOf(page, `/api/households/${id}`)).toHaveLength(2);
});

test("undo goes as soon as signing out sends the deletion", async ({ page }) => {
  const id = await signIn(page);
  await page.goto(`/h/${id}/settings`);
  await openPlaces(page);
  await removePlace(page, "Vorratskammer");
  await page.getByRole("button", { name: "Zurück zum Haushalt" }).press("Enter");
  const { deleted, answer } = await holdDeletion(page);
  await rest(page);
  await page.getByRole("button", { name: "Abmelden" }).press("Enter");
  await deleted();
  expect(await placesOf(page, `/api/households/${id}`)).toHaveLength(2);
  await expect(undoOf(page)).toBeHidden({ timeout: 2000 });
  await expect(page).toHaveURL(/\/settings$/);
  answer();
  await expect(page).toHaveURL(/\/login/);
});

test("undo does nothing once the deletion is on its way", async ({ page }) => {
  await settings(page);
  await openPlaces(page);
  await removePlace(page, "Vorratskammer");
  const { deleted, answer } = await holdDeletion(page);
  // The page has had no time yet to take the button away.
  await undoOf(page).evaluate((button: HTMLElement) => {
    window.dispatchEvent(new Event("pagehide"));
    button.click();
  });
  await deleted();
  await expect(undoOf(page)).toBeHidden();
  await expect(removeButton(page, "Kühlschrank")).toBeVisible();
  await expect(removeButton(page, "Vorratskammer")).toBeHidden({ timeout: 1000 });
  answer();
});

test("signing out right after replacing the receipt link still replaces it", async ({ page }) => {
  const id = await signIn(page);
  const link = `/api/households/${id}/receipt-shortcut`;
  const url = () => page.evaluate(async (path) => (await (await fetch(path)).json()).url, link);
  const before = await url();
  await page.goto(`/h/${id}/settings/receipt-shortcut`);
  await page.getByRole("button", { name: "Neuer Link" }).press("Enter");
  await rest(page);
  const replaced = page.waitForResponse(
    (response) => response.request().method() === "POST" && response.url().endsWith(link),
  );
  await page.getByRole("button", { name: "Zurück zum Haushalt" }).press("Enter");
  await page.getByRole("button", { name: "Abmelden" }).press("Enter");
  expect((await replaced).ok()).toBe(true);
  expect((await (await replaced).json()).url).not.toBe(before);
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByRole("alert")).toBeHidden();
});

for (const [how, go] of Object.entries({
  "a reload": (page: Page) => page.reload(),
  "going to another site": (page: Page) => page.goto("about:blank"),
})) {
  test(`${how} right after deleting a place still deletes it`, async ({ page }) => {
    const id = await signIn(page);
    await page.goto(`/h/${id}/settings`);
    await openPlaces(page);
    await removePlace(page, "Vorratskammer");
    await go(page);
    const household = `/api/households/${id}`;
    const places = async () =>
      (await (await page.request.get(household)).json()).locations.length as number;
    await expect.poll(places).toBe(2);
  });
}

/** Someone with two households, on the settings page of the one just made. */
async function twoHouseholds(page: Page) {
  const { id: first, household } = await settings(page);
  const { id: second } = await elsewhere(page, "POST", "/api/households", { name: "Berghütte" });
  await page.goto(`/h/${second}/settings`);
  const bubble = page.getByTestId("home-bubble");
  await expect(bubble).toContainText("Berghütte");
  const sheet = page.getByRole("dialog", { name: "Haushalt wechseln" });
  return { first, second, household, bubble, sheet };
}

test("a person taken out of one household stays in the other", async ({ page, browser }) => {
  await page.clock.install();
  const { first, second, bubble, sheet } = await twoHouseholds(page);
  // The same person in both, so only the household tells the two apart.
  await join(page, browser, [first, second], "Ben");
  await page.goto(`/h/${second}/settings/members`);
  const ben = page.getByRole("button", { name: "Mehr zu Ben" });
  await ben.press("Enter");
  await page.getByRole("button", { name: "Aus dem Haushalt nehmen" }).press("Enter");
  await rest(page);
  await expect(ben).toBeHidden();
  await bubble.press("Enter");
  await rest(page);
  await sheet
    .getByRole("button", { name: /Zuhause/ })
    .first()
    .press("Enter");
  // The address changes before the page does.
  await expect(page).toHaveURL(new RegExp(`/h/${first}`));
  await expect(bubble).toContainText("Zuhause");
  await rest(page);
  await page.getByRole("link", { name: "Haushalt und Einstellungen" }).press("Enter");
  await expect(page).toHaveURL(new RegExp(`/h/${first}/settings`));
  await rest(page);
  await page.getByRole("link", { name: /^Mitglieder/ }).press("Enter");
  await rest(page);
  await expect(ben).toBeVisible();
  await endToast(page);
  await expect(undoOf(page)).toBeHidden();
  const people = (id: string) =>
    page.evaluate(
      async (path) => (await (await fetch(path)).json()).members.length as number,
      `/api/households/${id}`,
    );
  await expect.poll(() => people(second)).toBe(1);
  expect(await people(first)).toBe(2);
  await expect(ben).toBeVisible();
});

for (const [then, gone] of [
  ["undone", false],
  ["saved", true],
] as const) {
  test(`a household someone left stays off their list, until it is ${then}`, async ({ page }) => {
    await page.clock.install();
    const { first, second, household, bubble, sheet } = await twoHouseholds(page);
    await page.getByRole("link", { name: /^Deine Haushalte/ }).click();
    await page.getByRole("button", { name: "„Berghütte“ verlassen" }).press("Enter");
    await expect(page).toHaveURL(new RegExp(`/h/${first}$`));
    await rest(page);
    // Coming back to the app asks for the list again. The new name shows that it has arrived.
    await elsewhere(page, "PATCH", household, { name: "Stadtwohnung" });
    await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
    await expect(bubble).toContainText("Stadtwohnung");
    await bubble.press("Enter");
    await rest(page);
    await expect(sheet.getByText("Stadtwohnung")).toBeVisible();
    await expect(sheet.getByText("Berghütte")).toBeHidden();
    await sheet.getByRole("button", { name: "Schließen" }).press("Enter");

    await rest(page);
    if (gone) await endToast(page);
    else await undoOf(page).press("Enter");
    await expect(page).toHaveURL(new RegExp(gone ? `/h/${first}$` : `/h/${second}/settings$`));
    await bubble.click();
    await expect(sheet.getByText("Berghütte").first()).toBeVisible({ visible: !gone });
    const households = () =>
      page.evaluate(async () => (await (await fetch("/api/me")).json()).households.length);
    await expect.poll(households).toBe(gone ? 1 : 2);
  });
}

const get = async (page: Page, path: string) => (await page.request.get(path)).json();
const openRow = (page: Page, name: RegExp) => page.getByRole("link", { name }).press("Enter");
const receiptMail = (page: Page) => openRow(page, /^Kassenbons per E-Mail/);
const receiptShortcut = (page: Page) => openRow(page, /^iPhone-Kurzbefehl/);

/** A change that waits behind a toast, begun on the settings page of `id`. */
type Change = {
  /** Makes it, and says how a message names it. May end on another page. */
  make: (page: Page, id: string, browser: Browser) => Promise<string>;
  /** What the server has of it. */
  onServer: (page: Page, id: string) => Promise<unknown>;
  /** Sees from the settings page what the server has: as it was, or `changed`. */
  isShown: (page: Page, changed: boolean, server: unknown) => Promise<void>;
};

const CHANGES: Record<string, Change> = {
  "a deleted place": {
    make: async (page) => {
      await openPlaces(page);
      await removePlace(page, "Vorratskammer");
      return PANTRY;
    },
    onServer: async (page, id) => (await get(page, `/api/households/${id}`)).locations.length,
    isShown: async (page, changed) => {
      const places = expect(page.getByRole("link", { name: /^Orte/ }));
      await (changed ? places.not : places).toContainText("Vorratskammer");
    },
  },
  "a person taken out": {
    make: async (page, id, browser) => {
      await join(page, browser, id, "Ben");
      await page.reload();
      await openRow(page, /^Mitglieder/);
      await page.getByRole("button", { name: "Mehr zu Ben" }).press("Enter");
      await page.getByRole("button", { name: "Aus dem Haushalt nehmen" }).press("Enter");
      return "Ben entfernen";
    },
    onServer: async (page, id) => (await get(page, `/api/households/${id}`)).members.length,
    isShown: async (page, changed) => {
      await openRow(page, /^Mitglieder/);
      await expect(page.getByRole("button", { name: "Jemanden einladen" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Mehr zu Ben" })).toBeVisible({
        visible: !changed,
      });
    },
  },
  "a household someone left": {
    make: async (page) => {
      const { id } = await elsewhere(page, "POST", "/api/households", { name: "Berghütte" });
      await page.goto(`/h/${id}/settings`);
      await openRow(page, /^Deine Haushalte/);
      await page.getByRole("button", { name: "„Berghütte“ verlassen" }).press("Enter");
      return "„Berghütte“ verlassen";
    },
    onServer: async (page) => (await get(page, "/api/me")).households.length,
    isShown: async (page, changed) => {
      await page.getByTestId("home-bubble").press("Enter");
      const sheet = page.getByRole("dialog", { name: "Haushalt wechseln" });
      await expect(sheet.getByText("Zuhause").first()).toBeVisible();
      await expect(sheet.getByText("Berghütte").first()).toBeVisible({ visible: !changed });
    },
  },
  "a new receipt address": {
    make: async (page) => {
      await receiptMail(page);
      await page.getByRole("button", { name: "Neue Adresse" }).press("Enter");
      return "neue Kassenbon-Adresse";
    },
    onServer: async (page, id) =>
      (await get(page, `/api/households/${id}/receipt-address`)).address,
    isShown: async (page, _, address) => {
      await receiptMail(page);
      await expect(page.getByText(String(address))).toBeVisible();
      await expect(page.getByRole("button", { name: "Neue Adresse" })).toBeEnabled();
    },
  },
  "a removed mailbox": {
    make: async (page) => {
      await receiptMail(page);
      const mailbox = `e2e-${crypto.randomUUID().slice(0, 8)}@web.de`;
      await page.getByLabel("Ein anderes Postfach von dir").fill(mailbox);
      await page.keyboard.press("Enter");
      await page.getByRole("button", { name: `${mailbox} entfernen` }).press("Enter");
      return `${mailbox} entfernen`;
    },
    onServer: (page, id) => get(page, `/api/households/${id}/receipt-mailboxes`),
    isShown: async (page, changed) => {
      await receiptMail(page);
      await expect(page.getByLabel("Ein anderes Postfach von dir")).toBeVisible();
      await expect(page.getByRole("button", { name: /@web\.de entfernen$/ })).toBeVisible({
        visible: !changed,
      });
    },
  },
  "a new receipt link": {
    make: async (page) => {
      await receiptShortcut(page);
      await page.getByRole("button", { name: "Neuer Link" }).press("Enter");
      return "neuer Kurzbefehl-Link";
    },
    onServer: async (page, id) => (await get(page, `/api/households/${id}/receipt-shortcut`)).url,
    isShown: async (page, _, url) => {
      await receiptShortcut(page);
      await expect(page.getByText(String(url))).toBeVisible();
      await expect(page.getByRole("button", { name: "Link kopieren" })).toBeEnabled();
    },
  },
  "a receipt thrown away": {
    make: async (page, id) => {
      const { url } = await get(page, `/api/households/${id}/receipt-shortcut`);
      const lines = [{ text: "H-MILCH MINUS L", units: 1, amount: 1.89 }];
      const receipt = { is_receipt: true, store: "REWE", lines };
      expect((await page.request.post(new URL(url).pathname, { data: receipt })).ok()).toBe(true);
      await page.goto(`/h/${id}`);
      const card = page.getByRole("article", { name: "REWE-Kassenbon" });
      await card.getByRole("button", { name: "Wegwerfen" }).press("Enter");
      await expect(card).toBeHidden();
      return "REWE-Kassenbon wegwerfen";
    },
    onServer: async (page, id) =>
      (await get(page, `/api/households/${id}/receipts/waiting`)).length,
    isShown: async (page, changed) => {
      await page.getByRole("link", { name: "Zuhause", exact: true }).press("Enter");
      await expect(page.getByRole("link", { name: "Haushalt und Einstellungen" })).toBeVisible();
      await expect(page.getByRole("article", { name: "REWE-Kassenbon" })).toBeVisible({
        visible: !changed,
      });
    },
  },
};

/** Goes to the settings with the keyboard, and rests on undo again. */
async function toSettings(page: Page) {
  await rest(page);
  const back = page.getByRole("button", { name: "Zurück zum Haushalt" });
  const settingsLink = page.getByRole("link", { name: "Haushalt und Einstellungen" });
  await back.or(settingsLink).first().press("Enter");
  await expect(page.getByRole("button", { name: "Abmelden" })).toBeVisible();
  await rest(page);
}

const OFFLINE = "Noch angemeldet: Abmelden geht nur mit Internet.";
const SILENT = "Noch angemeldet: Der Server antwortet nicht.";
const OPEN = "Noch angemeldet.";
const signOutButton = (page: Page) => page.getByRole("button", { name: "Abmelden" });
const alertOf = (page: Page) => page.getByRole("alert");

/** Every request from now on that would change something. */
function writesFrom(page: Page) {
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") writes.push(`${request.method()} ${request.url()}`);
  });
  return writes;
}

/** Every error the page shows from now on, also one that is gone again at once. */
async function errorsFrom(page: Page) {
  const seen = await page.evaluateHandle(() => {
    const texts: string[] = [];
    new MutationObserver(() => {
      const text = document.querySelector("[data-toasts] [role=alert]")?.textContent;
      if (text && text !== texts.at(-1)) texts.push(text);
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
    return texts;
  });
  return () => seen.jsonValue();
}

/** Nothing of the message is cut off, on the smallest phone either. */
async function expectWhole(page: Page) {
  const before = page.viewportSize();
  for (const size of [{ width: 320, height: 568 }, before ?? { width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    const cut = await alertOf(page).evaluate((card) =>
      [card, ...card.querySelectorAll("*")].some(
        (part) => part.tagName !== "BDI" && part.scrollHeight > part.clientHeight + 1,
      ),
    );
    expect(cut, `${size.width} px`).toBe(false);
    const box = await alertOf(page).boundingBox();
    expect(box?.y, `${size.width} px`).toBeGreaterThanOrEqual(0);
  }
}

for (const [name, { make, isShown, onServer }] of Object.entries(CHANGES)) {
  test(`signing out offline takes back ${name}, says so at once and does not sign out later`, async ({
    page,
    browser,
  }) => {
    const { id } = await settings(page);
    const change = await make(page, id, browser);
    await toSettings(page);
    const before = await onServer(page, id);
    const writes = writesFrom(page);
    await page.context().setOffline(true);
    await signOutButton(page).press("Enter");
    await expect(alertOf(page)).toHaveText(`${OFFLINE} ${notSaved(change)}`, { timeout: 2000 });
    await expectWhole(page);
    await expect(undoOf(page)).toBeHidden();
    await expect(page).toHaveURL(/\/settings$/);

    await page.context().setOffline(false);
    await isShown(page, false, before);
    await page.reload();
    await expect(page.getByRole("link", { name: "Haushalt und Einstellungen" })).toBeVisible();
    // It was never sent, so "not saved" is not a guess.
    expect(writes.filter((write) => write.includes("/api/"))).toEqual([]);
    expect(await onServer(page, id)).toEqual(before);
  });

  test(`a lost answer to ${name} is not called a failure, and the screen shows what the server has`, async ({
    page,
    browser,
  }) => {
    const { id } = await settings(page);
    const change = await make(page, id, browser);
    await toSettings(page);
    const before = await onServer(page, id);
    const { lose } = await holdWrites(page);
    await signOutButton(page).press("Enter");
    await lose({ after: true });
    await expect(alertOf(page)).toHaveText(`${OPEN} ${notConfirmed(change)}`);
    await expectWhole(page);
    await expect(page).toHaveURL(/\/settings$/);
    const after = await onServer(page, id);
    expect(after).not.toEqual(before);
    await isShown(page, true, after);
  });

  test(`${name} that the server has not answered after ten seconds can still be saved`, async ({
    page,
    browser,
  }) => {
    await page.clock.install();
    const { id } = await settings(page);
    const change = await make(page, id, browser);
    await toSettings(page);
    const before = await onServer(page, id);
    const { asked, arrived, pass } = await holdWrites(page);
    const writes = writesFrom(page);
    await signOutButton(page).press("Enter");
    await arrived(1);
    await page.clock.fastForward(10_000);
    await expect(alertOf(page)).toHaveText(`${SILENT} ${notConfirmed(change)}`);
    await expectWhole(page);
    expect(await onServer(page, id)).toEqual(before);

    await pass();
    await expect.poll(() => onServer(page, id)).not.toEqual(before);
    await isShown(page, true, await onServer(page, id));
    expect(asked).toHaveLength(1);
    expect(writes.filter((write) => write.includes("/api/auth"))).toEqual([]);
  });
}

test("signing out offline without a change says why and stays signed in", async ({ page }) => {
  await settings(page);
  await page.context().setOffline(true);
  await signOutButton(page).press("Enter");
  await expect(alertOf(page)).toHaveText(OFFLINE, { timeout: 2000 });
  const writes = writesFrom(page);
  await page.context().setOffline(false);
  await page.reload();
  await expect(signOutButton(page)).toBeVisible();
  expect(writes.filter((write) => write.includes("/api/auth"))).toEqual([]);
});

for (const [how, end, words] of [
  [
    "offline",
    (page) => page.context().setOffline(true),
    "Still signed in: signing out needs an internet connection. Not saved: deleting “Pantry”.",
  ],
  [
    "with food in the place",
    async (page, id, pantry) => putFoodIn(page, id, pantry),
    "Still signed in. Did not work: deleting “Pantry”. Something is still in there.",
  ],
  [
    "with a lost answer",
    async (page) => {
      const { lose } = await holdWrites(page);
      void lose({ after: true });
    },
    "Still signed in. Not confirmed: deleting “Pantry”. It may still be saved.",
  ],
] as const satisfies readonly [
  string,
  (page: Page, id: string, pantry: string | undefined) => Promise<void>,
  string,
][]) {
  test(`signing out ${how} speaks English to an English account`, async ({ page }) => {
    const { id, idOf } = await settings(page);
    await chooseLanguage(page, "English");
    await page.getByRole("link", { name: /^Places/ }).click();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("button", { name: "Delete Pantry" }).press("Enter");
    const undo = page.getByRole("button", { name: "Undo" });
    await undo.focus();
    await page.goBack();
    await undo.focus();
    await end(page, id, idOf("pantry"));
    await page.getByRole("button", { name: "Sign out" }).press("Enter");
    await expect(alertOf(page)).toHaveText(words);
  });
}

test("signing out says which change the server refused, and why", async ({ page }) => {
  const { id, household, idOf } = await settings(page);
  await openPlaces(page);
  await removePlace(page, "Vorratskammer");
  await toSettings(page);
  await putFoodIn(page, id, idOf("pantry"));
  await signOutButton(page).press("Enter");
  await expect(alertOf(page)).toHaveText(`${OPEN} ${REFUSED}`);
  await expectWhole(page);
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByRole("link", { name: /^Orte/ })).toContainText("Vorratskammer");
  expect(await placesOf(page, household)).toHaveLength(3);
});

/** Deletes the pantry and then the fridge, and signs out. The pantry's request is on its way. */
async function signOutAfterTwo(page: Page) {
  const place = await settings(page);
  await openPlaces(page);
  await removePlace(page, "Vorratskammer");
  const writes = await holdWrites(page, "**/locations/*");
  await removePlace(page, "Kühlschrank");
  await writes.arrived(1);
  await toSettings(page);
  const leave = () => signOutButton(page).press("Enter");
  const kinds = async () => (await placesOf(page, place.household)).map(({ kind }) => kind).sort();
  return { ...place, ...writes, leave, kinds };
}

test("signing out names the earlier change the server refused, not the last one it saved", async ({
  page,
}) => {
  const { id, idOf, leave, arrived, pass, kinds } = await signOutAfterTwo(page);
  await leave();
  await arrived(2);
  await putFoodIn(page, id, idOf("pantry"));
  const errors = await errorsFrom(page);
  const refused = page.waitForResponse((response) => response.status() === 409);
  await pass();
  await (await refused).finished();
  await pass();
  await expect(alertOf(page)).toHaveText(`${OPEN} ${REFUSED}`);
  expect(await errors()).toEqual([`${OPEN} ${REFUSED}`]);
  expect(await kinds()).toEqual(["freezer", "pantry"]);
  const places = page.getByRole("link", { name: /^Orte/ });
  await expect(places).toContainText("Vorratskammer");
  await expect(places).not.toContainText("Kühlschrank");
});

test("two changes with a lost answer are both named in one message", async ({ page }) => {
  const { leave, arrived, lose, kinds } = await signOutAfterTwo(page);
  await leave();
  await arrived(2);
  await lose({ after: true });
  await lose({ after: true });
  await expect(alertOf(page)).toHaveText(`${OPEN} ${notConfirmed(PANTRY, FRIDGE)}`);
  await expectWhole(page);
  expect(await kinds()).toEqual(["freezer"]);
  await expect(page.getByRole("link", { name: /^Orte/ })).toContainText("Gefrierfach");
  await expect(page.getByRole("link", { name: /^Orte/ })).not.toContainText("Vorratskammer");
});

test("a change that was sent and one that was not each say how they ended", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const cdp = await page.context().newCDPSession(page);
  const notch = 47;
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: notch } });
  const { leave, asked, lose, kinds } = await signOutAfterTwo(page);
  const close = page.getByRole("button", { name: "Meldung schließen" });
  const spot = await close.boundingBox();
  await page.context().setOffline(true);
  await leave();
  await lose();
  await expect(alertOf(page)).toHaveText(`${OFFLINE} ${notConfirmed(PANTRY)} ${notSaved(FRIDGE)}`);
  // The message is far longer than the one before. It grew down, and close is where it was.
  await expect.poll(() => close.boundingBox()).toEqual(spot);
  expect((await alertOf(page).boundingBox())?.y).toBeGreaterThanOrEqual(notch);
  await expectWhole(page);
  expect(asked).toEqual(["DELETE"]);
  await page.context().setOffline(false);
  expect(await kinds()).toEqual(["freezer", "fridge", "pantry"]);
  await expect(page.getByRole("link", { name: /^Orte/ })).toContainText("Vorratskammer");
});

test("two places deleted offline are both named, and both are back", async ({ page }) => {
  const { household } = await settings(page);
  await openPlaces(page);
  await page.context().setOffline(true);
  await removePlace(page, "Vorratskammer");
  // The next deletion sends the first one, whose message then sends the second.
  await removeButton(page, "Kühlschrank").press("Enter");
  await expect(alertOf(page)).toHaveText(`${notSaved(PANTRY, FRIDGE)} Das geht nur mit Internet.`);
  await expect(removeButton(page, "Vorratskammer")).toBeVisible();
  await expect(removeButton(page, "Kühlschrank")).toBeVisible();
  await page.context().setOffline(false);
  expect(await placesOf(page, household)).toHaveLength(3);
});

test("a change the server refuses late says so, and is back on the screen", async ({ page }) => {
  await page.clock.install();
  const { id, household, idOf } = await settings(page);
  await openPlaces(page);
  await removePlace(page, "Vorratskammer");
  await toSettings(page);
  const { arrived, pass } = await holdWrites(page, "**/locations/*");
  await signOutButton(page).press("Enter");
  await arrived(1);
  await page.clock.fastForward(10_000);
  await expect(alertOf(page)).toHaveText(`${SILENT} ${notConfirmed(PANTRY)}`);
  await putFoodIn(page, id, idOf("pantry"));
  await pass();
  await expect(alertOf(page)).toHaveText(REFUSED);
  await expect(page.getByRole("link", { name: /^Orte/ })).toContainText("Vorratskammer");
  expect(await placesOf(page, household)).toHaveLength(3);
});

for (const [what, after] of [
  ["whose answer is lost", true],
  ["that never reaches the server", false],
] as const) {
  test(`a deletion ${what} shows nothing wrong until the server can be read again`, async ({
    page,
  }) => {
    await page.clock.install();
    const { household, renameFreezer } = await settings(page);
    await openPlaces(page);
    await removePlace(page, "Vorratskammer");
    let reachable = false;
    await page.route(household, (route) => (reachable ? route.fallback() : route.abort()));
    const { lose } = await holdWrites(page, "**/locations/*");
    const failed = page.waitForEvent("requestfailed", (request) =>
      request.url().endsWith(household),
    );
    await endToast(page);
    await lose({ after });
    await expect(alertOf(page)).toHaveText(notConfirmed(PANTRY));
    await failed;
    await expect(removeButton(page, "Vorratskammer")).toBeHidden();

    await page.unroute("**/locations/*");
    await renameFreezer("Eisfach");
    reachable = true;
    await page.clock.fastForward(60_000);
    await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
    await expect(removeButton(page, "Eisfach")).toBeVisible();
    await expect(removeButton(page, "Vorratskammer")).toBeVisible({ visible: !after });
    expect(await placesOf(page, household)).toHaveLength(after ? 2 : 3);
  });
}

test("a saved change does not bring back one whose answer was lost", async ({ page, browser }) => {
  await page.clock.install();
  const { id, household } = await settings(page);
  await join(page, browser, id, "Ben");
  await join(page, browser, id, "Cleo");
  await page.goto(`/h/${id}/settings/members`);
  const more = (name: string) => page.getByRole("button", { name: `Mehr zu ${name}` });
  const remove = async (name: string) => {
    await more(name).press("Enter");
    await page.getByRole("button", { name: "Aus dem Haushalt nehmen" }).press("Enter");
    await rest(page);
    await endToast(page);
  };
  await expect(more("Cleo")).toBeVisible();
  // For now the list cannot be read again.
  await page.route(household, (route) => route.abort());
  const { lose, pass } = await holdWrites(page, "**/members/*");
  await remove("Ben");
  await lose({ after: true });
  await expect(alertOf(page)).toHaveText(notConfirmed("Ben entfernen"));
  await remove("Cleo");
  const asksAgain = page.waitForRequest((request) => request.url().endsWith(household));
  await pass();
  await asksAgain;
  await expect(more("Cleo")).toBeHidden();
  await expect(more("Ben")).toBeHidden();
  expect((await get(page, household)).members).toHaveLength(1);
});

const LEAVING_UNKNOWN = "Abmelden nicht bestätigt. Versuch es noch einmal.";

test("a server that never answers a sign-out does not keep the person waiting", async ({
  page,
}) => {
  await page.clock.install();
  await settings(page);
  const { asked, arrived, lose } = await holdWrites(page, "**/api/auth/logout");
  await signOutButton(page).press("Enter");
  await arrived(1);
  await expect(signOutButton(page)).toHaveAttribute("aria-busy", "true");
  await signOutButton(page).press("Enter");
  await page.clock.fastForward(10_000);
  await expect(alertOf(page)).toHaveText(LEAVING_UNKNOWN);
  await expect(signOutButton(page)).toHaveAttribute("aria-busy", "false");
  expect(asked).toEqual(["POST"]);
  // The old attempt was given up, so it does not go through later.
  await lose();
  await page.reload();
  await expect(signOutButton(page)).toBeVisible();
});

test("a sign-out whose answer is lost still leads to the sign-in page", async ({ page }) => {
  await settings(page);
  const { lose } = await holdWrites(page, "**/api/auth/logout");
  await signOutButton(page).press("Enter");
  await lose({ after: true });
  await expect(page).toHaveURL(/\/login/);
});

test("a sign-out the server refuses says so", async ({ page }) => {
  await settings(page);
  await page.route("**/api/auth/logout", (route) => route.fulfill({ status: 429 }));
  await signOutButton(page).press("Enter");
  await expect(alertOf(page)).toHaveText("Noch angemeldet: Abmelden ging nicht.");
  await expect(signOutButton(page)).toHaveAttribute("aria-busy", "false");
});

/** Signs this phone up for reminders, as the browser sees it. */
async function takeReminders(page: Page) {
  await page.evaluate(async () => {
    await (await navigator.serviceWorker.ready).pushManager.subscribe();
  });
}

const getsReminders = (page: Page) =>
  page.evaluate(
    async () =>
      (await (await navigator.serviceWorker.ready).pushManager.getSubscription()) !== null,
  );

test("a person who cannot sign out offline keeps this phone's reminders", async ({ page }) => {
  await fakePush(page, "granted");
  await settings(page);
  await takeReminders(page);
  await page.context().setOffline(true);
  await signOutButton(page).press("Enter");
  await expect(alertOf(page)).toHaveText(OFFLINE);
  expect(await getsReminders(page)).toBe(true);
});

test("a person whose change the server answers late keeps this phone's reminders", async ({
  page,
}) => {
  await page.clock.install();
  await fakePush(page, "granted");
  const { household } = await settings(page);
  await takeReminders(page);
  await openPlaces(page);
  await removePlace(page, "Vorratskammer");
  await toSettings(page);
  const { arrived, pass } = await holdWrites(page, "**/locations/*");
  await signOutButton(page).press("Enter");
  await arrived(1);
  await page.clock.fastForward(10_000);
  await expect(alertOf(page)).toHaveText(`${SILENT} ${notConfirmed(PANTRY)}`);
  const answered = page.waitForResponse((response) => response.request().method() === "DELETE");
  await pass();
  await (await answered).finished();
  await expect.poll(async () => (await placesOf(page, household)).length).toBe(2);
  expect(await getsReminders(page)).toBe(true);
});
