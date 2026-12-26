import { expect, type Page, test } from "@playwright/test";
import {
  alertOf,
  elsewhere,
  endToast,
  expectWhole,
  FRIDGE,
  get,
  holdAnswer,
  holdWrites,
  notConfirmed,
  notSaved,
  openPlaces,
  PANTRY,
  placesOf,
  putFoodIn,
  REFUSED,
  removeButton,
  removePlace,
  rest,
  settings,
  undoOf,
} from "./settingsSupport";
import { join, signIn } from "./support";

test.describe.configure({ mode: "parallel" });

for (const [then, gone] of [
  ["undone", false],
  ["saved", true],
] as const) {
  test(`a deleted place stays off a list that is still loading, until it is ${then}`, async ({
    page,
  }) => {
    await page.clock.install();
    const { household, renameFreezer } = await settings(page);
    // A read that is still under way would serve the list too, and there would be none to hold.
    await page.waitForLoadState("networkidle");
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

test("undo does nothing once the deletion is on its way", async ({ page }) => {
  await settings(page);
  await openPlaces(page);
  await removePlace(page, "Vorratskammer");
  const { done, answer } = await holdAnswer(page, "**/locations/*");
  // The page has had no time yet to take the button away.
  await undoOf(page).evaluate((button: HTMLElement) => {
    window.dispatchEvent(new Event("pagehide"));
    button.click();
  });
  await done();
  await expect(undoOf(page)).toBeHidden();
  await expect(removeButton(page, "Kühlschrank")).toBeVisible();
  await expect(removeButton(page, "Vorratskammer")).toBeHidden({ timeout: 1000 });
  answer();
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

test("deleting a place that someone else deleted first promises nothing", async ({ page }) => {
  await page.clock.install();
  const { household, idOf } = await settings(page);
  await openPlaces(page);
  await removePlace(page, "Vorratskammer");
  await elsewhere(page, "DELETE", `${household}/locations/${idOf("pantry")}`);
  const gone = page.waitForResponse((response) => response.request().method() === "DELETE");
  await endToast(page);
  expect((await gone).status()).toBe(404);
  await expect(alertOf(page)).toHaveText(notConfirmed(PANTRY));
  await expectWhole(page);
  await expect(removeButton(page, "Kühlschrank")).toBeVisible();
  await expect(removeButton(page, "Vorratskammer")).toBeHidden();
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
