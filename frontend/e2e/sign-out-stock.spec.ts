import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import {
  alertOf,
  expectWhole,
  get,
  holdAnswer,
  holdWrites,
  notUndone,
  OPEN,
  openPlaces,
  removePlace,
  settings,
  signInAgain,
  signOutButton,
  tooLate,
  toSettings,
  undoOf,
} from "./settingsSupport";
import { day, daysAgo, foodId, sendCommands } from "./support";

/** Signing out and the stock commands of this phone, in each of its phases. The changes behind a
 * toast are in `sign-out.spec.ts`, and the settings in `server-change.spec.ts`. */
test.describe.configure({ mode: "parallel" });

const REFUSED = "Noch angemeldet: Abmelden ging nicht.";
const UNKNOWN = "Abmelden nicht bestätigt. Versuch es noch einmal.";
const NOT_SAVED = "Die Änderung konnte nicht gespeichert werden.";
const LOGOUT = "**/api/auth/logout";
const COMMANDS = "**/commands";
const QUESTION =
  "Einige Änderungen am Vorrat oder an der Liste sind noch nicht bestätigt. Wenn du dich abmeldest, verwirft dieses Gerät, was der Server bis dahin nicht bekommen hat. Was schon angekommen ist, bleibt gespeichert. Trotzdem abmelden?";

/** Butter and yoghurt on Eat soon, and a server that hears of no change to them, from any tab,
 * until `open`. */
async function twoFoods(page: Page) {
  const place = await settings(page);
  const names = new Map<string, string>();
  for (const name of ["Butter", "Joghurt"]) names.set(await foodId(page, place.id, name), name);
  const lot = { location_id: place.idOf("fridge"), expires_on: day(1), units: 1 };
  await sendCommands(
    page,
    place.id,
    [...names.keys()].map((food_id) => ({
      type: "add",
      food_id,
      date_kind: "best_before",
      ...lot,
    })),
  );
  const sent: (string | undefined)[][] = [];
  let blocked = true;
  await page.context().route(COMMANDS, async (route) => {
    if (blocked) return route.abort();
    const commands: { lot: { food_id: string } }[] = route.request().postDataJSON();
    sent.push(commands.map((command) => names.get(command.lot.food_id)));
    await route.continue();
  });
  await page.goto(`/h/${place.id}`);
  await expect(eatButton(page, "Butter")).toBeVisible();
  return {
    ...place,
    /** What the server heard was eaten, a list for each request. */
    sent,
    open: () => {
      blocked = false;
    },
    atHome: async () => {
      const { lots } = await get(page, `/api/households/${place.id}/stock`);
      return lots.map((lot: { food_id: string }) => names.get(lot.food_id)).sort();
    },
  };
}

const eatButton = (page: Page, name: string) =>
  page.getByRole("button", { name: `Aufessen · ${name}` });
async function eat(page: Page, name: string) {
  await eatButton(page, name).press("Enter");
  await expect(page.getByRole("status").getByText(`${name} gegessen`)).toBeVisible();
}
const toEatSoon = (page: Page) =>
  page.getByRole("link", { name: "Zuhause", exact: true }).press("Enter");
const openSettings = (page: Page) =>
  page.getByRole("link", { name: "Haushalt und Einstellungen" }).press("Enter");
/** The phone tries again to send what waits, as it does every 30 seconds. */
const tryAgain = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("online")));

/** Answers the question about unsent changes, and counts how often it was asked. */
function answer(page: Page, yes: boolean) {
  const asked: string[] = [];
  page.on("dialog", async (dialog) => {
    asked.push(dialog.message());
    await (yes ? dialog.accept() : dialog.dismiss());
  });
  return asked;
}

/** Someone eats `foods`, which the server does not hear of, and signs out all the same. The server
 * has not ended the session yet. */
async function leaveWithout(page: Page, ...foods: string[]) {
  const food = await twoFoods(page);
  for (const name of foods) await eat(page, name);
  await openSettings(page);
  const asked = answer(page, true);
  const logout = await holdWrites(page, LOGOUT);
  await signOutButton(page).press("Enter");
  await logout.arrived(1);
  expect(asked).toEqual([QUESTION]);
  return { ...food, ...logout };
}

