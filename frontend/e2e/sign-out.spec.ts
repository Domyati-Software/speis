import { type Browser, expect, type Page, test } from "@playwright/test";
import {
  alertOf,
  elsewhere,
  errorsFrom,
  expectWhole,
  FRIDGE,
  get,
  holdDeletion,
  holdWrites,
  notConfirmed,
  notSaved,
  OFFLINE,
  OPEN,
  openPlaces,
  openRow,
  PANTRY,
  type Place,
  placesOf,
  putFoodIn,
  REFUSED,
  removeButton,
  removePlace,
  rest,
  SILENT,
  settings,
  signOutButton,
  stillRunning,
  tooLate,
  toSettings,
  undoOf,
  writesFrom,
} from "./settingsSupport";
import { chooseLanguage, fakePush, join, signIn } from "./support";

test.describe.configure({ mode: "parallel" });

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
    await expect(alertOf(page)).toHaveText(`${SILENT} ${stillRunning(change)}`);
    await expectWhole(page);
    expect(await onServer(page, id)).toEqual(before);

    // The line goes with its change. That signing out stopped is still true.
    await pass();
    await expect(alertOf(page)).toHaveText(SILENT);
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
    "Still signed in. Not confirmed: deleting “Pantry”. Once the server answers, the app shows what was saved.",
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

test("each line of a stopped sign-out follows its own change", async ({ page }) => {
  await page.clock.install();
  const { leave, arrived, pass, lose, kinds } = await signOutAfterTwo(page);
  await leave();
  await arrived(2);
  await page.clock.fastForward(10_000);
  await expect(alertOf(page)).toHaveText(`${SILENT} ${stillRunning(PANTRY, FRIDGE)}`);
  await page.getByRole("button", { name: "Meldung schließen" }).focus();
  await pass();
  await expect(alertOf(page)).toHaveText(`${SILENT} ${stillRunning(FRIDGE)}`);
  await lose({ after: true });
  await expect(alertOf(page)).toHaveText(`${SILENT} ${notConfirmed(FRIDGE)}`);
  await expectWhole(page);
  expect(await kinds()).toEqual(["freezer"]);
});

/** Signs out while the server keeps the pantry's deletion waiting, and goes back to the places. */
async function signOutWhileDeleting(page: Page) {
  const place = await settings(page);
  await openPlaces(page);
  await removePlace(page, "Vorratskammer");
  await toSettings(page);
  const writes = await holdWrites(page, "**/locations/*");
  await signOutButton(page).press("Enter");
  await writes.arrived(1);
  await openPlaces(page);
  return { ...place, ...writes };
}

const placesOnServer = async (page: Page, household: string) => {
  const answer = await page.request.get(household);
  return answer.ok() ? (await answer.json()).locations.map(({ kind }: Place) => kind).sort() : null;
};

