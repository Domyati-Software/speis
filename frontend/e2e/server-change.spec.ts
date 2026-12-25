import { type Browser, devices, expect, type Locator, type Page, test } from "@playwright/test";
import {
  alertOf,
  elsewhere,
  errorsFrom,
  expectWhole,
  get,
  holdWrites,
  notConfirmed,
  OFFLINE,
  OPEN,
  openPlaces,
  type Place,
  putFoodIn,
  removePlace,
  SILENT,
  settings,
  signInAgain,
  signOutButton,
  stillRunning,
  tooLate,
  toSettings,
} from "./settingsSupport";
import {
  day,
  daysAgo,
  fakePush,
  foodId,
  forward,
  fridge,
  join,
  receiptPdf,
  sendCommands,
  signIn,
  signUp,
  skipDemo,
} from "./support";

/** The settings and other small changes that are sent at once and have no undo. First what signing
 * out does to one of them in each of its phases, then how every one of them speaks of a lost
 * answer. */
test.describe.configure({ mode: "parallel" });

const RENAME = "„Kühlschrank“ umbenennen";
const LOGOUT = "**/api/auth/logout";
const refusal = (what: string, why = "Versuch es noch einmal.") => `Ging nicht: ${what}. ${why}`;
const notSent = (what: string) => `Nicht gespeichert: ${what}.`;

async function rename(page: Page) {
  await page.getByRole("button", { name: "Kühlschrank umbenennen" }).press("Enter");
  await page.getByRole("textbox").fill("Eisschrank");
  await page.keyboard.press("Enter");
}
const fridgeName = async (page: Page, household: string) => {
  const { locations } = await get(page, household);
  return locations.find(({ kind }: Place) => kind === "fridge").name;
};
const toHousehold = (page: Page) =>
  page.getByRole("button", { name: "Zurück zum Haushalt" }).press("Enter");

/** What becomes of the request, and what the person reads after "Noch angemeldet". */
const ENDS = {
  "whose answer a gateway garbles": {
    end: (writes) => writes.garble(),
    words: `${OPEN} ${notConfirmed(RENAME)}`,
    saved: true,
  },
  "whose answer is lost": {
    end: (writes) => writes.lose({ after: true }),
    words: `${OPEN} ${notConfirmed(RENAME)}`,
    saved: true,
  },
  "that the server refuses": {
    end: (writes) => writes.refuse(422, "teapot"),
    words: `${OPEN} ${refusal(RENAME)}`,
    saved: false,
  },
} as const satisfies Record<
  string,
  {
    end: (writes: Awaited<ReturnType<typeof holdWrites>>) => Promise<void>;
    words: string;
    saved: boolean;
  }
>;

for (const [how, { end, words, saved }] of Object.entries(ENDS)) {
  test(`a rename on its way when signing out begins, ${how}, stops it`, async ({ page }) => {
    const { household } = await settings(page);
    await openPlaces(page);
    const writes = await holdWrites(page);
    await rename(page);
    await writes.arrived(1);
    await toHousehold(page);
    await signOutButton(page).press("Enter");
    const errors = await errorsFrom(page);
    await end(writes);
    await expect(alertOf(page)).toHaveText(words);
    await expectWhole(page);
    expect(await errors()).toEqual([words]);
    await expect(signOutButton(page)).toHaveAttribute("aria-busy", "false");
    const name = saved ? "Eisschrank" : "Kühlschrank";
    expect(await fridgeName(page, household)).toBe(name);
    await expect(page.getByRole("link", { name: /^Orte/ })).toContainText(name);
  });

  test(`a rename made while signing out waits, ${how}, stops it`, async ({ page }) => {
    const { household } = await settings(page);
    await openPlaces(page);
    await removePlace(page, "Vorratskammer");
    await toSettings(page);
    const writes = await holdWrites(page);
    await signOutButton(page).press("Enter");
    await writes.arrived(1);
    await openPlaces(page);
    await rename(page);
    await writes.arrived(2);
    await writes.pass();
    await end(writes);
    await expect(alertOf(page)).toHaveText(words);
    await expect(page.getByRole("textbox")).toHaveValue("Eisschrank");
    expect(await fridgeName(page, household)).toBe(saved ? "Eisschrank" : "Kühlschrank");
  });
}

