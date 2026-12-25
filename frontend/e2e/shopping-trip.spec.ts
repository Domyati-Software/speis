import { expect, type Page, test } from "@playwright/test";
import { foodId, sendCommands, signIn, signUp, toHousehold } from "./support";

/** Lets the 10 seconds pass after which a phone that follows a running trip asks for the list. */
const untilRefetch = (page: Page) => page.clock.fastForward("00:10");
// A request already on its way takes that one's place and can miss the change. The next follows
// in 10 real seconds.
const REFETCH = { timeout: 20_000 };

/** The server's answer to what a phone sends next. The other phone must not refetch
 * before it. */
const saved = (page: Page, method: string, path: string) =>
  page.waitForResponse(
    (response) =>
      response.request().method() === method && response.url().endsWith(path) && response.ok(),
  );

test("Anna goes shopping, Ben sees it, they split the list, and Ben's addition reaches Anna", async ({
  page: anna,
  browser,
}) => {
  await anna.clock.install();
  const suffix = crypto.randomUUID().slice(0, 6);
  const householdId = await signIn(anna, `Anna ${suffix}`);
  const code = await anna.evaluate(async (id) => {
    const response = await fetch(`/api/households/${id}/invites`, { method: "POST" });
    return (await response.json()).code as string;
  }, householdId);
  const phone = await browser.newContext({
    locale: "de-DE",
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  const ben = await phone.newPage();
  await ben.clock.install();
  await signUp(ben, `Ben ${suffix}`);
  await toHousehold(ben);
  await ben.getByLabel("Mit Einladungscode beitreten").fill(code);
  await ben.getByRole("button", { name: "Beitreten" }).click();
  await expect(ben).toHaveURL(`/invite/${code}`);
  await expect(ben.getByText("Einladung in den Haushalt")).toBeVisible();
  await ben.getByRole("button", { name: "Beitreten" }).click();
  await expect(ben).toHaveURL(`/h/${householdId}`);

  await sendCommands(anna, householdId, [
    { type: "shopping_add", text: "Brot" },
    { type: "shopping_add", text: "Kaffee" },
  ]);
  // The Shopping tab learns that Ben joined, so Anna does not shop alone. The button to start is
  // there before that, but only these words speak of others.
  await anna.getByRole("link", { name: "Einkaufen", exact: true }).click();
  await expect(anna.getByRole("button", { name: "Ich bin einkaufen" })).toBeVisible();
  await expect(anna.getByText("Die anderen bekommen Bescheid")).toBeVisible();

  // Putting something in the basket asks once whether Anna is at the store.
  await anna.getByRole("checkbox", { name: /^Brot/ }).check();
  const question = anna.getByRole("dialog", { name: "Bist du gerade einkaufen?" });
  await expect(question).toContainText("Wir sagen den anderen Bescheid.");
  await question.getByRole("button", { name: "Ja" }).click();
  await expect(question).toBeHidden();
  await expect(anna.getByRole("heading", { name: "Noch 1" })).toBeVisible();

  await ben.getByRole("link", { name: "Einkaufen", exact: true }).click();
  await expect(
    ben.getByText(new RegExp(`^Anna ${suffix} ist einkaufen, seit \\d\\d:\\d\\d`)),
  ).toBeVisible();

  // Ben takes the coffee, and Anna sees it without touching her phone.
  const claimed = saved(ben, "POST", "/commands");
  await ben.getByRole("button", { name: "Ich hole Kaffee" }).click();
  await expect(ben.getByText("Du holst das")).toBeVisible();
  await claimed;
  await untilRefetch(anna);
  await expect(anna.getByText(`Ben ${suffix} holt das`)).toBeVisible(REFETCH);
  await expect(anna.getByRole("button", { name: "Ich hole Kaffee" })).toBeHidden();

  // Ben adds candles, and they reach Anna's list while she shops.
  await ben.getByRole("combobox", { name: "Etwas hinzufügen" }).fill("Geburtstagskerzen");
  const added = saved(ben, "POST", "/commands");
  await ben.getByRole("button", { name: "Zur Liste hinzufügen" }).click();
  await added;
  await untilRefetch(anna);
  await expect(anna.getByRole("checkbox", { name: /^Geburtstagskerzen/ })).toBeVisible(REFETCH);

  // The add field keeps focus after a submission. Ben still receives additions.
  const field = ben.getByRole("combobox", { name: "Etwas hinzufügen" });
  await expect(field).toBeFocused();
  await sendCommands(anna, householdId, [{ type: "shopping_add", text: "Servietten" }]);
  await untilRefetch(ben);
  await expect(ben.getByRole("checkbox", { name: "Servietten" })).toBeVisible(REFETCH);
  await expect(field).toBeFocused();

  // Fertig ends the trip, and Ben's phone stops saying Anna is shopping.
  const ended = saved(anna, "DELETE", "/shopping/trip");
  await anna.getByRole("button", { name: "Fertig" }).click();
  await expect(anna.getByRole("button", { name: "Ich bin einkaufen" })).toBeVisible();
  await ended;
  await untilRefetch(ben);
  await expect(ben.getByText(/ist einkaufen/)).toBeHidden(REFETCH);

  // A "Nein" is remembered on this phone: the next basket does not ask again.
  await anna.getByRole("checkbox", { name: /^Geburtstagskerzen/ }).check();
  await question.getByRole("button", { name: "Nein" }).click();
  await anna.getByRole("checkbox", { name: /^Kaffee/ }).check();
  await expect(question).toBeHidden();
  await phone.close();
});

test("someone who lives alone ticks the list off in the shopping mode", async ({
  page,
  context,
}) => {
  const id = await signIn(page);
  await page.getByRole("link", { name: "Einkaufen", exact: true }).click();
  const start = page.getByRole("button", { name: "Ich bin einkaufen" });
  await expect(page.getByRole("combobox", { name: "Etwas hinzufügen" })).toBeVisible();
  await expect(start).toBeHidden();
  await sendCommands(page, id, [
    { type: "shopping_add", food_id: await foodId(page, id, "Milch"), quantity: 2 },
    { type: "shopping_add", food_id: await foodId(page, id, "Brot") },
    { type: "shopping_add", text: "Kerzen" },
  ]);
  await page.reload();
  await start.click();
  await expect(page.getByRole("heading", { name: "Noch 3" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Mehr" })).toBeHidden();

  // The whole row ticks, and the emptied aisle leaves the list.
  await page.getByText("Milch", { exact: true }).click();
  await expect(page.getByRole("heading", { name: "Noch 2" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Milchprodukte & Eier" })).toBeHidden();
  const basket = page.getByRole("button", { name: "Im Korb · 1" });
  await basket.click();
  await page.getByRole("checkbox", { name: "Milch×2" }).uncheck();
  await expect(page.getByRole("heading", { name: "Milchprodukte & Eier" })).toBeVisible();

  await page.getByRole("button", { name: "Noch was vergessen?" }).click();
  const field = page.getByRole("combobox", { name: "Etwas hinzufügen" });
  await expect(field).toBeFocused();
  await field.fill("Servietten");
  await field.press("Enter");
  await expect(page.getByRole("heading", { name: "Noch 4" })).toBeVisible();

  // Without a connection the trip cannot end, but the normal list still comes back.
  await context.setOffline(true);
  await page.getByRole("button", { name: "Fertig" }).click();
  await expect(page.getByRole("heading", { name: "Einkaufen" })).toBeVisible();
  await expect(page.getByText(/^Du bist einkaufen, seit \d\d:\d\d/)).toBeVisible();
  await context.setOffline(false);
  await page.reload();

  for (const name of ["Milch×2", "Brot", "Kerzen", "Servietten"]) {
    await page.getByRole("checkbox", { name }).check();
  }
  await expect(page.getByRole("heading", { name: "Alles im Korb" })).toBeVisible();
  const ended = saved(page, "DELETE", "/shopping/trip");
  await page.getByRole("link", { name: "Jetzt auspacken" }).click();
  await ended;
  await expect(page).toHaveURL(/\/add\?basket=true/);
});

test("a phone that opens the app during a trip does not call a loading list empty", async ({
  page: first,
  browser,
}) => {
  const id = await signIn(first);
  await sendCommands(first, id, [{ type: "shopping_add", text: "Kerzen" }]);
  await first.evaluate((id) => fetch(`/api/households/${id}/shopping/trip`, { method: "PUT" }), id);
  // Signed in, but without the foods a phone keeps from its last visit. They arrive last.
  const phone = await browser.newContext({
    locale: "de-DE",
    storageState: await first.context().storageState(),
  });
  const page = await phone.newPage();
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/\/api\/households\/[^/]+\/foods$/, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(`/h/${id}/shopping`);
  await expect(page.getByRole("button", { name: "Fertig" })).toBeVisible();
  await expect(page.getByText("Deine Liste ist leer")).toBeHidden();
  release();
  await expect(page.getByRole("heading", { name: "Noch 1" })).toBeVisible();
  await phone.close();
});

test("visible aisles move in one tap and keep their order after reload", async ({ page }) => {
  const id = await signIn(page);
  await sendCommands(page, id, [
    { type: "shopping_add", food_id: await foodId(page, id, "Milch") },
    { type: "shopping_add", food_id: await foodId(page, id, "Brot") },
    { type: "shopping_add", text: "Kerzen" },
  ]);
  await page.getByRole("link", { name: "Einkaufen", exact: true }).click();
  const headings = page.getByRole("heading", { name: /^(Milchprodukte|Brot|Sonstiges)/ });
  const milk = "Milchprodukte & Eier";
  const bread = "Brot & Brötchen";
  const other = "Sonstiges";
  await expect(headings).toHaveText([milk, bread, other]);
  const trigger = page.getByRole("button", { name: "Reihenfolge" });
  await trigger.click();
  const sheet = page.getByRole("dialog", { name: "Reihenfolge" });
  await sheet.getByRole("button", { name: "Brot & Brötchen nach oben" }).click();
  await sheet.getByRole("button", { name: "Fertig" }).click();
  await expect(trigger).toBeFocused();
  await expect(headings).toHaveText([bread, milk, other]);
  await page.reload();
  await expect(headings).toHaveText([bread, milk, other]);
  await trigger.click();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  const grouping = page.getByRole("switch", { name: "Nach Kategorie" });
  await grouping.click();
  await expect(trigger).toBeHidden();
  await expect(page.getByRole("heading", { name: "Noch offen · 3" })).toBeVisible();
  await page.reload();
  await expect(grouping).not.toBeChecked();
  await expect(page.getByRole("heading", { name: "Noch offen · 3" })).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(3);
  await grouping.press("Space");
  await expect(headings).toHaveText([bread, milk, other]);
});
