import { expect, type Page, test } from "@playwright/test";
import {
  alertOf,
  errorsFrom,
  get,
  holdWrites,
  OPEN,
  openPlaces,
  removePlace,
  settings,
  signInAgain,
  signOutButton,
  toSettings,
  undoOf,
} from "./settingsSupport";
import { day, foodId, sendCommands, signIn } from "./support";

/** Signing out and the stock commands of this phone, in each of its phases. The changes behind a
 * toast are in `sign-out.spec.ts`, and the settings in `server-change.spec.ts`. */
test.describe.configure({ mode: "parallel" });

const REFUSED = "Noch angemeldet: Abmelden ging nicht.";
const LOGOUT = "**/api/auth/logout";
const QUESTION =
  "Einige Änderungen sind noch nicht gesendet. Abmelden und diese Änderungen auf diesem Gerät verwerfen?";

/** Butter and yoghurt on Eat soon, and a server that hears of no change to them until `open`. */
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
  await page.route("**/commands", async (route) => {
    if (blocked) return route.abort();
    const commands: { lot: { food_id: string } }[] = route.request().postDataJSON();
    sent.push(commands.map((command) => names.get(command.lot.food_id)));
    await route.continue();
  });
  await page.goto(`/h/${place.id}`);
  await expect(page.getByRole("button", { name: "Aufessen · Butter" })).toBeVisible();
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

async function eat(page: Page, name: string) {
  await page.getByRole("button", { name: `Aufessen · ${name}` }).press("Enter");
  await expect(page.getByRole("status").getByText(`${name} gegessen`)).toBeVisible();
}
const toEatSoon = (page: Page) =>
  page.getByRole("link", { name: "Zuhause", exact: true }).press("Enter");
const openSettings = (page: Page) =>
  page.getByRole("link", { name: "Haushalt und Einstellungen" }).press("Enter");

/** Answers the question about unsent changes, and counts how often it was asked. */
function answer(page: Page, yes: boolean) {
  const asked: string[] = [];
  page.on("dialog", async (dialog) => {
    asked.push(dialog.message());
    await (yes ? dialog.accept() : dialog.dismiss());
  });
  return asked;
}

/** Someone eats butter, which the server does not hear of, and signs out without it. The server has
 * not ended the session yet. */
async function leaveWithoutButter(page: Page) {
  const food = await twoFoods(page);
  await eat(page, "Butter");
  await openSettings(page);
  const asked = answer(page, true);
  const logout = await holdWrites(page, LOGOUT);
  await signOutButton(page).press("Enter");
  await logout.arrived(1);
  expect(asked).toEqual([QUESTION]);
  return { ...food, ...logout, questions: asked };
}

for (const stock of ["still blocked", "back"] as const) {
  test(`the yes covers butter, and not the yoghurt eaten after it with the stock ${stock}`, async ({
    page,
  }) => {
    const { name, sent, open, atHome, pass } = await leaveWithoutButter(page);
    const errors = await errorsFrom(page);
    if (stock === "back") open();
    await toEatSoon(page);
    await eat(page, "Joghurt");
    await pass();
    await expect(page).toHaveURL(/\/login/);
    await expect(undoOf(page)).toBeHidden();
    expect(sent).toEqual([]);
    expect(await errors()).toEqual([]);

    open();
    await signInAgain(page, name);
    await expect.poll(atHome).toEqual(["Butter"]);
    expect(sent).toEqual([["Joghurt"]]);
  });
}

/** What this phone keeps for an account: its saved answers, and its commands that wait. */
const keptFor = (page: Page, userId: string) =>
  page.evaluate(
    (userId) =>
      new Promise<{ answers: number; waiting: number }>((resolve, reject) => {
        const open = indexedDB.open("keyval-store");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const store = open.result.transaction("keyval").objectStore("keyval");
          const names = store.getAllKeys();
          const outbox = store.get(`speis.outbox.${userId}`);
          outbox.onsuccess = () => {
            open.result.close();
            const answers = names.result.filter((name) =>
              String(name).startsWith(`speis.answer.${userId}.`),
            );
            resolve({ answers: answers.length, waiting: outbox.result?.length ?? 0 });
          };
        };
      }),
    userId,
  );

