import { expect, type Page, type Route } from "@playwright/test";
import { day, foodId, sendCommands, signIn } from "./support";

/** Sends a change to the server that this page does not know of, as someone else would. */
export async function elsewhere(page: Page, method: string, path: string, body?: object) {
  const answer = await page.evaluate(
    async ({ method, path, body }) => {
      const headers = { "content-type": "application/json" };
      const response = await fetch(path, { method, headers, body: JSON.stringify(body) });
      return { ok: response.ok, json: response.status === 204 ? null : await response.json() };
    },
    { method, path, body },
  );
  expect(answer.ok).toBe(true);
  return answer.json;
}

export type Place = { id: string; kind: string };
export const placesOf = (page: Page, household: string): Promise<Place[]> =>
  page.evaluate(async (path) => (await (await fetch(path)).json()).locations, household);

export const undoOf = (page: Page) => page.getByRole("button", { name: "Rückgängig" });
export const removeButton = (page: Page, place: string) =>
  page.getByRole("button", { name: `${place} löschen` });

/** Rests on undo with the keyboard, which stops the toast's time until `endToast`. */
export async function rest(page: Page) {
  await undoOf(page).focus();
}

export async function endToast(page: Page) {
  await undoOf(page).blur();
  await page.clock.fastForward(5000);
}

export async function removePlace(page: Page, place: string) {
  await removeButton(page, place).press("Enter");
  await rest(page);
}

export async function openPlaces(page: Page) {
  await page.getByRole("link", { name: /^Orte/ }).click();
  await page.getByRole("button", { name: "Ändern", exact: true }).click();
}

/** What the app says about a change that waited behind a toast and was not saved. */
export const notSaved = (...changes: string[]) => `Nicht gespeichert: ${changes.join(" und ")}.`;
/** The request is over, and no answer said how. */
export const notConfirmed = (...changes: string[]) =>
  `Nicht bestätigt: ${changes.join(" und ")}. Sobald der Server antwortet, zeigt die App, was gilt.`;
/** The request is still on its way. */
export const stillRunning = (...changes: string[]) =>
  `Nicht bestätigt: ${changes.join(" und ")}. Das kann noch gespeichert werden.`;
/** It began when the server was already ending the session. */
export const tooLate = (change: string) => `Nicht gespeichert: ${change}. Das Abmelden lief schon.`;
/** What was done is undone too late. It `stays` when the server has it. */
export const notUndone = (done: string, stays: boolean) =>
  `Nicht rückgängig gemacht: ${done}. Das Abmelden lief schon${stays ? ", die Änderung bleibt" : ""}.`;
export const PANTRY = "„Vorratskammer“ löschen";
export const FRIDGE = "„Kühlschrank“ löschen";
export const REFUSED = `Ging nicht: ${PANTRY}. Da liegt noch etwas drin.`;

/** Puts yoghurt into a place, so the server refuses to delete it. */
export async function putFoodIn(page: Page, id: string, place: string | undefined, days = 5) {
  const food_id = await foodId(page, id, "Joghurt");
  const lot = { expires_on: day(days), date_kind: "best_before", units: 1 };
  await sendCommands(page, id, [{ type: "add", food_id, location_id: place, ...lot }]);
}

/** Holds everything this page changes in a household. `pass` lets the server have it and `lose`
 * drops it. With `lose({ after: true })` the server has it, and only its answer is lost. With
 * `garble` a gateway answers for the server, which has it. With `refuse` the server says no. */