test("a rename on its way when signing out begins is saved before it ends", async ({ page }) => {
  const { name, household } = await settings(page);
  await openPlaces(page);
  const { arrived, pass } = await holdWrites(page);
  await rename(page);
  await arrived(1);
  await toHousehold(page);
  await signOutButton(page).press("Enter");
  await expect(signOutButton(page)).toHaveAttribute("aria-busy", "true");
  await expect(page).toHaveURL(/\/settings$/);
  await pass();
  await signInAgain(page, name);
  expect(await fridgeName(page, household)).toBe("Eisschrank");
});

test("a rename made offline while signing out waits is not sent", async ({ page }) => {
  await settings(page);
  await openPlaces(page);
  await removePlace(page, "Vorratskammer");
  await toSettings(page);
  const writes = await holdWrites(page);
  await signOutButton(page).press("Enter");
  await writes.arrived(1);
  await openPlaces(page);
  await page.context().setOffline(true);
  await rename(page);
  await writes.lose();
  await expect(alertOf(page)).toHaveText(
    `${OFFLINE} ${notConfirmed("„Vorratskammer“ löschen")} ${notSent(RENAME)}`,
  );
  await expect(page.getByRole("textbox")).toHaveValue("Eisschrank");
  expect(writes.asked).toEqual(["DELETE"]);
});

test("a rename the server has not answered after ten seconds can still be saved", async ({
  page,
}) => {
  await page.clock.install();
  await settings(page);
  await openPlaces(page);
  const { arrived, pass } = await holdWrites(page);
  await rename(page);
  await arrived(1);
  await toHousehold(page);
  await signOutButton(page).press("Enter");
  await page.clock.fastForward(10_000);
  await expect(alertOf(page)).toHaveText(`${SILENT} ${stillRunning(RENAME)}`);
  await expectWhole(page);
  await pass();
  await expect(alertOf(page)).toHaveText(SILENT);
  await expect(page.getByRole("link", { name: /^Orte/ })).toContainText("Eisschrank");
});

test("a rename made while the server ends the session is not sent, and once that has failed it is", async ({
  page,
}) => {
  const { household } = await settings(page);
  const logout = await holdWrites(page, LOGOUT);
  await signOutButton(page).press("Enter");
  await logout.arrived(1);
  await openPlaces(page);
  await rename(page);
  await expect(alertOf(page)).toHaveText(tooLate(RENAME));
  await expectWhole(page);
  expect(await fridgeName(page, household)).toBe("Kühlschrank");
  await logout.refuse();
  await expect(alertOf(page)).toHaveText(
    `Noch angemeldet: Abmelden ging nicht. ${tooLate(RENAME)}`,
  );

  // The form kept what was typed, so it takes one press now.
  await page.getByRole("button", { name: "Speichern" }).press("Enter");
  await expect(page.getByRole("button", { name: "Eisschrank umbenennen" })).toBeVisible();
  expect(await fridgeName(page, household)).toBe("Eisschrank");
});

test("a refusal while the server ends the session can be read on the sign-in page, for its time", async ({
  page,
}) => {
  await page.clock.install();
  await settings(page);
  const { arrived, pass } = await holdWrites(page, LOGOUT);
  await signOutButton(page).press("Enter");
  await arrived(1);
  await openPlaces(page);
  await rename(page);
  await expect(alertOf(page)).toHaveText(tooLate(RENAME));
  await page.clock.fastForward(8000);
  await expect(alertOf(page)).toHaveText(tooLate(RENAME));
  await pass();
  await expect(page).toHaveURL(/\/login/);
  await page.clock.fastForward(4000);
  await expect(alertOf(page)).toHaveText(tooLate(RENAME));
  await page.clock.fastForward(1500);
  await expect(alertOf(page)).toBeHidden();
});

test("an account deleted while signing out waits leads to the sign-in page without an error", async ({
  page,
}) => {
  await settings(page);
  await openPlaces(page);
  await removePlace(page, "Vorratskammer");
  await toSettings(page);
  const errors = await errorsFrom(page);
  const places = await holdWrites(page, "**/locations/*");
  const account = await holdWrites(page, "**/api/me");
  await signOutButton(page).press("Enter");
  await places.arrived(1);
  await page.getByRole("link", { name: /^Konto löschen/ }).press("Enter");
  await page.getByRole("button", { name: "Konto löschen" }).press("Enter");
  await page.getByRole("button", { name: "Konto dauerhaft löschen" }).press("Enter");
  await account.arrived(1);
  await places.pass();
  await account.pass();
  await expect(page).toHaveURL(/\/login/);
  await expect(signOutButton(page)).toBeHidden();
  expect(await errors()).toEqual([]);
});

