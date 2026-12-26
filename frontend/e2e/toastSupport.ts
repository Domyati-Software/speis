import { expect, type Locator, type Page } from "@playwright/test";
import {
  boxOf,
  day,
  daysAgo,
  foodId,
  fridge,
  holdAnswer,
  middleOf,
  sendCommands,
  signIn,
} from "./support";

export const PHONE = { width: 390, height: 844 };
export const SMALL_PHONE = { width: 320, height: 568 };

export const undoOf = (page: Page) => page.getByRole("button", { name: "Rückgängig" });
export const stopOf = (page: Page) => page.getByRole("button", { name: "Nicht nachkaufen" });
export const closeOf = (page: Page) =>
  page.getByRole("button", { name: /^(Meldung schließen|Close message)$/ });
export const inviteHint = (page: Page) =>
  page.getByRole("button", { name: "Einladungsvorschlag ausblenden" });
export const cardOf = (page: Page) =>
  page.getByRole("status").filter({ has: page.getByRole("button", { name: /Rückgängig|Undo/ }) });

export async function addOf(page: Page, id: string, name: string, more: object = {}) {
  return {
    type: "add",
    food_id: await foodId(page, id, name),
    location_id: await fridge(page, id),
    expires_on: day(2),
    date_kind: "best_before",
    units: 1,
    ...more,
  };
}

/** A toast whose answer waits. `answer` lets it in and waits until the toast has changed. */
export type Held = { sent: string[]; answer: () => Promise<void> };

/** Leaves no mouse behind, as on a phone. One that rests where the toast appears stops its time. */
async function tap(page: Page, button: Locator) {
  await button.click();
  await page.mouse.move(0, 0);
}

export const eat = (page: Page, name: string) =>
  tap(page, page.getByRole("button", { name: `Aufessen · ${name}` }));

/** Eats the last yoghurt. The answer adds "Nicht nachkaufen" to the toast. */
export async function eatLastYoghurt(page: Page): Promise<Held> {
  const id = await signIn(page);
  await sendCommands(page, id, [await addOf(page, id, "Joghurt"), await addOf(page, id, "Butter")]);
  await page.reload();
  await expect(page.getByRole("button", { name: "Aufessen · Butter" })).toBeVisible();
  // The last part of Home to load. It would wait for the answer that is held from here on.
  await expect(inviteHint(page)).toBeVisible();
  const held = await holdAnswer(page);
  await eat(page, "Joghurt");
  await expect(undoOf(page)).toBeVisible();
  await held.arrived();
  return {
    sent: held.sent,
    answer: async () => {
      held.answer();
      await expect(stopOf(page)).toBeVisible();
    },
  };
}

/** Starts a check of two last packs. Eating one puts it on the shopping list. */
export async function startCheck(page: Page, last = "Frischkäse") {
  const id = await signIn(page);
  const old = (days: number) => ({ occurred_at: daysAgo(days), expires_on: day(20) });
  await sendCommands(page, id, [
    await addOf(page, id, "Paprika", old(25)),
    await addOf(page, id, last, old(24)),
  ]);
  await page.goto(`/h/${id}/check`);
  const eaten = page.getByRole("button", { name: /^(Gegessen|Getrunken)$/ });
  return async (next: Locator): Promise<Held> => {
    const held = await holdAnswer(page);
    await tap(page, eaten);
    await expect(next).toBeVisible();
    await expect(stopOf(page)).toBeHidden();
    await held.arrived();
    return {
      sent: held.sent,
      answer: async () => {
        held.answer();
        await expect(stopOf(page)).toBeVisible();
      },
    };
  };
}

export async function eatInCheck(page: Page): Promise<Held> {
  const eatNext = await startCheck(page);
  return eatNext(page.getByText("2/2"));
}

/** Answers what became of the first expired food. The question about the next one comes up. */
export async function answerExpired(page: Page): Promise<Held> {
  const id = await signIn(page);
  await sendCommands(page, id, [
    await addOf(page, id, "Joghurt", { expires_on: day(-1) }),
    await addOf(page, id, "Hähnchenbrust", { expires_on: day(-2), date_kind: "use_by" }),
  ]);
  await page.reload();
  const sheet = page.getByRole("dialog", { name: "Datum vorbei" });
  await expect(sheet).toBeVisible();
  const held = await holdAnswer(page);
  await tap(page, sheet.getByRole("button", { name: "Gegessen", exact: true }));
  await expect(sheet.getByRole("heading", { name: "Was ist aus Joghurt geworden?" })).toBeVisible();
  await held.arrived();
  return {
    sent: held.sent,
    answer: async () => {
      held.answer();
      await expect(stopOf(page)).toBeVisible();
    },
  };
}

/** Hides the page as switching apps does, and shows it again. */
export async function leaveAndComeBack(page: Page) {
  for (const state of ["hidden", "visible"]) {
    await page.evaluate((visibility) => {
      Object.defineProperty(document, "visibilityState", { value: visibility, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }, state);
  }
}

/** Whole on the screen, at most three lines, and nothing lies over its buttons. */
export async function expectReadable(page: Page, message: string | RegExp) {
  const card = cardOf(page);
  await expect(card).toContainText(message);
  const screen = page.viewportSize() ?? PHONE;
  const box = await boxOf(card);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(screen.width);
  const text = card.getByText(message);
  const lines = await text.evaluate(
    (element) => element.clientHeight / Number.parseFloat(getComputedStyle(element).lineHeight),
  );
  expect(Math.round(lines)).toBeLessThanOrEqual(3);
  for (const part of [text, ...(await card.getByRole("button").all())]) {
    const inner = await boxOf(part);
    expect(inner.x).toBeGreaterThanOrEqual(box.x);
    expect(inner.y).toBeGreaterThanOrEqual(box.y);
    expect(inner.x + inner.width).toBeLessThanOrEqual(box.x + box.width);
    expect(inner.y + inner.height).toBeLessThanOrEqual(box.y + box.height);
    const onTop = await part.evaluate((element, { x, y }) => {
      const hit = document.elementFromPoint(x, y);
      return element.contains(hit) || hit?.contains(element);
    }, middleOf(inner));
    expect(onTop).toBe(true);
  }
  const cut = await text.evaluate((element) => element.scrollHeight > element.clientHeight + 1);
  return { cut };
}

export const LONG_NAME =
  "Selbstgemachte Hühnersuppe mit Gemüse, Nudeln, Petersilie und ganz viel Liebdran";
export const LONG_VARIETY = "nach dem Rezept von Oma Erika aus Husum!";