/** How many changes to food this phone still keeps, whether or not the server has them. */
const waiting = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open("keyval-store");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const key = `speis.outbox.${localStorage.getItem("speis.account")}`;
          const saved = open.result.transaction("keyval").objectStore("keyval").get(key);
          saved.onsuccess = () => {
            open.result.close();
            resolve(saved.result?.length ?? 0);
          };
        };
      }),
  );

/** What the phone finds when `name` signs in again, also after another start. Nothing may be left to
 * send: a page that is loaded again calls its request off, and the next one sends it once more. */
async function comeBack(page: Page, name: string) {
  await signInAgain(page, name);
  await page.reload();
  await expect(page.getByRole("link", { name: "Haushalt und Einstellungen" })).toBeVisible();
  await page.waitForLoadState("networkidle");
}

// On its way, or made, before the question.

test("food on its way is saved before signing out ends, and nobody is asked", async ({ page }) => {
  const { name, open, sent, atHome } = await twoFoods(page);
  open();
  const stock = await holdWrites(page, COMMANDS);
  await eat(page, "Butter");
  await stock.arrived(1);
  await openSettings(page);
  const asked = answer(page, true);
  await signOutButton(page).press("Enter");
  await expect(signOutButton(page)).toHaveAttribute("aria-busy", "true");
  // The page's own route lets it on to the one that counts.
  stock.stop();
  await stock.fallBack();
  await comeBack(page, name);
  expect(await atHome()).toEqual(["Joghurt"]);
  expect(sent).toEqual([["Butter"]]);
  expect(asked).toEqual([]);
});

test("food eaten while signing out waits is sent before it ends, and nobody is asked", async ({
  page,
}) => {
  const { name, open, sent, atHome } = await twoFoods(page);
  open();
  await openSettings(page);
  const asked = answer(page, true);
  await openPlaces(page);
  await removePlace(page, "Vorratskammer");
  await toSettings(page);
  const places = await holdWrites(page, "**/locations/*");
  await signOutButton(page).press("Enter");
  await places.arrived(1);
  await toEatSoon(page);
  await eat(page, "Joghurt");
  await places.pass();
  await signInAgain(page, name);
  expect(await atHome()).toEqual(["Butter"]);
  expect(sent).toEqual([["Joghurt"]]);
  expect(asked).toEqual([]);
});

const NOES = {
  "with a result": {
    say: (stock: Awaited<ReturnType<typeof holdWrites>>) => stock.reject("stock_changed"),
    why: "Der Vorrat oder die Liste hat sich geändert. Bitte prüfe den aktuellen Stand.",
  },
  "with a 422 for the one command": {
    say: (stock: Awaited<ReturnType<typeof holdWrites>>) => stock.refuse(422),
    why: NOT_SAVED,
  },
  "with a 410 for the whole request": {
    say: (stock: Awaited<ReturnType<typeof holdWrites>>) => stock.refuse(410),
    why: NOT_SAVED,
  },
};
for (const [how, { say, why }] of Object.entries(NOES)) {
  test(`food the server turns down ${how} says so, and stops signing out`, async ({ page }) => {
    const { atHome } = await twoFoods(page);
    const stock = await holdWrites(page, COMMANDS);
    // In ordinary use.
    await eat(page, "Joghurt");
    await say(stock);
    await expect(alertOf(page)).toHaveText(why);
    await expect(eatButton(page, "Joghurt")).toBeVisible();

    await eat(page, "Butter");
    await openSettings(page);
    const asked = answer(page, true);
    await signOutButton(page).press("Enter");
    await stock.arrived(2);
    await expect(signOutButton(page)).toHaveAttribute("aria-busy", "true");
    await say(stock);
    await expect(alertOf(page)).toHaveText(`${OPEN} ${why}`);
    await expect(signOutButton(page)).toHaveAttribute("aria-busy", "false");
    await expect(page).toHaveURL(/\/settings$/);
    await toEatSoon(page);
    await expect(eatButton(page, "Butter")).toBeVisible();
    expect(await atHome()).toEqual(["Butter", "Joghurt"]);
    expect(asked).toEqual([]);
  });
}

// Still unconfirmed when the wait is over.