/** One of those changes: `make` leads to where it is made, and answers with what sends it. */
type Small = {
  /** How a message names it. */
  what: string;
  /** What it says of a lost answer, if that is not German. */
  words?: (what: string) => string;
  make: (page: Page, id: string, browser: Browser) => Promise<() => Promise<unknown>>;
  /** What the page shows once the server has it. An edit's form is still open and can be sent again,
   * which changes nothing more. */
  shown: (page: Page) => Promise<unknown>;
};
const press = (button: Locator) => () => button.press("Enter");
const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: typeof name === "string" });
const open = (page: Page, id: string, section: string) => page.goto(`/h/${id}/settings/${section}`);

const KEY_LOST = "Falls der Schlüssel erstellt wurde, lässt er sich nicht mehr anzeigen.";
const keys = (page: Page) => page.getByText("Andere App? Mit Schlüssel verbinden");
async function newKey(page: Page) {
  await keys(page).click();
  await page.getByLabel(/Name/).fill("Codex");
  return press(button(page, "Schlüssel erstellen"));
}

const lastIcon = (page: Page) => page.getByRole("dialog").locator("[aria-pressed]").last();

async function mountainHut(page: Page) {
  const { id } = await elsewhere(page, "POST", "/api/households", { name: "Berghütte" });
  await page.reload();
  return id as string;
}

/** Skyr for three weeks, so Home offers a check before the next shop. */
async function skyrAtHome(page: Page, id: string) {
  await page.request.put("/api/me/push-subscriptions", {
    headers: { origin: new URL(page.url()).origin },
    data: {
      endpoint: `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`,
      keys: { p256dh: "p", auth: "a" },
    },
  });
  const [food_id, location_id] = [await foodId(page, id, "Skyr"), await fridge(page, id)];
  const lot = { food_id, location_id, expires_on: day(20) };
  await sendCommands(page, id, [{ type: "add", ...lot, date_kind: "best_before", units: 1 }]);
  await page.reload();
  return page.getByRole("region", { name: "Check vor dem Einkauf" });
}

/** A receipt added a week after the cream of the last one was opened. */
async function afterShop(page: Page, id: string) {
  await skyrAtHome(page, id);
  const [food_id, location_id] = [await foodId(page, id, "Milch"), await fridge(page, id)];
  const milk = { food_id, location_id, expires_on: null, date_kind: "best_before", units: 1 };
  await sendCommands(page, id, [{ type: "add", occurred_at: daysAgo(20), ...milk }]);
  await page.reload();
  await page.getByRole("link", { name: "Auspacken oder scannen" }).press("Enter");
  await page.getByLabel("Kassenbon einlesen").setInputFiles({
    name: "ebon.pdf",
    mimeType: "application/pdf",
    buffer: receiptPdf("SCHLAGSAHNE         0,99 B"),
  });
  await button(page, "1 hinzufügen").press("Enter");
  const card = page.getByRole("region", { name: "Nach dem Einkauf" });
  await expect(card.getByRole("button", { name: "In 1 Std. erinnern" })).toBeVisible();
  return card;
}
const booked = (page: Page) => page.getByText(/^Check-Erinnerung (um|·)/);

const waiting = (page: Page) => page.getByRole("region", { name: "Kassenbons zum Ansehen" });
async function waitingReceipt(page: Page, id: string) {
  await mountainHut(page);
  await forward(page, id, "H-MILCH MINUS L     1,89 B");
  await page.goto(`/h/${id}/add`);
  await button(page, "Verschieben").press("Enter");
  const sheet = page.getByRole("dialog", { name: "In welchen Haushalt verschieben?" });
  return sheet.getByRole("button", { name: "Berghütte" });
}

async function assistant(page: Page, id: string, households: string[]) {
  await elsewhere(page, "POST", `/api/households/${id}/mcp-tokens`, {
    name: "Claude",
    household_ids: households,
  });
  await page.goto(`/h/${id}/assistant`);
}