test("food kept at a sign-out waits while another account uses the phone, and goes to its own once", async ({
  page,
}) => {
  const { name, sent, open, atHome, pass, stop, questions } = await leaveWithoutButter(page);
  const { id: userId } = await get(page, "/api/me");
  await toEatSoon(page);
  await eat(page, "Joghurt");
  await pass();
  await expect(page).toHaveURL(/\/login/);
  stop();
  open();

  const other = await signIn(page, "Ben");
  await page.reload();
  await expect(page.getByRole("link", { name: "Eine Sache eintragen" })).toBeVisible();
  // A launch with a connection takes the saved answers of everyone else, but not what waits.
  await expect.poll(() => keptFor(page, userId)).toEqual({ answers: 0, waiting: 1 });
  expect((await get(page, "/api/me")).id).not.toBe(userId);
  expect(await get(page, `/api/households/${other}/stock`)).toMatchObject({ lots: [] });
  expect(sent).toEqual([]);

  await openSettings(page);
  await signOutButton(page).press("Enter");
  await signInAgain(page, name);
  // Only the first sign-out asked: what waits for someone else is no reason to ask.
  expect(questions).toEqual([QUESTION]);
  await expect.poll(atHome).toEqual(["Butter"]);
  await expect.poll(async () => (await keptFor(page, userId)).waiting).toBe(0);
  await page.reload();
  await expect(page.getByRole("button", { name: "Aufessen · Butter" })).toBeVisible();
  expect(sent).toEqual([["Joghurt"]]);
});

test("both are sent in their order once signing out has stopped", async ({ page }) => {
  const { sent, open, atHome, refuse } = await leaveWithoutButter(page);
  await toEatSoon(page);
  await eat(page, "Joghurt");
  open();
  await refuse();
  await expect(alertOf(page)).toHaveText(REFUSED);
  await expect.poll(atHome).toEqual([]);
  expect(sent).toEqual([["Butter", "Joghurt"]]);
});

for (const [how, after] of [
  ["is over", true],
  ["is not over", false],
] as const) {
  test(`with a lost answer to the sign-out the server decides: the session ${how}`, async ({
    page,
  }) => {
    const { name, sent, open, atHome, lose } = await leaveWithoutButter(page);
    await toEatSoon(page);
    await eat(page, "Joghurt");
    open();
    await lose({ after });
    if (after) {
      await signInAgain(page, name);
      await expect.poll(atHome).toEqual(["Butter"]);
      expect(sent).toEqual([["Joghurt"]]);
    } else {
      await expect(alertOf(page)).toHaveText("Abmelden nicht bestätigt. Versuch es noch einmal.");
      await expect.poll(atHome).toEqual([]);
      expect(sent).toEqual([["Butter", "Joghurt"]]);
    }
  });
}

test("a page that is loaded again while it signs out sends butter if the session is not over", async ({
  page,
}) => {
  const { sent, open, atHome } = await leaveWithoutButter(page);
  open();
  await page.reload();
  await expect(signOutButton(page)).toBeVisible();
  await expect.poll(atHome).toEqual(["Joghurt"]);
  expect(sent).toEqual([["Butter"]]);
});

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
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(atHome).toEqual(["Joghurt"]);
  expect(sent).toEqual([["Butter"]]);
  expect(logouts).toEqual([]);
});

test("the yes calls off a request that the server has not answered", async ({ page }) => {
  await page.clock.install();
  const { name, atHome } = await twoFoods(page);
  const stock = await holdWrites(page, "**/commands");
  await eat(page, "Butter");
  await stock.arrived(1);
  await openSettings(page);
  const asked = answer(page, true);
  const logout = await holdWrites(page, LOGOUT);
  const calledOff = page.waitForEvent("requestfailed", (request) =>
    request.url().endsWith("/commands"),
  );
  await signOutButton(page).press("Enter");
  await page.clock.fastForward(10_000);
  await calledOff;
  expect(asked).toEqual([QUESTION]);
  await logout.pass();
  await signInAgain(page, name);
  expect(await atHome()).toEqual(["Butter", "Joghurt"]);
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

test("food the server turns down while signing out waits stops it, and says why", async ({
  page,
}) => {
  await twoFoods(page);
  const stock = await holdWrites(page, "**/commands");
  await eat(page, "Joghurt");
  await openSettings(page);
  await signOutButton(page).press("Enter");
  await stock.arrived(1);
  await stock.reject("stock_changed");
  await expect(alertOf(page)).toHaveText(
    `${OPEN} Der Vorrat oder die Liste hat sich geändert. Bitte prüfe den aktuellen Stand.`,
  );
  await expect(signOutButton(page)).toHaveAttribute("aria-busy", "false");
  await expect(page).toHaveURL(/\/settings$/);
});

test("food eaten while the server ends the session is sent when it still gets through", async ({
  page,
}) => {
  const { name, open, sent, atHome } = await twoFoods(page);
  open();
  await openSettings(page);
  const logout = await holdWrites(page, LOGOUT);
  await signOutButton(page).press("Enter");
  await logout.arrived(1);
  await toEatSoon(page);
  await eat(page, "Joghurt");
  await expect.poll(atHome).toEqual(["Butter"]);
  await logout.pass();
  await signInAgain(page, name);
  expect(sent).toEqual([["Joghurt"]]);
});