test("someone who says no to the question stays signed in, and butter is sent", async ({
  page,
}) => {
  const { sent, open, atHome } = await twoFoods(page);
  await eat(page, "Butter");
  await openSettings(page);
  const asked = answer(page, false);
  const { asked: logouts } = await holdWrites(page, LOGOUT);
  await signOutButton(page).press("Enter");
  await expect.poll(() => asked).toEqual([QUESTION]);
  await expect(signOutButton(page)).toHaveAttribute("aria-busy", "false");
  await expect(alertOf(page)).toBeHidden();
  open();
  await tryAgain(page);
  await expect.poll(atHome).toEqual(["Joghurt"]);
  expect(sent).toEqual([["Butter"]]);
  expect(logouts).toEqual([]);
});

test("the question is true of food that has arrived without an answer: it stays saved", async ({
  page,
}) => {
  await page.clock.install();
  const { name, atHome } = await twoFoods(page);
  const stock = await holdAnswer(page, COMMANDS);
  await eat(page, "Butter");
  await stock.done();
  expect(await atHome()).toEqual(["Joghurt"]);
  await openSettings(page);
  const asked = answer(page, true);
  await signOutButton(page).press("Enter");
  await page.clock.fastForward(10_000);
  await expect.poll(() => asked).toEqual([QUESTION]);
  await comeBack(page, name);
  expect(await atHome()).toEqual(["Joghurt"]);
});

// From the yes until signing out has ended.

test("what waits is still sent after the yes, and stays saved", async ({ page }) => {
  const { name, sent, open, atHome, pass } = await leaveWithout(page, "Butter", "Joghurt");
  open();
  await tryAgain(page);
  await expect.poll(atHome).toEqual([]);
  await pass();
  await comeBack(page, name);
  expect(await atHome()).toEqual([]);
  expect(sent).toEqual([["Butter", "Joghurt"]]);
});

for (const [then, refused] of [
  ["signs out", false],
  ["stays signed in", true],
] as const) {
  test(`food eaten after the yes is not taken and says so, and the person ${then}`, async ({
    page,
  }) => {
    const { name, sent, open, atHome, pass, refuse } = await leaveWithout(page, "Butter");
    await toEatSoon(page);
    await eatButton(page, "Joghurt").press("Enter");
    await expect(alertOf(page)).toHaveText(tooLate("Joghurt gegessen"));
    await expectWhole(page);
    await expect(undoOf(page)).toBeHidden();
    await expect(eatButton(page, "Joghurt")).toBeVisible();
    await expect(eatButton(page, "Butter")).toBeHidden();

    if (refused) {
      await refuse();
      await expect(alertOf(page)).toHaveText(`${REFUSED} ${tooLate("Joghurt gegessen")}`);
      open();
      await tryAgain(page);
      await expect.poll(atHome).toEqual(["Joghurt"]);
      expect(sent).toEqual([["Butter"]]);
      await eat(page, "Joghurt");
      await expect.poll(atHome).toEqual([]);
    } else {
      await pass();
      await expect(page).toHaveURL(/\/login/);
      await expect(alertOf(page)).toHaveText(tooLate("Joghurt gegessen"));
      open();
      await comeBack(page, name);
      expect(await atHome()).toEqual(["Butter", "Joghurt"]);
      expect(sent).toEqual([]);
    }
  });
}

// The message names what the toast said last. The server's answer can have changed that.
for (const [which, arrived, said] of [
  ["the server has", true, "Joghurt zur Einkaufsliste hinzugefügt"],
  ["has not arrived", false, "Joghurt gegessen"],
] as const) {
  test(`an undo while the server ends the session is not done and says so, for food that ${which}`, async ({
    page,
  }) => {
    const { name, sent, open, atHome } = await twoFoods(page);
    if (arrived) open();
    await openSettings(page);
    await openPlaces(page);
    await removePlace(page, "Vorratskammer");
    await toSettings(page);
    const asked = answer(page, true);
    const place = await holdWrites(page, "**/locations/*");
    const logout = await holdWrites(page, LOGOUT);
    await signOutButton(page).press("Enter");
    await place.arrived(1);
    await toEatSoon(page);
    await eat(page, "Joghurt");
    if (arrived) await expect.poll(atHome).toEqual(["Butter"]);
    await place.pass();
    await logout.arrived(1);
    expect(asked).toEqual(arrived ? [] : [QUESTION]);
    await expect(page.getByRole("status").getByText(said)).toBeVisible();
    await undoOf(page).press("Enter");
    await expect(alertOf(page)).toHaveText(notUndone(said, arrived));
    await expectWhole(page);
    await expect(eatButton(page, "Joghurt")).toBeHidden();
    await logout.pass();
    await expect(page).toHaveURL(/\/login/);
    await expect(alertOf(page)).toHaveText(notUndone(said, arrived));
    open();
    await comeBack(page, name);
    expect(await atHome()).toEqual(arrived ? ["Butter"] : ["Butter", "Joghurt"]);
    expect(sent).toEqual(arrived ? [["Joghurt"]] : []);
  });
}