const SMALL: Record<string, Small> = {
  "adding a mailbox": {
    what: "anna@web.example hinzufügen",
    make: async (page, id) => {
      await open(page, id, "receipt-mail");
      await page.getByLabel("Ein anderes Postfach von dir").fill("anna@web.example");
      return () => page.keyboard.press("Enter");
    },
    shown: async (page) => {
      await expect(button(page, "anna@web.example entfernen")).toBeVisible();
      await expect(page.getByLabel("Ein anderes Postfach von dir")).toHaveValue("");
    },
  },
  "a new place": {
    what: "„Keller“ hinzufügen",
    make: async (page, id) => {
      await open(page, id, "locations");
      await button(page, "Ort hinzufügen").press("Enter");
      await page.getByRole("textbox").fill("Keller");
      return press(button(page, "Hinzufügen"));
    },
    shown: async (page) => {
      await expect(page.getByText("Keller", { exact: true })).toBeVisible();
      await expect(page.getByRole("textbox")).toBeHidden();
    },
  },
  "another name for the household": {
    what: "„Zuhause“ umbenennen",
    make: async (page, id) => {
      await elsewhere(page, "PATCH", `/api/households/${id}`, { name: "Zuhause" });
      await page.goto(`/h/${id}/settings`);
      await expect(page.getByRole("heading", { name: "Zuhause", exact: true })).toBeVisible();
      await button(page, "Haushalt umbenennen").press("Enter");
      await page.getByRole("textbox").fill("WG");
      return press(button(page, "Speichern"));
    },
    shown: async (page) => {
      await expect(page.getByRole("textbox")).toHaveValue("WG");
      await button(page, "Speichern").press("Enter");
      await expect(page.getByRole("heading", { name: "WG" })).toBeVisible();
    },
  },
  "another icon": {
    what: "Symbol ändern",
    make: async (page, id) => {
      await page.goto(`/h/${id}/settings`);
      await button(page, "Symbol ändern").press("Enter");
      return press(lastIcon(page));
    },
    shown: async (page) => {
      await expect(lastIcon(page)).toHaveAttribute("aria-pressed", "true");
      await lastIcon(page).press("Enter");
      await expect(page.getByRole("dialog")).toBeHidden();
    },
  },
  "another main household": {
    what: "„Berghütte“ als Haupthaushalt",
    make: async (page) => {
      await open(page, await mountainHut(page), "households");
      return press(button(page, "„Berghütte“ als Haupthaushalt"));
    },
    shown: (page) => expect(button(page, "„Berghütte“ als Haupthaushalt")).toBeHidden(),
  },
  "a new household": {
    what: "„Berghütte“ anlegen",
    make: async (page, id) => {
      await open(page, id, "households");
      await button(page, "Neuen Haushalt anlegen").press("Enter");
      await page.getByLabel("Name des Haushalts", { exact: true }).fill("Berghütte");
      return press(button(page, "Anlegen"));
    },
    shown: async (page) => {
      await expect(page.getByRole("link", { name: /Berghütte/ })).toBeVisible();
      await expect(page.getByLabel("Name des Haushalts", { exact: true })).toBeHidden();
    },
  },
  "another role": {
    what: "Rolle von Ben",
    make: async (page, id, browser) => {
      await join(page, browser, id, "Ben");
      await open(page, id, "members");
      await button(page, "Mehr zu Ben").press("Enter");
      return press(button(page, "Darf auch verwalten"));
    },
    shown: async (page) => {
      await button(page, "Mehr zu Ben").press("Enter");
      await expect(button(page, "Nicht mehr verwalten")).toBeVisible();
    },
  },
  "another language": {
    what: "changing the language",
    words: (what) =>
      `Not confirmed: ${what}. Once the server answers, the app shows what was saved.`,
    make: async (page, id) => {
      await page.goto(`/h/${id}/settings`);
      return () => page.getByText("English", { exact: true }).click();
    },
    shown: (page) => expect(button(page, "Sign out")).toBeVisible(),
  },
  "other notifications": {
    what: "Mitteilungen ändern",
    make: async (page, id) => {
      await open(page, id, "reminder");
      const trips = page.getByRole("switch", { name: /Wenn jemand einkaufen ist/ });
      return () => trips.press("Space");
    },
    shown: (page) =>
      expect(page.getByRole("switch", { name: /Wenn jemand einkaufen ist/ })).not.toBeChecked(),
  },
  "another warning day": {
    what: "Mitteilungen ändern",
    make: async (page, id) => {
      await open(page, id, "reminder");
      await button(page, "Andere").first().press("Enter");
      return press(button(page, "Speichern"));
    },
    shown: async (page) => {
      await expect(button(page, "5 Tage vorher entfernen")).toBeVisible();
      await expect(page.getByText("Dieser Tag ist schon ausgewählt.")).toBeVisible();
    },
  },
  "signing this phone up": {
    what: "Mitteilungen auf diesem Handy",
    make: async (page, id) => {
      await fakePush(page, "default");
      await open(page, id, "reminder");
      return press(button(page, "Mitteilungen erlauben"));
    },
    // Only an answer proves this phone's address, so it asks again.
    shown: (page) => expect(button(page, "Nochmal versuchen")).toBeVisible(),
  },
  "closing the reminder offer": {
    what: "Hinweis ausblenden",
    make: async (page, id) => {
      await fakePush(page, "default");
      await putFoodIn(page, id, await fridge(page, id));
      await page.reload();
      return press(button(page, "Erinnerungsangebot schließen"));
    },
    shown: (page) => expect(button(page, "Erinnerungsangebot schließen")).toBeHidden(),
  },
  "closing the check offer": {
    what: "Hinweis ausblenden",
    make: async (page, id) =>
      press((await skyrAtHome(page, id)).getByRole("button", { name: "Check-Angebot schließen" })),
    shown: (page) => expect(button(page, "Check-Angebot schließen")).toBeHidden(),
  },
  "booking the check": {
    what: "Check vor dem Einkauf",
    make: async (page, id) => {
      const tick = (await skyrAtHome(page, id)).getByRole("checkbox");
      return () => tick.press("Space");
    },
    shown: (page) => expect(page.getByRole("checkbox", { name: /nach Skyr/ })).toBeChecked(),
  },
  "cancelling the check": {
    what: "Check absagen",
    make: async (page, id) => {
      const tick = (await skyrAtHome(page, id)).getByRole("checkbox");
      const answered = page.waitForResponse((r) => r.request().method() === "PUT");
      await tick.press("Space");
      await answered;
      await expect(tick).toBeChecked();
      await expect(tick).toBeEnabled();
      return () => tick.press("Space");
    },
    shown: (page) => expect(page.getByRole("checkbox", { name: /nach Skyr/ })).not.toBeChecked(),
  },
  "a check reminder": {
    what: "Check-Erinnerung",
    make: async (page, id) =>
      press((await afterShop(page, id)).getByRole("button", { name: "In 1 Std. erinnern" })),
    shown: (page) => expect(booked(page)).toBeVisible(),
  },
  "a check reminder at another time": {
    what: "Check-Erinnerung",
    make: async (page, id) => {
      await (await afterShop(page, id)).getByRole("button", { name: "Zeit wählen" }).press("Enter");
      return press(button(page, "Erinnerung setzen"));
    },
    shown: async (page) => {
      await expect(booked(page)).toBeVisible();
      await button(page, "Erinnerung setzen").press("Enter");
      await expect(page.getByRole("dialog")).toBeHidden();
      await expect(booked(page)).toBeVisible();
    },
  },
  "cancelling a check reminder": {
    what: "Check-Erinnerung absagen",
    make: async (page, id) => {
      const card = await afterShop(page, id);
      await card.getByRole("button", { name: "In 1 Std. erinnern" }).press("Enter");
      await expect(booked(page)).toBeVisible();
      return press(card.getByRole("button", { name: "Absagen" }));
    },
    shown: (page) => expect(booked(page)).toBeHidden(),
  },
  "a new key": {
    what: "Schlüssel für „Codex“",
    make: async (page, id) => {
      await page.goto(`/h/${id}/assistant`);
      return newKey(page);
    },
    words: (what) => `${notConfirmed(what)} ${KEY_LOST}`,
    shown: async (page) => {
      await expect(button(page, "Codex trennen")).toHaveCount(1);
      await expect(button(page, "Schlüssel erstellen")).toBeHidden();
    },
  },
  "disconnecting an assistant": {
    what: "„Claude“ trennen",
    make: async (page, id) => {
      await assistant(page, id, [id]);
      return press(button(page, "Claude trennen"));
    },
    shown: (page) => expect(button(page, "Claude trennen")).toBeHidden(),
  },
  "other households for an assistant": {
    what: "Haushalte für „Claude“",
    make: async (page, id) => {
      const hut = await mountainHut(page);
      await assistant(page, id, [id, hut]);
      await button(page, "Haushalte ändern: Claude").press("Enter");
      await page.getByRole("checkbox", { name: "Berghütte" }).uncheck();
      return press(button(page, "Speichern"));
    },
    shown: async (page) => {
      await expect(page.getByText("Zuhause · Berghütte")).toBeHidden();
      await button(page, "Speichern").press("Enter");
      await expect(page.getByRole("dialog")).toBeHidden();
    },
  },
  "a receipt moved": {
    what: "Bon nach „Berghütte“ verschieben",
    make: async (page, id) => press(await waitingReceipt(page, id)),
    shown: async (page) => {
      await expect(page.getByRole("dialog")).toBeHidden();
      await expect(waiting(page)).toBeHidden();
    },
  },
  "a receipt moved back": {
    what: "Bon zurückverschieben",
    make: async (page, id) => {
      await (await waitingReceipt(page, id)).press("Enter");
      await expect(page.getByText("Bon nach „Berghütte“ verschoben")).toBeVisible();
      return press(button(page, "Rückgängig"));
    },
    shown: (page) => expect(waiting(page).getByText("REWE-Kassenbon")).toBeVisible(),
  },
  "a shopping trip": {
    what: "Einkauf starten",
    make: async (page, id) => {
      await sendCommands(page, id, [{ type: "shopping_add", text: "Brot" }]);
      await page.goto(`/h/${id}/shopping`);
      return press(button(page, "Ich bin einkaufen"));
    },
    shown: (page) => expect(button(page, "Ich bin einkaufen")).toBeHidden(),
  },
  "the end of a shopping trip": {
    what: "Einkauf beenden",
    make: async (page, id) => {
      await sendCommands(page, id, [{ type: "shopping_add", text: "Brot" }]);
      await elsewhere(page, "PUT", `/api/households/${id}/shopping/trip`);
      await page.goto(`/h/${id}/shopping`);
      return press(button(page, "Fertig"));
    },
    shown: (page) => expect(button(page, "Ich bin einkaufen")).toBeVisible(),
  },
  "a failed mail that is hidden": {
    what: "Hinweis ausblenden",
    make: async (page, id) => {
      await forward(page, id, "PFAND 0,25 EURO  0,25 B *");
      await page.goto(`/h/${id}/add`);
      return press(button(page, "Ausblenden"));
    },
    shown: (page) => expect(page.getByText(/Bon nicht lesbar/)).toBeHidden(),
  },
};