export async function holdWrites(page: Page, path: string | RegExp = "**/api/households/**") {
  const asked: string[] = [];
  const held: Route[] = [];
  let holding = true;
  await page.route(path, async (route) => {
    if (!holding || route.request().method() === "GET") return route.fallback();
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
    /** As `pass`, through the routes that were there before. */
    fallBack: async () => (await next()).fallback(),
    /** Lets everything through from now on. `page.unroute` would lose a read that is under way. */
    stop: () => {
      holding = false;
    },
    lose: async ({ after = false } = {}) => {
      const route = await next();
      if (after) expect((await route.fetch()).ok()).toBe(true);
      await route.abort("connectionreset");
    },
    garble: async () => {
      const route = await next();
      expect((await route.fetch()).ok()).toBe(true);
      await route.fulfill({ status: 503, body: "upstream connect error" });
    },
    refuse: async (status = 429, detail?: string) =>
      (await next()).fulfill({ status, json: { detail } }),
    /** The server's no to each stock command of a request. */
    reject: async (reason: string) => {
      const route = await next();
      const commands: { id: string }[] = route.request().postDataJSON();
      await route.fulfill({ json: commands.map(({ id }) => ({ id, status: "rejected", reason })) });
    },
  };
}

/** Lets the server have what this page sends to `path`, and keeps its answer until `answer`. */
export async function holdAnswer(page: Page, path: string) {
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  let done = false;
  await page.route(path, async (route) => {
    const response = await route.fetch();
    done = true;
    await held;
    await route.fulfill({ response });
  });
  return { done: () => expect.poll(() => done).toBe(true), answer };
}

/** Signs in and opens the settings. `renameFreezer` tells an old answer from a newer one. */
export async function settings(page: Page) {
  const name = `E2E ${crypto.randomUUID().slice(0, 8)}`;
  const id = await signIn(page, name);
  await page.goto(`/h/${id}/settings`);
  await expect(page.getByRole("link", { name: /^Orte/ })).toContainText("Vorratskammer");
  const household = `/api/households/${id}`;
  const places = await placesOf(page, household);
  const idOf = (kind: string) => places.find((place) => place.kind === kind)?.id;
  const renameFreezer = (name: string) =>
    elsewhere(page, "PATCH", `${household}/locations/${idOf("freezer")}`, { name });
  return { id, name, household, idOf, renameFreezer };
}

export const get = async (page: Page, path: string) => (await page.request.get(path)).json();
export const openRow = (page: Page, name: RegExp) =>
  page.getByRole("link", { name }).press("Enter");

/** Goes to the settings with the keyboard, and rests on undo again. */
export async function toSettings(page: Page) {
  await rest(page);
  const back = page.getByRole("button", { name: "Zurück zum Haushalt" });
  const settingsLink = page.getByRole("link", { name: "Haushalt und Einstellungen" });
  await back.or(settingsLink).first().press("Enter");
  await expect(page.getByRole("button", { name: "Abmelden" })).toBeVisible();
  await rest(page);
}

export const OFFLINE = "Noch angemeldet: Abmelden geht nur mit Internet.";
export const SILENT = "Noch angemeldet: Der Server hat zu lange gebraucht.";
export const OPEN = "Noch angemeldet.";
export const signOutButton = (page: Page) => page.getByRole("button", { name: "Abmelden" });
/** On the sign-in page, as someone who was here before. */
export async function signInAgain(page: Page, name: string) {
  await expect(page).toHaveURL(/\/login/);
  await page.getByLabel("Dein Name").fill(name);
  await page.getByRole("button", { name: "Dev-Anmeldung" }).click();
  await expect(page).toHaveURL(/\/h\//);
}
export const alertOf = (page: Page) => page.getByRole("alert");

/** Every request from now on that would change something. */
export function writesFrom(page: Page) {
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") writes.push(`${request.method()} ${request.url()}`);
  });
  return writes;
}

/** Every error the page shows from now on, also one that is gone again at once or is told twice, and
 * also after the app has loaded another page. */
export async function errorsFrom(page: Page) {
  const texts: string[] = [];
  await page.exposeFunction("tellError", (text: string) => {
    texts.push(text);
  });
  const watch = () => {
    const { tellError } = window as unknown as { tellError: (text: string) => void };
    let last: Element | null = null;
    let told: string | null | undefined;
    new MutationObserver(() => {
      const card = document.querySelector("[data-toasts] [role=alert]");
      const text = card?.textContent;
      if (text && (card !== last || text !== told)) {
        told = text;
        tellError(text);
      }
      last = card;
    }).observe(document, { subtree: true, childList: true, characterData: true });
  };
  await page.addInitScript(watch);
  await page.evaluate(watch);
  return async () => {
    // What the page has told by now arrives before its next answer.
    await expect(page.locator("body")).toBeAttached();
    return texts;
  };
}

/** Nothing of the message is cut off, on the smallest phone either. */
export async function expectWhole(page: Page) {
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