/** Signs in again as the person `name` and answers with the household's places. */
async function placesAfterSignIn(page: Page, name: string, household: string) {
  await page.getByLabel("Dein Name").fill(name);
  await page.getByRole("button", { name: "Dev-Anmeldung" }).click();
  await expect(page).toHaveURL(/\/h\//);
  return placesOnServer(page, household);
}

for (const [how, keep] of [
  ["whose toast was closed", true],
  ["whose undo still stands there", false],
] as const) {
  test(`a place deleted while signing out waits, ${how}, is deleted before it ends`, async ({
    page,
  }) => {
    const { name, household, arrived, pass } = await signOutWhileDeleting(page);
    await removeButton(page, "Kühlschrank").press("Enter");
    if (keep) await page.getByRole("button", { name: "Meldung schließen" }).press("Enter");
    else await rest(page);
    await pass();
    // The second deletion is on its way, and the person is signed in until it has arrived.
    await arrived(2);
    await expect(undoOf(page)).toBeHidden();
    await expect.poll(() => placesOnServer(page, household)).toEqual(["freezer", "fridge"]);
    await pass();
    await expect(page).toHaveURL(/\/login/);
    await expect(alertOf(page)).toBeHidden();
    expect(await placesAfterSignIn(page, name, household)).toEqual(["freezer"]);
  });
}

test("a place renamed while signing out waits is renamed before it ends", async ({ page }) => {
  const { name, household, arrived, pass, idOf } = await signOutWhileDeleting(page);
  await page.getByRole("button", { name: "Kühlschrank umbenennen" }).press("Enter");
  await page.getByRole("textbox").fill("Eisschrank");
  await page.keyboard.press("Enter");
  await arrived(2);
  await pass();
  await expect.poll(() => placesOnServer(page, household)).toEqual(["freezer", "fridge"]);
  await expect(page).toHaveURL(/\/settings\//);
  await pass();
  await expect(page).toHaveURL(/\/login/);
  await placesAfterSignIn(page, name, household);
  const { locations } = await get(page, household);
  expect(locations.find(({ id }: Place) => id === idOf("fridge")).name).toBe("Eisschrank");
});

test("a rename that fails while signing out waits stops it", async ({ page }) => {
  const { arrived, pass, lose } = await signOutWhileDeleting(page);
  await page.getByRole("button", { name: "Kühlschrank umbenennen" }).press("Enter");
  await page.getByRole("textbox").fill("Eisschrank");
  await page.keyboard.press("Enter");
  await arrived(2);
  await pass();
  await lose();
  await expect(alertOf(page)).toHaveText(`${OPEN} Das geht nur mit Internet.`);
  await expect(page).toHaveURL(/\/settings\//);
});

test("a second change the server refuses while signing out waits stops it", async ({ page }) => {
  const { id, idOf, household, arrived, pass } = await signOutWhileDeleting(page);
  await removeButton(page, "Kühlschrank").press("Enter");
  await rest(page);
  await putFoodIn(page, id, idOf("fridge"));
  const errors = await errorsFrom(page);
  await pass();
  await arrived(2);
  await pass();
  const words = `${OPEN} Ging nicht: ${FRIDGE}. Da liegt noch etwas drin.`;
  await expect(alertOf(page)).toHaveText(words);
  expect(await errors()).toEqual([words]);
  await expect(removeButton(page, "Kühlschrank")).toBeVisible();
  expect(await placesOnServer(page, household)).toEqual(["freezer", "fridge"]);
});

test("signing out is under way on every screen, and happens once", async ({ page }) => {
  const { asked, pass } = await signOutWhileDeleting(page);
  const logouts = writesFrom(page);
  await page.getByRole("button", { name: "Zurück zum Haushalt" }).press("Enter");
  await expect(signOutButton(page)).toHaveAttribute("aria-busy", "true");
  await signOutButton(page).press("Enter");
  await pass();
  await expect(page).toHaveURL(/\/login/);
  expect(asked).toEqual(["DELETE"]);
  expect(logouts.filter((write) => write.includes("/api/auth/logout"))).toHaveLength(1);
});

for (const [then, status] of [
  ["ends", 204],
  ["is refused", 429],
] as const) {
  test(`a place deleted while the server ends the session stays, and says so when that ${then}`, async ({
    page,
  }) => {
    const { name, household } = await settings(page);
    let end = () => {};
    const held = new Promise<void>((resolve) => {
      end = resolve;
    });
    let asked = false;
    await page.route("**/api/auth/logout", async (route) => {
      asked = true;
      await held;
      await (status === 204 ? route.continue() : route.fulfill({ status }));
    });
    await signOutButton(page).press("Enter");
    await expect.poll(() => asked).toBe(true);
    await openPlaces(page);
    await removeButton(page, "Kühlschrank").press("Enter");
    await expect(alertOf(page)).toHaveText(tooLate(FRIDGE));
    await expectWhole(page);
    await expect(removeButton(page, "Kühlschrank")).toBeVisible();
    end();
    if (status === 429) {
      await expect(alertOf(page)).toHaveText(
        `Noch angemeldet: Abmelden ging nicht. ${tooLate(FRIDGE)}`,
      );
      return expect(await placesOnServer(page, household)).toHaveLength(3);
    }
    await expect(page).toHaveURL(/\/login/);
    await expect(alertOf(page)).toHaveText(tooLate(FRIDGE));
    expect(await placesAfterSignIn(page, name, household)).toHaveLength(3);
  });
}

test("food eaten while the server ends the session is booked after the next sign-in", async ({
  page,
}) => {
  const { id, name, idOf } = await settings(page);
  await putFoodIn(page, id, idOf("fridge"), 1);
  await page.goto(`/h/${id}`);
  const eat = page.getByRole("button", { name: "Aufessen · Joghurt" });
  await expect(eat).toBeVisible();
  await page.getByRole("link", { name: "Haushalt und Einstellungen" }).press("Enter");
  const { arrived, pass } = await holdWrites(page, "**/api/auth/logout");
  await page.route("**/commands", (route) => route.abort());
  await signOutButton(page).press("Enter");
  await arrived(1);
  await page.getByRole("link", { name: "Zuhause", exact: true }).press("Enter");
  await eat.press("Enter");
  await expect(undoOf(page)).toBeVisible();
  await pass();
  await expect(page).toHaveURL(/\/login/);
  await page.unroute("**/commands");
  await page.getByLabel("Dein Name").fill(name);
  await page.getByRole("button", { name: "Dev-Anmeldung" }).click();
  await expect(page).toHaveURL(/\/h\//);
  const lots = async () => (await get(page, `/api/households/${id}/stock`)).lots.length;
  await expect.poll(lots).toBe(0);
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
  await expect(alertOf(page)).toHaveText(`${SILENT} ${stillRunning(PANTRY)}`);
  await putFoodIn(page, id, idOf("pantry"));
  await pass();
  await expect(alertOf(page)).toHaveText(`${SILENT} ${REFUSED}`);
  await expect(page.getByRole("link", { name: /^Orte/ })).toContainText("Vorratskammer");
  expect(await placesOf(page, household)).toHaveLength(3);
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
  await expect(alertOf(page)).toHaveText(`${SILENT} ${stillRunning(PANTRY)}`);
  const answered = page.waitForResponse((response) => response.request().method() === "DELETE");
  await pass();
  await (await answered).finished();
  await expect.poll(async () => (await placesOf(page, household)).length).toBe(2);
  expect(await getsReminders(page)).toBe(true);
});