/** The server has the next change, and a gateway answers for it. */
async function garble(page: Page, send: () => Promise<unknown>) {
  const { garble, stop } = await holdWrites(page, /\/api\/(?!.*\/commands$)/);
  await send();
  await garble();
  stop();
}

for (const [name, { what, make, shown, words = notConfirmed }] of Object.entries(SMALL)) {
  test(`a lost answer to ${name} is not called a failure, and the page shows what holds`, async ({
    page,
    browser,
  }) => {
    const id = await signIn(page);
    await garble(page, await make(page, id, browser));
    await expect(alertOf(page).filter({ hasText: what })).toHaveText(words(what));
    await shown(page);
  });
}

for (const [what, after] of [
  ["the server has", true],
  ["never arrived", false],
] as const) {
  test(`a second key that ${what} closes its form too, and the list shows what holds once the server answers again`, async ({
    page,
  }) => {
    const id = await signIn(page);
    await page.goto(`/h/${id}/assistant`);
    await (await newKey(page))();
    await expect(page.getByText("Schlüssel für Codex erstellt")).toBeVisible();
    await page.getByLabel(/Name/).fill("Codex");
    const { lose } = await holdWrites(page);
    let down = true;
    await page.route("**/mcp-tokens", (route) =>
      down && route.request().method() === "GET" ? route.abort() : route.fallback(),
    );
    await button(page, "Schlüssel erstellen").press("Enter");
    await lose({ after });
    await expect(alertOf(page)).toHaveText(`${notConfirmed("Schlüssel für „Codex“")} ${KEY_LOST}`);
    await expectWhole(page);
    await expect(button(page, "Schlüssel erstellen")).toBeHidden();
    await expect(button(page, "Codex trennen")).toHaveCount(1);
    down = false;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(button(page, "Codex trennen")).toHaveCount(after ? 2 : 1);

    // The first key can still be copied, and the form begins afresh.
    await keys(page).click();
    await expect(button(page, "Schlüssel kopieren")).toBeVisible();
    await expect(page.getByLabel(/Name/)).toHaveValue("");
  });
}

