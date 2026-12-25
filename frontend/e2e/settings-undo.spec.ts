import { type Browser, expect, type Page, test } from "@playwright/test";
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
  await sendCommands(page, id, [
    {
      type: "add",
      food_id: await foodId(page, id, "Joghurt"),
      location_id: idOf("pantry"),
      expires_on: day(5),
      date_kind: "best_before",
      units: 1,
    },
  ]);
  await endToast(page);
  await expect(page.getByRole("alert")).toBeVisible();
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
  /** Makes it. May end on another page. */
  make: (page: Page, id: string, browser: Browser) => Promise<void>;
  /** Sees from the settings page that it was taken back. */
  isBack: (page: Page) => Promise<void>;
  /** What the server has of it. */
  onServer: (page: Page, id: string) => Promise<unknown>;
};

const CHANGES: Record<string, Change> = {
  "a deleted place": {
    make: async (page) => {
      await openPlaces(page);
      await removePlace(page, "Vorratskammer");
    },
    isBack: (page) =>
      expect(page.getByRole("link", { name: /^Orte/ })).toContainText("Vorratskammer"),
    onServer: async (page, id) => (await get(page, `/api/households/${id}`)).locations.length,
  },
  "a person taken out": {
    make: async (page, id, browser) => {
      await join(page, browser, id, "Ben");
      await page.reload();
      await openRow(page, /^Mitglieder/);
      await page.getByRole("button", { name: "Mehr zu Ben" }).press("Enter");
      await page.getByRole("button", { name: "Aus dem Haushalt nehmen" }).press("Enter");
    },
    isBack: async (page) => {
      await openRow(page, /^Mitglieder/);
      await expect(page.getByRole("button", { name: "Mehr zu Ben" })).toBeVisible();
    },
    onServer: async (page, id) => (await get(page, `/api/households/${id}`)).members.length,
  },
  "a household someone left": {
    make: async (page) => {
      const { id } = await elsewhere(page, "POST", "/api/households", { name: "Berghütte" });
      await page.goto(`/h/${id}/settings`);
      await openRow(page, /^Deine Haushalte/);
      await page.getByRole("button", { name: "„Berghütte“ verlassen" }).press("Enter");
    },
    isBack: async (page) => {
      await page.getByTestId("home-bubble").press("Enter");
      const sheet = page.getByRole("dialog", { name: "Haushalt wechseln" });
      await expect(sheet.getByText("Berghütte").first()).toBeVisible();
    },
    onServer: async (page) => (await get(page, "/api/me")).households.length,
  },
  "a new receipt address": {
    make: async (page) => {
      await receiptMail(page);
      await page.getByRole("button", { name: "Neue Adresse" }).press("Enter");
    },
    isBack: async (page) => {
      await receiptMail(page);
      await expect(page.getByRole("button", { name: "Neue Adresse" })).toBeEnabled();
    },
    onServer: async (page, id) =>
      (await get(page, `/api/households/${id}/receipt-address`)).address,
  },
  "a removed mailbox": {
    make: async (page) => {
      await receiptMail(page);
      const mailbox = `e2e-${crypto.randomUUID().slice(0, 8)}@web.de`;
      await page.getByLabel("Ein anderes Postfach von dir").fill(mailbox);
      await page.keyboard.press("Enter");
      await page.getByRole("button", { name: `${mailbox} entfernen` }).press("Enter");
    },
    isBack: async (page) => {
      await receiptMail(page);
      await expect(page.getByRole("button", { name: /@web\.de entfernen$/ })).toBeVisible();
    },
    onServer: (page, id) => get(page, `/api/households/${id}/receipt-mailboxes`),
  },
  "a new receipt link": {
    make: async (page) => {
      await receiptShortcut(page);
      await page.getByRole("button", { name: "Neuer Link" }).press("Enter");
    },
    isBack: async (page) => {
      await receiptShortcut(page);
      await expect(page.getByRole("button", { name: "Neuer Link" })).toBeEnabled();
    },
    onServer: async (page, id) => (await get(page, `/api/households/${id}/receipt-shortcut`)).url,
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
    },
    isBack: async (page) => {
      await page.goto(page.url().replace(/\/settings.*/, ""));
      await expect(page.getByRole("article", { name: "REWE-Kassenbon" })).toBeVisible();
    },
    onServer: async (page, id) =>
      (await get(page, `/api/households/${id}/receipts/waiting`)).length,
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

const OFFLINE = "Abmelden geht nur mit Internet.";
const NOT_SAVED = "Deine letzte Änderung wurde nicht gespeichert.";
const signOutButton = (page: Page) => page.getByRole("button", { name: "Abmelden" });

/** Every request from now on that would change something. */
function writesFrom(page: Page) {
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") writes.push(`${request.method()} ${request.url()}`);
  });
  return writes;
}