test("a step back in a check while the server ends the session keeps the answer, and says so", async ({
  page,
}) => {
  const place = await settings(page);
  const lot = { location_id: place.idOf("fridge"), expires_on: day(20), units: 1 };
  const foods = ["Paprika", "Frischkäse"].map(async (name, index) => ({
    type: "add",
    occurred_at: daysAgo(25 - index),
    food_id: await foodId(page, place.id, name),
    date_kind: "best_before",
    ...lot,
  }));
  await sendCommands(page, place.id, await Promise.all(foods));
  await openPlaces(page);
  await removePlace(page, "Vorratskammer");
  await toSettings(page);
  const change = await holdWrites(page, "**/locations/*");
  const logout = await holdWrites(page, LOGOUT);
  await signOutButton(page).press("Enter");
  await change.arrived(1);
  await page.getByRole("link", { name: "Einkaufen", exact: true }).press("Enter");
  await page.getByRole("link", { name: "Kühlschrank-Check · 2" }).press("Enter");
  await expect(page.getByRole("heading", { name: "Paprika" })).toBeVisible();
  const saved = page.waitForResponse(COMMANDS);
  await page.getByRole("button", { name: "Noch da", exact: true }).press("Enter");
  await expect(page.getByRole("heading", { name: "Frischkäse" })).toBeVisible();
  await saved;
  await change.pass();
  await logout.arrived(1);
  const back = page.getByRole("button", { name: "Zurück", exact: true });
  await back.press("Enter");
  await expect(alertOf(page)).toHaveText(notUndone("Änderung an Vorrat oder Liste", true));
  await expect(page.getByRole("heading", { name: "Frischkäse" })).toBeVisible();
  await expect(page.getByText("2/2")).toBeVisible();
  await expect(back).toBeVisible();
  // The server turns the sign-out down. Now the same step back works.
  await logout.refuse();
  await expect(alertOf(page)).toContainText(REFUSED);
  await back.press("Enter");
  await expect(page.getByRole("heading", { name: "Paprika" })).toBeVisible();
});

test("without a question the same holds: a change to the list is not taken while the session ends", async ({
  page,
}) => {
  await twoFoods(page);
  await openSettings(page);
  const asked = answer(page, true);
  const logout = await holdWrites(page, LOGOUT);
  await signOutButton(page).press("Enter");
  await logout.arrived(1);
  await page.getByRole("link", { name: "Einkaufen", exact: true }).press("Enter");
  await page.getByRole("combobox", { name: "Etwas hinzufügen" }).fill("Kerzen");
  await page.keyboard.press("Enter");
  await expect(alertOf(page)).toHaveText(tooLate("Änderung an Vorrat oder Liste"));
  await expect(page.getByRole("checkbox", { name: /^Kerzen/ })).toBeHidden();
  expect(asked).toEqual([]);
});

// Signing out completes.

for (const [how, retries] of [
  ["", false],
  [", also when a retry learns first that the session is over", true],
] as const) {
  test(`what has not arrived is discarded once signing out completes${how}`, async ({ page }) => {
    const food = await twoFoods(page);
    await eat(page, "Butter");
    await openSettings(page);
    const asked = answer(page, true);
    const logout = await holdAnswer(page, LOGOUT);
    await signOutButton(page).press("Enter");
    await logout.done();
    food.open();
    if (retries) {
      const late = page.waitForResponse((response) => response.url().endsWith("/commands"));
      await tryAgain(page);
      expect((await late).status()).toBe(401);
    }
    logout.answer();
    await comeBack(page, food.name);
    expect(await food.atHome()).toEqual(["Butter", "Joghurt"]);
    expect(food.sent).toEqual(retries ? [["Butter"]] : []);
    expect(asked).toEqual([QUESTION]);
  });
}

// Signing out is stopped, or its answer is lost.

