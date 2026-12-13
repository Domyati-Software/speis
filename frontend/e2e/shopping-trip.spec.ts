import { expect, test } from "@playwright/test";
import { foodId, sendCommands, signIn, signUp } from "./support";

// The shopper's list refetches every 15 seconds while a trip runs.
const REFETCH = { timeout: 20_000 };

test("the trip replaces the planning stepper with an editable quantity and undoable actions", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 812 });
  const householdId = await signIn(page);
  const onions = await foodId(page, householdId, "Zwiebeln");
  await sendCommands(page, householdId, [
    { type: "shopping_add", food_id: onions, variant: "rot" },
    { type: "shopping_add", text: "Geburtstagskerzen" },
  ]);
  await page.goto(`/h/${householdId}/shopping`);
  await expect(page.getByRole("link", { name: "Kühlschrank-Check" })).toBeVisible();
  const quantity = page.getByRole("group", { name: "Wie viele Zwiebeln · rot" });
  await quantity.getByRole("button", { name: "Eins mehr" }).click();
  await expect(quantity.getByRole("status")).toHaveText("2");
  await page.getByRole("button", { name: "Ich bin einkaufen" }).click();
  const pill = page.getByRole("button", { name: /Menge für Zwiebeln · rot ändern/ });
  await expect(pill).toHaveText("×2");
  await expect(page.getByRole("button", { name: "Eins mehr" })).toHaveCount(0);
  const candles = page.getByText("Geburtstagskerzen", { exact: true });
  const name = await candles.evaluate((el) => ({
    width: el.clientWidth,
    lines: el.clientHeight / Number.parseFloat(getComputedStyle(el).lineHeight),
  }));
  expect(name.width).toBeGreaterThanOrEqual(140);
  expect(name.lines).toBeCloseTo(1, 1);

  await pill.click();
  const sheet = page.getByRole("dialog", { name: "Zwiebeln · rot" });
  await sheet.getByRole("button", { name: "Eins mehr" }).click();
  await sheet.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(pill).toHaveText("×3");

  const take = page.getByRole("button", { name: "Ich hole Zwiebeln · rot" });
  const release = page.getByRole("button", { name: "Zwiebeln · rot doch nicht holen" });
  const undo = page.getByRole("button", { name: "Rückgängig" });
  await take.click();
  await expect(release).toBeVisible();
  await undo.click();
  await expect(take).toBeVisible();
  await take.click();
  await release.click();
  await expect(take).toBeVisible();
  await undo.click();
  await expect(release).toBeVisible();

  const entry = page.getByRole("checkbox", { name: "Zwiebeln · rot" });
  await entry.check();
  const unpack = page.getByRole("link", { name: "Jetzt auspacken" });
  await expect(unpack).toBeInViewport();
  await expect(page.getByText("1 Artikel im Korb")).toBeVisible();
  const unpackBottom = await unpack.evaluate((el) => el.getBoundingClientRect().bottom);
  expect(unpackBottom).toBeLessThan(await undo.evaluate((el) => el.getBoundingClientRect().top));
  await undo.click();
  await expect(unpack).toBeHidden();
  await expect(release).toBeVisible();
  await page.getByRole("button", { name: "Fertig" }).click();
  await expect(quantity.getByRole("status")).toHaveText("3");
});

test("Anna goes shopping, Ben sees it, they split the list, and Ben's addition reaches Anna", async ({
  page: anna,
  browser,
}) => {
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
  await signUp(ben, `Ben ${suffix}`);
  await ben.getByLabel("Mit Einladungscode beitreten").fill(code);
  await ben.getByRole("button", { name: "Beitreten" }).click();
  await expect(ben.getByText("Einladung in den Haushalt")).toBeVisible();
  await ben.getByRole("button", { name: "Beitreten" }).click();
  await ben.getByRole("button", { name: "Tour überspringen" }).click();
  await ben.getByRole("button", { name: "Nicht jetzt" }).click();
  await expect(ben).toHaveURL(`/h/${householdId}`);

  await sendCommands(anna, householdId, [
    { type: "shopping_add", text: "Brot" },
    { type: "shopping_add", text: "Kaffee" },
  ]);
  // The Shopping tab learns that Ben joined, so Anna does not shop alone.
  await anna.getByRole("link", { name: "Einkaufen" }).click();
  await expect(anna.getByRole("button", { name: "Ich bin einkaufen" })).toBeVisible();

  // Putting something in the basket asks once whether Anna is at the store.
  await anna.getByRole("checkbox", { name: /^Brot/ }).check();
  const question = anna.getByRole("dialog", { name: "Bist du gerade einkaufen?" });
  await expect(question).toContainText("Wir sagen den anderen Bescheid.");
  await question.getByRole("button", { name: "Ja" }).click();
  await expect(question).toBeHidden();
  await expect(anna.getByText(/^Du bist einkaufen, seit \d\d:\d\d/)).toBeVisible();

  await ben.getByRole("link", { name: "Einkaufen" }).click();
  await expect(
    ben.getByText(new RegExp(`^Anna ${suffix} ist einkaufen, seit \\d\\d:\\d\\d`)),
  ).toBeVisible();

  // Ben takes the coffee, and Anna sees it without touching her phone.
  await ben.getByRole("button", { name: "Ich hole Kaffee" }).click();
  await expect(ben.getByText("Du holst das")).toBeVisible();
  await expect(anna.getByText(`Ben ${suffix} holt das`)).toBeVisible(REFETCH);
  await expect(anna.getByRole("button", { name: "Ich hole Kaffee" })).toBeHidden();

  // Ben adds candles, and they reach Anna's list while she shops.
  await ben.getByRole("combobox", { name: "Etwas hinzufügen" }).fill("Geburtstagskerzen");
  await ben.getByRole("button", { name: "Zur Liste hinzufügen" }).click();
  await expect(anna.getByRole("checkbox", { name: /^Geburtstagskerzen/ })).toBeVisible(REFETCH);

  // Fertig ends the trip, and Ben's phone stops saying Anna is shopping.
  await anna.getByRole("button", { name: "Fertig" }).click();
  await expect(anna.getByRole("button", { name: "Ich bin einkaufen" })).toBeVisible();
  await expect(ben.getByText(/ist einkaufen/)).toBeHidden(REFETCH);

  // A "Nein" is remembered on this phone: the next basket does not ask again.
  await anna.getByRole("checkbox", { name: /^Geburtstagskerzen/ }).check();
  await question.getByRole("button", { name: "Nein" }).click();
  await anna.getByRole("checkbox", { name: /^Kaffee/ }).check();
  await expect(question).toBeHidden();
  await phone.close();
});