test("a lost answer to a confirmed forwarding is not called a failure", async ({ page }) => {
  const id = await signIn(page);
  let done = false;
  const request = {
    id: crypto.randomUUID(),
    service: "gmail",
    requester: "anna@gmail.com",
    code: "987654321",
    link: "https://mail-settings.google.com/mail/vf-e2e",
  };
  await page.route("**/forwarding-confirmations**", async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: done ? [] : [request] });
    done = true;
    await route.fulfill({ status: 503 });
  });
  await open(page, id, "receipt-mail");
  await button(page, "Erledigt").press("Enter");
  await expect(alertOf(page)).toHaveText(notConfirmed("Weiterleitung erledigt"));
  await expect(button(page, "Erledigt")).toBeHidden();
});

test("a lost answer to a deleted account leads to the sign-in page", async ({ page }) => {
  const id = await signIn(page);
  await open(page, id, "delete-account");
  await button(page, "Konto löschen").press("Enter");
  await garble(page, press(button(page, "Konto dauerhaft löschen")));
  await expect(page).toHaveURL(/\/login/);
});

test("a lost answer to the reminder times of the first visit is not called a failure", async ({
  browser,
}) => {
  const phone = await browser.newContext({ ...devices["iPhone 13"], locale: "de-DE" });
  const page = await phone.newPage();
  await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }));
  await fakePush(page, "default");
  await signUp(page);
  await skipDemo(page);
  await expect(page.getByRole("heading", { name: "Erinnerungen zu deinen Zeiten" })).toBeVisible();
  const { garble, stop } = await holdWrites(page, "**/api/me");
  await button(page, "Mitteilungen erlauben").click();
  await garble();
  await expect(alertOf(page)).toHaveText(notConfirmed("Mitteilungen ändern"));
  stop();
  await button(page, "Mitteilungen erlauben").click();
  await expect(page.getByRole("heading", { name: "Dein Haushalt" })).toBeVisible();
  await phone.close();
});