for (const [name, { make, isBack, onServer }] of Object.entries(CHANGES)) {
  test(`signing out offline takes back ${name}, says so at once and does not sign out later`, async ({
    page,
    browser,
  }) => {
    const { id } = await settings(page);
    await make(page, id, browser);
    await toSettings(page);
    const before = await onServer(page, id);
    await page.context().setOffline(true);
    await signOutButton(page).press("Enter");
    const alert = page.getByRole("alert");
    await expect(alert).toHaveText(`${OFFLINE} ${NOT_SAVED}`, { timeout: 2000 });
    await page.setViewportSize({ width: 320, height: 568 });
    const isCut = (text: Element) => text.scrollHeight > text.clientHeight + 1;
    expect(await alert.getByText(OFFLINE).evaluate(isCut)).toBe(false);
    await expect(undoOf(page)).toBeHidden();
    await expect(page).toHaveURL(/\/settings$/);

    const writes = writesFrom(page);
    await page.context().setOffline(false);
    await isBack(page);
    await page.reload();
    await expect(page.getByRole("link", { name: "Haushalt und Einstellungen" })).toBeVisible();
    expect(writes.filter((write) => write.includes("/api/"))).toEqual([]);
    expect(await onServer(page, id)).toEqual(before);
  });
}

test("signing out offline without a change says why and stays signed in", async ({ page }) => {
  await settings(page);
  await page.context().setOffline(true);
  await signOutButton(page).press("Enter");
  await expect(page.getByRole("alert")).toHaveText(OFFLINE, { timeout: 2000 });
  const writes = writesFrom(page);
  await page.context().setOffline(false);
  await page.reload();
  await expect(signOutButton(page)).toBeVisible();
  expect(writes.filter((write) => write.includes("/api/auth"))).toEqual([]);
});

test("signing out offline speaks English to an English account", async ({ page }) => {
  await settings(page);
  await chooseLanguage(page, "English");
  await page.getByRole("link", { name: /^Places/ }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: "Delete Pantry" }).press("Enter");
  const undo = page.getByRole("button", { name: "Undo" });
  await undo.focus();
  await page.goBack();
  await undo.focus();
  await page.context().setOffline(true);
  await page.getByRole("button", { name: "Sign out" }).press("Enter");
  await expect(page.getByRole("alert")).toHaveText(
    "Signing out needs an internet connection. Your last change was not saved.",
    { timeout: 2000 },
  );
});

test("signing out says when the server refused the change that waited", async ({ page }) => {
  const { id, idOf } = await settings(page);
  await openPlaces(page);
  await removePlace(page, "Vorratskammer");
  await toSettings(page);
  await sendCommands(page, id, [
    {
      type: "add",
      food_id: await foodId(page, id, "Joghurt"),
      location_id: idOf("pantry"),
      expires_on: day(5),
      date_kind: "best_before",
      units: 1,
    },
  ]);
  await signOutButton(page).press("Enter");
  await expect(page.getByRole("alert")).toHaveText(`Abmelden ging nicht. ${NOT_SAVED}`);
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByRole("link", { name: /^Orte/ })).toContainText("Vorratskammer");
});

/** Keeps requests to `path` from the server until `release`. */
async function silence(page: Page, path: string) {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const asked: string[] = [];
  await page.route(path, async (route) => {
    asked.push(route.request().method());
    await held;
    await route.continue().catch(() => undefined);
  });
  return { asked, release };
}

test("a server that never answers a sign-out does not keep the person waiting", async ({
  page,
}) => {
  await page.clock.install();
  await settings(page);
  const { asked, release } = await silence(page, "**/api/auth/logout");
  await signOutButton(page).press("Enter");
  await expect.poll(() => asked).toEqual(["POST"]);
  await expect(signOutButton(page)).toHaveAttribute("aria-busy", "true");
  await signOutButton(page).press("Enter");
  await page.clock.fastForward(10_000);
  await expect(page.getByRole("alert")).toHaveText(OFFLINE);
  await expect(signOutButton(page)).toHaveAttribute("aria-busy", "false");
  expect(asked).toEqual(["POST"]);
  // The connection comes back. The old attempt must not go through.
  release();
  await page.reload();
  await expect(signOutButton(page)).toBeVisible();
});

test("a change the server answers late is saved, and the person stays signed in", async ({
  page,
}) => {
  await page.clock.install();
  const { household } = await settings(page);
  await openPlaces(page);
  await removePlace(page, "Vorratskammer");
  await toSettings(page);
  const { asked, release } = await silence(page, "**/locations/*");
  const writes = writesFrom(page);
  await signOutButton(page).press("Enter");
  await expect.poll(() => asked).toEqual(["DELETE"]);
  await page.clock.fastForward(10_000);
  await expect(page.getByRole("alert")).toHaveText(OFFLINE);
  release();
  await expect.poll(async () => (await placesOf(page, household)).length).toBe(2);
  await page.reload();
  await expect(signOutButton(page)).toBeVisible();
  await expect(page.getByRole("link", { name: /^Orte/ })).not.toContainText("Vorratskammer");
  expect(writes.filter((write) => write.includes("/api/auth"))).toEqual([]);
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
  await expect(page.getByRole("alert")).toHaveText(OFFLINE);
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
  const { asked, release } = await silence(page, "**/locations/*");
  await signOutButton(page).press("Enter");
  await expect.poll(() => asked).toEqual(["DELETE"]);
  await page.clock.fastForward(10_000);
  await expect(page.getByRole("alert")).toHaveText(OFFLINE);
  const answered = page.waitForResponse((response) => response.request().method() === "DELETE");
  release();
  await (await answered).finished();
  await expect.poll(async () => (await placesOf(page, household)).length).toBe(2);
  expect(await getsReminders(page)).toBe(true);
});