test("nothing is discarded once signing out has stopped, and all is sent in order", async ({
  page,
}) => {
  const { sent, open, atHome, refuse } = await leaveWithout(page, "Joghurt", "Butter");
  await refuse();
  await expect(alertOf(page)).toHaveText(REFUSED);
  expect(await atHome()).toEqual(["Butter", "Joghurt"]);
  open();
  await tryAgain(page);
  await expect.poll(atHome).toEqual([]);
  expect(sent).toEqual([["Joghurt", "Butter"]]);
});

test("with a lost answer to the sign-out and a session that goes on, nothing is discarded", async ({
  page,
}) => {
  const { sent, open, atHome, lose } = await leaveWithout(page, "Joghurt", "Butter");
  await lose();
  await expect(alertOf(page)).toHaveText(UNKNOWN);
  open();
  await tryAgain(page);
  await expect.poll(atHome).toEqual([]);
  expect(sent).toEqual([["Joghurt", "Butter"]]);
});

test("with a lost answer and a session that is over it is an expiry: this phone keeps them", async ({
  page,
}) => {
  const { name, sent, open, atHome, lose } = await leaveWithout(page, "Joghurt", "Butter");
  await lose({ after: true });
  await expect(page).toHaveURL(/\/login/);
  open();
  await signInAgain(page, name);
  await expect.poll(atHome).toEqual([]);
  expect(sent).toEqual([["Joghurt", "Butter"]]);
});

test("a page that is loaded again while it signs out sends butter if the session is not over", async ({
  page,
}) => {
  const { sent, open, atHome } = await leaveWithout(page, "Butter");
  await page.reload();
  await expect(signOutButton(page)).toBeVisible();
  open();
  await tryAgain(page);
  await expect.poll(atHome).toEqual(["Joghurt"]);
  expect(sent).toEqual([["Butter"]]);
});

// Another tab does not know that this one is signing out until it has.

const anotherTab = async (context: BrowserContext, id: string) => {
  const tab = await context.newPage();
  await tab.goto(`/h/${id}`);
  return tab;
};

test("a tab opened after the yes sends what waits, then its own, and signing out loses neither", async ({
  page,
  context,
}) => {
  const { id, name, sent, open, atHome, pass } = await leaveWithout(page, "Butter");
  open();
  const tab = await anotherTab(context, id);
  await expect.poll(atHome).toEqual(["Joghurt"]);
  await eat(tab, "Joghurt");
  await expect.poll(atHome).toEqual([]);
  await expect.poll(() => waiting(tab)).toBe(0);
  await pass();
  await expect(tab).toHaveURL(/\/login/);
  await comeBack(page, name);
  expect(await atHome()).toEqual([]);
  expect(sent).toEqual([["Butter"], ["Joghurt"]]);
});

for (const [how, over] of [
  ["goes on", false],
  ["is over", true],
] as const) {
  test(`with an older tab left behind and a session that ${how}, butter is not lost`, async ({
    page,
    context,
  }) => {
    const food = await twoFoods(page);
    const tab = await anotherTab(context, food.id);
    await expect(eatButton(tab, "Joghurt")).toBeVisible();
    await eat(page, "Butter");
    await openSettings(page);
    answer(page, true);
    const logout = await holdWrites(page, LOGOUT);
    await signOutButton(page).press("Enter");
    await logout.arrived(1);
    await eat(tab, "Joghurt");
    // Closed before its request to sign out has reached the server. Only leaving the page cancels
    // a request that a route holds.
    await page.goto("about:blank");
    await page.close();
    const atHome = async () => {
      const { lots } = await get(tab, `/api/households/${food.id}/stock`);
      return lots.length;
    };
    food.open();
    await tryAgain(tab);
    await expect.poll(atHome).toBe(1);
    // It sends only what it knows of. Butter waits for the next page.
    expect(food.sent).toEqual([["Joghurt"]]);
    await expect.poll(() => waiting(tab)).toBe(1);
    if (over) {
      // The tab leaves first. On its own way to the sign-in page it would stop a page that loads.
      const headers = { origin: new URL(tab.url()).origin };
      await tab.goto("about:blank");
      expect((await tab.request.post("/api/auth/logout", { headers })).ok()).toBe(true);
      await tab.goto(`/h/${food.id}`);
      await signInAgain(tab, food.name);
    } else {
      await tab.reload();
    }
    await expect.poll(atHome).toBe(0);
    expect(food.sent).toEqual([["Joghurt"], ["Butter"]]);
  });
}