test("a change the server refuses says which one and why, and its form stays", async ({ page }) => {
  const id = await signIn(page);
  await open(page, id, "receipt-mail");
  const field = page.getByLabel("Ein anderes Postfach von dir");
  const { refuse } = await holdWrites(page);
  await field.fill("anna@web.example");
  await page.keyboard.press("Enter");
  await refuse(409, "too_many_mailboxes");
  await expect(alertOf(page)).toHaveText(
    refusal(
      "anna@web.example hinzufügen",
      "Euer Haushalt hat schon 5 andere Postfächer. Entfernt eins, um ein anderes hinzuzufügen.",
    ),
  );
  await expectWhole(page);
  await expect(field).toHaveValue("anna@web.example");
});

test("a change made offline says what it needs, and a closed offer is back", async ({ page }) => {
  await fakePush(page, "default");
  const id = await signIn(page);
  await putFoodIn(page, id, await fridge(page, id));
  await page.reload();
  const close = button(page, "Erinnerungsangebot schließen");
  await expect(close).toBeVisible();
  await page.context().setOffline(true);
  await close.press("Enter");
  await expect(alertOf(page)).toHaveText(
    `${notSent("Hinweis ausblenden")} Das geht nur mit Internet.`,
  );
  await expect(close).toBeVisible();
});

test("a phone that cannot be signed up says so, as nothing was sent", async ({ page }) => {
  await fakePush(page, "default");
  const id = await signIn(page);
  await open(page, id, "reminder");
  await page.evaluate(async () => {
    const { pushManager } = await navigator.serviceWorker.ready;
    pushManager.subscribe = () => Promise.reject(new DOMException("push service error"));
  });
  await button(page, "Mitteilungen erlauben").press("Enter");
  await expect(alertOf(page)).toHaveText(refusal("Mitteilungen auf diesem Handy"));
});
