import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  boxOf,
  chooseLanguage,
  day,
  daysAgo,
  finger,
  foodId,
  fridge,
  holdAnswer,
  middleOf,
  openLotDate,
  type Point,
  saveLotDate,
  sendCommands,
  signIn,
} from "./support";

test.describe.configure({ mode: "parallel" });

const PHONE = { width: 390, height: 844 };
const SMALL_PHONE = { width: 320, height: 568 };

const undoOf = (page: Page) => page.getByRole("button", { name: "Rückgängig" });
const stopOf = (page: Page) => page.getByRole("button", { name: "Nicht nachkaufen" });
const closeOf = (page: Page) =>
  page.getByRole("button", { name: /^(Meldung schließen|Close message)$/ });
const cardOf = (page: Page) =>
  page.getByRole("status").filter({ has: page.getByRole("button", { name: /Rückgängig|Undo/ }) });

async function addOf(page: Page, id: string, name: string, more: object = {}) {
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
type Held = { sent: string[]; answer: () => Promise<void> };

const eat = (page: Page, name: string) =>
  page.getByRole("button", { name: `Aufessen · ${name}` }).click();

/** Eats the last yoghurt. The answer adds "Nicht nachkaufen" to the toast. */
async function eatLastYoghurt(page: Page): Promise<Held> {
  const id = await signIn(page);
  await sendCommands(page, id, [await addOf(page, id, "Joghurt"), await addOf(page, id, "Butter")]);
  await page.reload();
  await expect(page.getByRole("button", { name: "Aufessen · Butter" })).toBeVisible();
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

/** Skips a purchase on a list longer than the screen. The answer names the saving. */
async function skipPurchase(page: Page): Promise<Held> {
  const id = await signIn(page);
  await sendCommands(page, id, [
    await addOf(page, id, "Sahne", { expires_on: day(10), unit_price_cents: 159 }),
  ]);
  const wanted =
    "Milch Butter Joghurt Eier Zwiebeln Paprika Tomaten Äpfel Gurke Bananen Brot".split(" ");
  await sendCommands(
    page,
    id,
    await Promise.all(
      wanted.map(async (name) => ({ type: "shopping_add", food_id: await foodId(page, id, name) })),
    ),
  );
  await page.goto(`/h/${id}/shopping`);
  const field = page.getByRole("combobox", { name: "Etwas hinzufügen" });
  await field.fill("Sahne");
  // Only once the stock is loaded does the app know that there is some at home.
  await expect(page.getByRole("option", { name: /^Sahne.*zu Hause/ })).toBeVisible();
  await field.press("Enter");
  const held = await holdAnswer(page);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /1 reicht/ })
    .click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await held.arrived();
  return {
    sent: held.sent,
    answer: async () => {
      held.answer();
      await expect(page.getByText(/Geld gespart! Sahne/)).toBeVisible();
    },
  };
}

/** Starts a check of two last packs. Eating one puts it on the shopping list. */
async function startCheck(page: Page, last = "Frischkäse") {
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
    await eaten.click();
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

async function eatInCheck(page: Page): Promise<Held> {
  const eatNext = await startCheck(page);
  return eatNext(page.getByText("2/2"));
}

async function finishCheck(page: Page, last?: string): Promise<Held> {
  const eatNext = await startCheck(page, last);
  await (await eatNext(page.getByText("2/2"))).answer();
  return eatNext(page.getByRole("heading", { name: "Kühlschrank ist aktuell" }));
}

/** Answers what became of the first expired food. The question about the next one comes up. */
async function answerExpired(page: Page): Promise<Held> {
  const id = await signIn(page);
  await sendCommands(page, id, [
    await addOf(page, id, "Joghurt", { expires_on: day(-1) }),
    await addOf(page, id, "Hähnchenbrust", { expires_on: day(-2), date_kind: "use_by" }),
  ]);
  await page.reload();
  const sheet = page.getByRole("dialog", { name: "Datum vorbei" });
  await expect(sheet).toBeVisible();
  const held = await holdAnswer(page);
  await sheet.getByRole("button", { name: "Gegessen", exact: true }).click();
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
async function leaveAndComeBack(page: Page) {
  for (const state of ["hidden", "visible"]) {
    await page.evaluate((visibility) => {
      Object.defineProperty(document, "visibilityState", { value: visibility, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }, state);
  }
}

/** The button under a finger has to stay the same one: only then does an iPhone click it. */
async function sameButton(button: Locator) {
  const before = await button.elementHandle();
  return async () => expect(await before?.evaluate((element) => element.isConnected)).toBe(true);
}

for (const [place, start] of Object.entries({
  "on a page": eatLastYoghurt,
  "when a saving is named": skipPurchase,
  "between two cards of a check": eatInCheck,
  "at the end of a check": (page: Page) => finishCheck(page),
  "above the next expired food": answerExpired,
})) {
  for (const size of [PHONE, SMALL_PHONE]) {
    test(`the answer moves neither undo, its arrow nor close ${place}, ${size.width} px`, async ({
      page,
    }) => {
      await page.setViewportSize(size);
      const { answer } = await start(page);
      const undo = undoOf(page);
      const arrow = undo.locator("svg");
      const close = await boxOf(closeOf(page));
      expect(Math.min(close.width, close.height)).toBeGreaterThanOrEqual(44);
      expect(close.y + close.height).toBeLessThanOrEqual((await boxOf(undo)).y);
      const before = [await boxOf(undo), await boxOf(arrow), close];
      await answer();
      await expect(arrow).toBeVisible();
      expect([await boxOf(undo), await boxOf(arrow), await boxOf(closeOf(page))]).toEqual(before);
    });
  }
}

for (const [part, x] of Object.entries({ "left padding": 8, arrow: 20, middle: 65 })) {
  test(`a touch on the ${part} of undo runs undo while the answer adds an action`, async ({
    page,
  }) => {
    const { sent, answer } = await eatLastYoghurt(page);
    const undo = await boxOf(undoOf(page));
    const stillThere = await sameButton(undoOf(page));
    const touch = await finger(page);
    await touch.down({ x: undo.x + x, y: undo.y + undo.height / 2 });
    await answer();
    await stillThere();
    await touch.up();
    // Commands go out in order. Whatever else the touch did would come before this one.
    await expect(page.getByRole("button", { name: "Aufessen · Joghurt" })).toBeVisible();
    await eat(page, "Butter");
    await expect.poll(() => sent).toEqual(["use_up", "undo", "use_up"]);
  });
}

for (const [x, action, command] of [
  [145, "Rückgängig", "undo"],
  [145, "Nicht nachkaufen", "set_min_quantity"],
  [60, "Rückgängig", "undo"],
  [60, "Nicht nachkaufen", "set_min_quantity"],
] as const) {
  test(`a touch at ${x} px from before the second action runs nothing, then "${action}" works`, async ({
    page,
  }) => {
    const { sent, answer } = await eatLastYoghurt(page);
    const touch = await finger(page);
    await touch.down({ x, y: middleOf(await boxOf(undoOf(page))).y });
    await answer();
    await touch.up();
    await page.getByRole("button", { name: action }).tap();
    await expect.poll(() => sent).toEqual(["use_up", command]);
  });
}

test("Enter on another button during a touch does not make it press the second action", async ({
  page,
}) => {
  const { sent, answer } = await eatLastYoghurt(page);
  const hint = page.getByRole("button", { name: "Einladungsvorschlag ausblenden" });
  await hint.focus();
  const touch = await finger(page);
  await touch.down({ x: 145, y: middleOf(await boxOf(undoOf(page))).y });
  await answer();
  await page.keyboard.press("Enter");
  await expect(hint).toBeHidden();
  await touch.up();
  await undoOf(page).tap();
  await expect.poll(() => sent).toEqual(["use_up", "undo"]);
});

/** Ways a press ends without a tap on what it began on. */
const LOST: Record<string, (page: Page, at: { x: number; y: number }) => Promise<void>> = {
  "has the browser cancel": async (page, at) => {
    const touch = await finger(page);
    await touch.down(at);
    await touch.cancel();
  },
  "slides off": async (page, at) => {
    const touch = await finger(page);
    await touch.down(at);
    await touch.move({ x: at.x, y: at.y + 60 });
    await touch.move({ x: at.x, y: at.y + 260 });
    await touch.up();
  },
  "puts a second finger down during": async (page, at) => {
    const touch = await finger(page);
    await touch.down(at, { x: 60, y: at.y });
    await touch.up();
  },
};

for (const [how, press] of Object.entries(LOST)) {
  test(`a person who ${how} a touch runs nothing, and the toast goes in time`, async ({ page }) => {
    await page.clock.install();
    const { sent, answer } = await eatLastYoghurt(page);
    await answer();
    await press(page, middleOf(await boxOf(undoOf(page))));
    await expect(stopOf(page)).toBeVisible();
    await page.clock.fastForward(5000);
    await expect(cardOf(page)).toBeHidden();
    await eat(page, "Butter");
    await expect.poll(() => sent).toEqual(["use_up", "use_up"]);
  });
}

test("a press that is cancelled at once does not stop the toast's time", async ({ page }) => {
  await page.clock.install();
  const { answer } = await eatLastYoghurt(page);
  await answer();
  await undoOf(page).evaluate((button) => {
    for (const type of ["pointerdown", "pointercancel"]) {
      button.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7 }));
    }
  });
  await page.clock.fastForward(5000);
  await expect(cardOf(page)).toBeHidden();
});

test("leaving the app during a touch from before the second action runs nothing", async ({
  page,
}) => {
  await page.clock.install();
  const { sent, answer } = await eatLastYoghurt(page);
  const touch = await finger(page);
  await touch.down({ x: 145, y: middleOf(await boxOf(undoOf(page))).y });
  await answer();
  await leaveAndComeBack(page);
  await touch.up();
  await expect(stopOf(page)).toBeVisible();
  await page.clock.fastForward(5000);
  await expect(cardOf(page)).toBeHidden();
  await eat(page, "Butter");
  await expect.poll(() => sent).toEqual(["use_up", "use_up"]);
});

for (const [click, init] of Object.entries({
  "with the same pointer": { pointerId: 7 },
  "that names no pointer": {},
})) {
  test(`a cancelled press does not count for a later click ${click}`, async ({ page }) => {
    const { sent, answer } = await eatLastYoghurt(page);
    await answer();
    await stopOf(page).evaluate((button, { pointerId }: { pointerId?: number }) => {
      const pointer = { bubbles: true, pointerId: 7 };
      button.dispatchEvent(new PointerEvent("pointerdown", pointer));
      button.dispatchEvent(new PointerEvent("pointercancel", pointer));
      button.dispatchEvent(
        pointerId === undefined
          ? // An older Safari clicks with a plain mouse event.
            new MouseEvent("click", { bubbles: true, detail: 1 })
          : new PointerEvent("click", { bubbles: true, detail: 1, pointerId }),
      );
    }, init);
    await undoOf(page).tap();
    await expect.poll(() => sent).toEqual(["use_up", "undo"]);
  });
}

test("a touch on undo while a saving is named leaves the shopping list alone", async ({ page }) => {
  const { sent, answer } = await skipPurchase(page);
  const target = await boxOf(undoOf(page));
  const at = middleOf(target);
  // Scroll until the plus of a row lies under undo.
  const more = page.getByRole("button", { name: "Eins mehr" });
  const rows = (await Promise.all((await more.all()).map(boxOf))).map(middleOf);
  const plus = more.nth(rows.findIndex((row) => row.y > at.y));
  await page.evaluate((by) => window.scrollBy(0, by), middleOf(await boxOf(plus)).y - at.y);
  const below = middleOf(await boxOf(plus));
  expect(Math.abs(below.y - at.y)).toBeLessThan(5);
  expect(below.x).toBeLessThan(target.x + target.width);

  const touch = await finger(page);
  await touch.down({ x: below.x, y: at.y });
  await answer();
  await touch.up();
  await expect(cardOf(page)).toBeHidden();
  await plus.tap();
  await expect.poll(() => sent).toEqual(["check_stock", "undo", "shopping_set_quantity"]);
});

/** Whole on the screen, at most three lines, and nothing lies over its buttons. */
async function expectReadable(page: Page, message: string | RegExp) {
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

const LONG_NAME =
  "Selbstgemachte Hühnersuppe mit Gemüse, Nudeln, Petersilie und ganz viel Liebdran";
const LONG_VARIETY = "nach dem Rezept von Oma Erika aus Husum!";

for (const { language, eaten, stop, off, fine, again, label } of [
  {
    language: "Deutsch",
    eaten: "Gegessen",
    stop: "Nicht nachkaufen",
    off: "Hähnchenbrust: automatisches Nachkaufen aus",
    fine: /^Noch gut/,
    again: ": wir fragen in 2 Tagen nochmal",
    label: "Datum vorbei",
  },
  {
    language: "English",
    eaten: "Eaten",
    stop: "Don’t restock",
    off: "Automatic restocking off for Chicken breast",
    fine: /^Still fine/,
    again: ": we ask again in 2 days",
    label: "Past its date",
  },
] as const) {
  test(`long messages fit a 320 px screen and leave the question in place, ${language}`, async ({
    page,
  }) => {
    await page.setViewportSize(SMALL_PHONE);
    await page.clock.install();
    const id = await signIn(page);
    if (language === "English") {
      await page.goto(`/h/${id}/settings`);
      await chooseLanguage(page, language);
    }
    const food_id = crypto.randomUUID();
    await sendCommands(page, id, [
      {
        type: "create_food",
        id: food_id,
        name: LONG_NAME,
        category: "dairy",
        location_kind: "fridge",
      },
    ]);
    await sendCommands(page, id, [
      await addOf(page, id, "Joghurt", { expires_on: day(-1) }),
      await addOf(page, id, "Hähnchenbrust", { expires_on: day(-3), date_kind: "use_by" }),
      await addOf(page, id, "Joghurt", {
        expires_on: day(-2),
        food_id,
        variant: LONG_VARIETY,
      }),
    ]);
    await page.goto(`/h/${id}`);
    const sheet = page.getByRole("dialog", { name: label });
    await sheet.getByRole("button", { name: eaten, exact: true }).click();
    await page.getByRole("button", { name: stop }).click();
    expect(await expectReadable(page, off)).toEqual({ cut: false });
    await sheet.getByRole("button", { name: fine }).click();
    await expect(sheet.getByRole("heading", { name: /Joghurt|Yogurt/ })).toBeVisible();
    expect(await expectReadable(page, again)).toEqual({ cut: false });
    const withToast = await boxOf(sheet);
    await page.clock.fastForward(5000);
    await expect(cardOf(page)).toBeHidden();
    expect(await boxOf(sheet)).toEqual(withToast);
  });
}

for (const screen of [PHONE, SMALL_PHONE]) {
  test(`a name of 80 letters hides no word of what happened, ${screen.width} px`, async ({
    page,
  }) => {
    await page.setViewportSize(screen);
    const id = await signIn(page);
    const food_id = crypto.randomUUID();
    const place = "Kellerregal hinten links neben der Tuere";
    const made = await page.evaluate(
      async ({ path, name }) => {
        const headers = { "content-type": "application/json" };
        const body = JSON.stringify({ name, kind: "pantry" });
        return (await fetch(path, { method: "POST", headers, body })).ok;
      },
      { path: `/api/households/${id}/locations`, name: place },
    );
    expect(made).toBe(true);
    await sendCommands(page, id, [
      {
        type: "create_food",
        id: food_id,
        name: LONG_NAME,
        category: "dairy",
        location_kind: "fridge",
      },
      await addOf(page, id, "Joghurt", { food_id }),
    ]);
    const says = async (words: string) => {
      expect(await expectReadable(page, words)).toEqual({ cut: false });
      // The name is there too, as far as it goes.
      await expect(cardOf(page)).toContainText(LONG_NAME);
    };
    await page.goto(`/h/${id}/food/${food_id}`);
    await page.getByRole("button", { name: "Auf die Einkaufsliste" }).click();
    await says("steht auf der Einkaufsliste");
    await undoOf(page).click();
    const setDate = await openLotDate(page, page.getByRole("button", { name: "Datum ändern" }));
    await setDate.getByRole("button", { name: "+1 Woche" }).click();
    await saveLotDate(page);
    await says("hält sich ~ 1 Woche");
    await page.getByRole("button", { name: "Kühlschrank: umräumen" }).click();
    await page.getByRole("dialog").getByRole("button", { name: place }).click();
    await says(": jetzt ");

    await page.getByRole("button", { name: "Gegessen", exact: true }).click();
    await expect(stopOf(page)).toBeVisible();
    await says("zur Einkaufsliste hinzugefügt");
    await stopOf(page).click();
    await says("automatisches Nachkaufen aus");
  });
}

test("the end of a check stays put beside a long toast, 320 px", async ({ page }) => {
  await page.setViewportSize(SMALL_PHONE);
  const { answer } = await finishCheck(page, "Alkoholfreie Spirituose");
  const totals = page.locator("dl");
  const gone = page.getByRole("heading", { name: /weg waren/ });
  const before = [await boxOf(totals), await boxOf(gone)];
  const clear = async () => {
    const card = await boxOf(cardOf(page));
    expect(card.y + card.height).toBeLessThanOrEqual(before[0]?.y ?? 0);
    expect([await boxOf(totals), await boxOf(gone)]).toEqual(before);
  };
  await answer();
  await clear();
  await stopOf(page).click();
  const off = "Alkoholfreie Spirituose: automatisches Nachkaufen aus";
  expect(await expectReadable(page, off)).toEqual({ cut: false });
  await clear();
});

/** Opens a recipe with tomatoes at home, and puts its missing parmesan on the shopping list. */
async function listParmesan(page: Page) {
  const id = await signIn(page);
  await sendCommands(page, id, [
    await addOf(page, id, "Tomaten"),
    {
      type: "save_recipe",
      recipe_id: crypto.randomUUID(),
      name: "Tomatensuppe",
      servings: 2,
      ingredients: [
        { food_id: await foodId(page, id, "Tomaten"), amount: "", staple: false },
        { food_id: await foodId(page, id, "Parmesan"), amount: "", staple: false },
      ],
    },
  ]);
  await page.goto(`/h/${id}/recipes`);
  await page.getByRole("link", { name: /Tomatensuppe/ }).click();
  const held = await holdAnswer(page);
  const add = page.getByRole("button", { name: "Parmesan auf die Einkaufsliste" });
  await add.click();
  await expect(add).toBeHidden();
  await expect(undoOf(page)).toBeVisible();
  await held.arrived();
  return { ...held, id, add };
}

test("a sheet that opens during a touch on undo does not take it away", async ({ page }) => {
  const { sent, answer, add } = await listParmesan(page);
  answer();
  await page.getByRole("button", { name: "Das koche ich" }).focus();
  const touch = await finger(page);
  await touch.down(middleOf(await boxOf(undoOf(page))));
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", { name: "Was hast du verbraucht?" });
  await expect(sheet).toBeVisible();
  await touch.up();
  await expect(cardOf(page)).toBeHidden();
  await expect.poll(() => sent).toEqual(["shopping_add", "undo"]);
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(add).toBeVisible();
});

test("a sheet that closes during a touch on undo does not take it away", async ({ page }) => {
  const { sent, answer } = await answerExpired(page);
  await answer();
  const touch = await finger(page);
  await touch.down(middleOf(await boxOf(undoOf(page))));
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Datum vorbei" })).toBeHidden();
  await touch.up();
  await expect(cardOf(page)).toBeHidden();
  await expect.poll(() => sent).toEqual(["use_up", "undo"]);
});

test("a recipe's buttons that change during a touch on undo do not move it", async ({ page }) => {
  const { id, sent, answer } = await listParmesan(page);
  const listed = page.getByRole("button", { name: "Alles Fehlende steht auf der Liste" });
  await expect(listed).toBeVisible();
  // Someone else puts parmesan away. The answer brings it: nothing is missing, so a button goes.
  await sendCommands(page, id, [await addOf(page, id, "Parmesan", { expires_on: day(20) })]);
  const before = await boxOf(undoOf(page));
  const touch = await finger(page);
  await touch.down(middleOf(before));
  answer();
  await expect(listed).toBeHidden();
  expect(await boxOf(undoOf(page))).toEqual(before);
  await touch.up();
  await expect(cardOf(page)).toBeHidden();
  await expect.poll(() => sent).toEqual(["shopping_add", "add", "undo"]);
});

test("a finger on the toast keeps it past its five seconds, until it lifts", async ({ page }) => {
  await page.clock.install();
  const { sent, answer } = await eatLastYoghurt(page);
  await answer();
  const touch = await finger(page);
  await touch.down(middleOf(await boxOf(undoOf(page))));
  await page.clock.fastForward(20_000);
  await expect(undoOf(page)).toBeVisible();
  // The finger slides away, so that lifting it is not a tap.
  await touch.move({ x: 200, y: 400 });
  await touch.up();
  await expect(undoOf(page)).toBeVisible();
  await page.clock.fastForward(5000);
  await expect(cardOf(page)).toBeHidden();
  await eat(page, "Butter");
  await expect.poll(() => sent).toEqual(["use_up", "use_up"]);
});

for (const size of [PHONE, SMALL_PHONE]) {
  test(`a finger keeps the toast when a second finger lifts, ${size.width} px`, async ({
    page,
  }) => {
    await page.clock.install();
    await page.setViewportSize(size);
    const { sent, answer } = await eatLastYoghurt(page);
    await answer();
    const first = middleOf(await boxOf(undoOf(page)));
    const second = { x: 60, y: first.y };
    const touch = await finger(page);
    await touch.down(first, second);
    await touch.liftSecond(second);
    await page.clock.fastForward(20_000);
    await expect(undoOf(page)).toBeVisible();
    await touch.up();
    await page.clock.fastForward(5000);
    await expect(cardOf(page)).toBeHidden();
    await eat(page, "Butter");
    await expect.poll(() => sent).toEqual(["use_up", "use_up"]);
  });
}

test("focus that moves to undo after a touch on the message keeps the toast", async ({ page }) => {
  await page.clock.install();
  const { answer } = await eatLastYoghurt(page);
  await answer();
  await page.touchscreen.tap(80, 70);
  await undoOf(page).focus();
  await page.clock.fastForward(20_000);
  await expect(undoOf(page)).toBeFocused();
  await undoOf(page).blur();
  await page.clock.fastForward(5000);
  await expect(cardOf(page)).toBeHidden();
});

test("a mouse press that leaves undo does not stop the toast's time", async ({ page }) => {
  await page.clock.install();
  await eatLastYoghurt(page);
  const { x, y } = middleOf(await boxOf(undoOf(page)));
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 200, { steps: 4 });
  await page.mouse.up();
  await expect(undoOf(page)).toBeVisible();
  await page.clock.fastForward(5000);
  await expect(cardOf(page)).toBeHidden();
});

/** Its five seconds begin again when the finger lifts. */
const LONG_BEFORE_ITS_TIME = { timeout: 3000 };

const WAYS = {
  up: { x: 0, y: -60 },
  left: { x: -60, y: 0 },
  right: { x: 60, y: 0 },
};

/** Moves a finger in small steps, as a hand does. It rests before it lifts, because Chromium drops
 * a tap that follows a flick faster than a hand could. */
async function drag(touch: Awaited<ReturnType<typeof finger>>, from: Point, by: Point) {
  await touch.down(from);
  for (const part of [0.25, 0.5, 0.75, 1]) {
    await touch.move({ x: from.x + by.x * part, y: from.y + by.y * part });
  }
  await new Promise((resolve) => setTimeout(resolve, 200));
}

for (const size of [PHONE, SMALL_PHONE]) {
  for (const [way, by] of Object.entries(WAYS)) {
    test(`a swipe ${way} on undo clears the way to Back and keeps the change, ${size.width} px`, async ({
      page,
    }) => {
      await page.setViewportSize(size);
      const id = await signIn(page);
      await page.goto(`/h/${id}/settings/locations`);
      await page.getByRole("button", { name: "Ändern", exact: true }).click();
      await page.getByRole("button", { name: "Vorratskammer löschen" }).press("Enter");
      const at = middleOf(await boxOf(undoOf(page)));
      const touch = await finger(page);
      await drag(touch, at, by);
      // The card goes with the finger, so the finger is still on the button it began on.
      expect(
        await undoOf(page).evaluate(
          (button, { x, y }) => button.contains(document.elementFromPoint(x, y)),
          { x: at.x + by.x, y: at.y + by.y },
        ),
      ).toBe(true);
      const deleted = page.waitForRequest((request) => request.method() === "DELETE");
      await touch.up();
      await expect(cardOf(page)).toBeHidden(LONG_BEFORE_ITS_TIME);
      await deleted;
      await page.touchscreen.tap(38, 107);
      await expect(page.getByRole("button", { name: "Abmelden" })).toBeVisible();
      await expect(page.getByRole("link", { name: /^Orte/ })).not.toContainText("Vorratskammer");
    });
  }

  test(`a swipe from an action clears the way out of a check and runs nothing, ${size.width} px`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    const { sent, answer } = await eatInCheck(page);
    await answer();
    const touch = await finger(page);
    await drag(touch, middleOf(await boxOf(stopOf(page))), WAYS.up);
    await touch.up();
    await expect(cardOf(page)).toBeHidden(LONG_BEFORE_ITS_TIME);
    await page.touchscreen.tap(38, 38);
    await expect(page).not.toHaveURL(/\/check/);
    expect(sent).toEqual(["use_up"]);
  });
}

for (const [how, by, end] of [
  ["stops short", { x: 0, y: -30 }, { x: 0, y: -30 }],
  ["goes down", { x: 20, y: 120 }, { x: 20, y: 120 }],
  ["goes back", WAYS.up, { x: 0, y: -4 }],
] as const) {
  test(`a swipe that ${how} runs nothing, and the toast is back in its place`, async ({ page }) => {
    await page.clock.install();
    const { sent, answer } = await eatLastYoghurt(page);
    await answer();
    const place = await boxOf(cardOf(page));
    const touch = await finger(page);
    const at = middleOf(await boxOf(undoOf(page)));
    await drag(touch, at, by);
    await touch.move({ x: at.x + end.x, y: at.y + end.y });
    await touch.up();
    await expect.poll(() => boxOf(cardOf(page))).toEqual(place);
    await page.clock.fastForward(5000);
    await expect(cardOf(page)).toBeHidden();
    await eat(page, "Butter");
    await expect.poll(() => sent).toEqual(["use_up", "use_up"]);
  });
}

/** Each pull begins on undo and goes further than a tap. The points are from where it began. */
const PULLS: Record<string, { from: "middle" | "left edge"; way: Point[] }> = {
  "30 px up in one move": { from: "middle", way: [{ x: 0, y: -30 }] },
  "32 px to the left in one move": { from: "left edge", way: [{ x: -32, y: 0 }] },
  "100 px away and back": {
    from: "middle",
    way: [
      { x: -100, y: 0 },
      { x: 0, y: 0 },
    ],
  },
};

for (const size of [PHONE, SMALL_PHONE]) {
  for (const [pull, { from, way }] of Object.entries(PULLS)) {
    for (const pointer of ["mouse", "finger"]) {
      test(`a ${pointer} that presses undo and goes ${pull} does not undo, ${size.width} px`, async ({
        page,
      }) => {
        await page.setViewportSize(size);
        await page.clock.install();
        const { sent, answer } = await eatLastYoghurt(page);
        await answer();
        const undo = await boxOf(undoOf(page));
        const at = { ...middleOf(undo), ...(from === "left edge" && { x: undo.x + 24 }) };
        const to = way.map(({ x, y }) => ({ x: at.x + x, y: at.y + y }));
        const pause = () => new Promise((resolve) => setTimeout(resolve, 200));
        if (pointer === "mouse") {
          await page.mouse.move(at.x, at.y);
          await page.mouse.down();
          for (const { x, y } of to) await page.mouse.move(x, y);
          await pause();
          await page.mouse.up();
          // The mouse holds the toast's time while it is over it.
          await page.mouse.move(at.x, at.y + 300);
        } else {
          const touch = await finger(page);
          await touch.down(at);
          for (const point of to) await touch.move(point);
          await pause();
          await touch.up();
        }
        await expect(undoOf(page)).toBeVisible();
        await page.clock.fastForward(5000);
        await expect(cardOf(page)).toBeHidden();
        await eat(page, "Butter");
        await expect.poll(() => sent).toEqual(["use_up", "use_up"]);
      });
    }
  }
}

test("a mouse that goes away and back while the page is busy does not undo", async ({ page }) => {
  const { sent, answer } = await eatLastYoghurt(page);
  await answer();
  const { x, y } = middleOf(await boxOf(undoOf(page)));
  await page.mouse.move(x, y);
  await page.mouse.down();
  // The page gets both moves as one, which ends where the first began.
  const busy = page.evaluate(() => {
    const until = performance.now() + 400;
    while (performance.now() < until);
  });
  await Promise.all([busy, page.mouse.move(x, y + 100), page.mouse.move(x, y)]);
  await page.mouse.up();
  await expect(undoOf(page)).toBeVisible();
  await eat(page, "Butter");
  await expect.poll(() => sent).toEqual(["use_up", "use_up"]);
});

test("a finger that goes away and back does not undo, even if the browser clicks", async ({
  page,
}) => {
  const { sent, answer } = await eatLastYoghurt(page);
  await answer();
  await undoOf(page).evaluate((button) => {
    const at = (type: string, clientX: number) =>
      button.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          pointerId: 7,
          pointerType: "touch",
          detail: type === "click" ? 1 : 0,
          clientX,
        }),
      );
    at("pointerdown", 300);
    at("pointermove", 200);
    at("pointermove", 300);
    at("pointerup", 300);
    at("click", 300);
  });
  await undoOf(page).tap();
  await eat(page, "Butter");
  await expect.poll(() => sent).toEqual(["use_up", "undo", "use_up"]);
});

test("a mouse dragged across the message selects its text and leaves the toast in place", async ({
  page,
}) => {
  const { answer } = await eatLastYoghurt(page);
  await answer();
  const place = await boxOf(cardOf(page));
  const text = await boxOf(cardOf(page).getByText(/Joghurt/));
  const y = text.y + 10;
  await page.mouse.move(text.x + 1, y);
  await page.mouse.down();
  await page.mouse.move(text.x + 90, y, { steps: 5 });
  expect(await boxOf(cardOf(page))).toEqual(place);
  await page.mouse.up();
  expect(await page.evaluate(() => getSelection()?.toString())).toMatch(/^Joghurt/);
  await expect(undoOf(page)).toBeVisible();
});

const PRESSES: Record<string, (button: Locator) => Promise<void>> = {
  "a tap": (button) => button.tap(),
  "a mouse click": (button) => button.click(),
  Enter: (button) => button.press("Enter"),
  Space: (button) => button.press("Space"),
  "a screen reader": (button) => button.evaluate((element: HTMLElement) => element.click()),
};

for (const size of [PHONE, SMALL_PHONE]) {
  for (const [how, press] of Object.entries(PRESSES)) {
    test(`${how} on close clears the way to Back at once and keeps the change, ${size.width} px`, async ({
      page,
    }) => {
      await page.setViewportSize(size);
      const id = await signIn(page);
      await page.goto(`/h/${id}/settings/locations`);
      await page.getByRole("button", { name: "Ändern", exact: true }).click();
      await page.getByRole("button", { name: "Vorratskammer löschen" }).press("Enter");
      await expect(undoOf(page)).toBeVisible();
      const deleted = page.waitForRequest((request) => request.method() === "DELETE");
      await press(closeOf(page));
      await expect(cardOf(page)).toBeHidden(LONG_BEFORE_ITS_TIME);
      await deleted;
      await page.touchscreen.tap(38, 107);
      await expect(page.getByRole("button", { name: "Abmelden" })).toBeVisible();
      await expect(page.getByRole("link", { name: /^Orte/ })).not.toContainText("Vorratskammer");
    });
  }

  test(`a tap on close clears the way out of a check and runs no action, ${size.width} px`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    const { sent, answer } = await eatInCheck(page);
    await answer();
    await closeOf(page).tap();
    await expect(cardOf(page)).toBeHidden(LONG_BEFORE_ITS_TIME);
    await page.touchscreen.tap(38, 38);
    await expect(page).not.toHaveURL(/\/check/);
    expect(sent).toEqual(["use_up"]);
  });

  for (const [first, second, from, to, after] of [
    ["undo", "close", 5, -5, ["use_up", "undo", "use_up"]],
    ["close", "undo", -5, 5, ["use_up", "use_up"]],
  ] as const) {
    test(`a mouse that presses ${first} and lifts on ${second} runs neither, ${size.width} px`, async ({
      page,
    }) => {
      await page.setViewportSize(size);
      const { sent, answer } = await eatLastYoghurt(page);
      await answer();
      const { x } = middleOf(await boxOf(closeOf(page)));
      const { y } = await boxOf(undoOf(page));
      await page.mouse.move(x, y + from);
      await page.mouse.down();
      await page.mouse.move(x, y + to);
      await page.mouse.up();
      // Close would have taken undo away, and an undo would come before this one.
      await undoOf(page).tap(LONG_BEFORE_ITS_TIME);
      await expect.poll(() => sent).toEqual(["use_up", "undo"]);
    });

    test(`a finger that presses ${first} and slips onto ${second} runs only ${first}, ${size.width} px`, async ({
      page,
    }) => {
      await page.setViewportSize(size);
      const { sent, answer } = await eatLastYoghurt(page);
      await answer();
      const { x } = middleOf(await boxOf(closeOf(page)));
      const { y } = await boxOf(undoOf(page));
      const touch = await finger(page);
      await touch.down({ x, y: y + from });
      await touch.move({ x, y: y + to });
      await touch.up();
      await expect(cardOf(page)).toBeHidden(LONG_BEFORE_ITS_TIME);
      await eat(page, "Butter");
      await expect.poll(() => sent).toEqual(after);
    });
  }
}

test("focus returns to where it was when Enter on close sends the toast away", async ({ page }) => {
  const { sent, answer } = await eatLastYoghurt(page);
  await answer();
  const butter = page.getByRole("button", { name: "Aufessen · Butter" });
  await butter.focus();
  await closeOf(page).focus();
  await page.keyboard.press("Enter");
  await expect(cardOf(page)).toBeHidden(LONG_BEFORE_ITS_TIME);
  await expect(butter).toBeFocused();
  expect(sent).toEqual(["use_up"]);
});

test("focus on close keeps the toast past its five seconds", async ({ page }) => {
  await page.clock.install();
  const { answer } = await eatLastYoghurt(page);
  await answer();
  await closeOf(page).focus();
  await page.clock.fastForward(20_000);
  await expect(undoOf(page)).toBeVisible();
  await closeOf(page).blur();
  await page.clock.fastForward(5000);
  await expect(cardOf(page)).toBeHidden();
});

test("Tab reaches the actions of a toast while a sheet is open, and Escape closes the sheet", async ({
  page,
}) => {
  const { sent, answer } = await answerExpired(page);
  await answer();
  const sheet = page.getByRole("dialog", { name: "Datum vorbei" });
  const buttons = sheet.getByRole("button");
  await buttons.last().focus();
  for (const next of [stopOf(page), undoOf(page), closeOf(page), buttons.first()]) {
    await page.keyboard.press("Tab");
    await expect(next).toBeFocused();
  }
  for (const previous of [closeOf(page), undoOf(page), stopOf(page), buttons.last()]) {
    await page.keyboard.press("Shift+Tab");
    await expect(previous).toBeFocused();
  }
  await undoOf(page).focus();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(undoOf(page)).toBeVisible();
  expect(sent).toEqual(["use_up"]);
});

test("focus goes back into the sheet once an action of the toast has run", async ({ page }) => {
  const { sent, answer } = await answerExpired(page);
  await answer();
  const buttons = page.getByRole("dialog", { name: "Datum vorbei" }).getByRole("button");
  await buttons.last().focus();
  await undoOf(page).press("Enter");
  await expect(cardOf(page)).toBeHidden();
  await expect.poll(() => sent).toEqual(["use_up", "undo"]);
  await expect(buttons.last()).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(buttons.first()).toBeFocused();
});

test("a toast a screen reader rests on stays past its five seconds", async ({ page }) => {
  await page.clock.install();
  const { answer } = await eatLastYoghurt(page);
  await answer();
  // A screen reader moves the focus without a key press or a touch.
  await stopOf(page).focus();
  await page.clock.fastForward(20_000);
  await expect(stopOf(page)).toBeVisible();
  await stopOf(page).blur();
  await page.clock.fastForward(5000);
  await expect(cardOf(page)).toBeHidden();
});

/** Eats two foods. `refuse` lets in the answer that rejects the first, and its red toast comes. */
async function eatRefused(page: Page) {
  const id = await signIn(page);
  await sendCommands(page, id, [
    await addOf(page, id, "Joghurt"),
    await addOf(page, id, "Butter"),
    await addOf(page, id, "Paprika"),
  ]);
  await page.reload();
  const { sent, answer, arrived } = await holdAnswer(page, { reject: true });
  await eat(page, "Butter");
  await arrived();
  await eat(page, "Joghurt");
  await expect(cardOf(page)).toContainText("Joghurt gegessen");
  const refusal = page.getByRole("alert").filter({ hasText: "hat sich geändert" });
  const refuse = async () => {
    answer();
    await expect(refusal).toBeVisible();
    await expect(undoOf(page)).toBeHidden();
  };
  return { sent, refusal, refuse };
}

for (const [name, button] of Object.entries({ undo: undoOf, close: closeOf })) {
  test(`a refusal that replaces the toast during a touch on ${name} stays`, async ({ page }) => {
    const { sent, refusal, refuse } = await eatRefused(page);
    const touch = await finger(page);
    await touch.down(middleOf(await boxOf(button(page))));
    await refuse();
    await touch.up();
    await expect(refusal).toBeVisible();
    await eat(page, "Paprika");
    await expect.poll(() => sent).toEqual(["use_up", "use_up", "use_up"]);
  });
}

for (const size of [PHONE, SMALL_PHONE]) {
  test(`close stands in the same place in a refusal and sends it away, ${size.width} px`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    const { refusal, refuse } = await eatRefused(page);
    const place = await boxOf(closeOf(page));
    const undo = middleOf(await boxOf(undoOf(page)));
    await refuse();
    expect(await boxOf(closeOf(page))).toEqual(place);
    await page.touchscreen.tap(undo.x, undo.y);
    await expect(refusal).toBeVisible();
    await closeOf(page).tap();
    await expect(refusal).toBeHidden(LONG_BEFORE_ITS_TIME);
  });
}

for (const [how, activate] of Object.entries({
  "A mouse click": (button: Locator) => button.click(),
  Enter: (button: Locator) => button.press("Enter"),
  Space: (button: Locator) => button.press("Space"),
  "A screen reader": (button: Locator) =>
    button.evaluate((element: HTMLElement) => element.click()),
})) {
  test(`${how} runs each action of a toast once`, async ({ page }) => {
    const { sent, answer } = await eatLastYoghurt(page);
    await answer();
    await activate(stopOf(page));
    await expect(cardOf(page)).toContainText("automatisches Nachkaufen aus");
    await activate(undoOf(page));
    await expect(cardOf(page)).toBeHidden();
    await eat(page, "Butter");
    await expect.poll(() => sent).toEqual(["use_up", "set_min_quantity", "undo", "use_up"]);
  });
}

test("leaving the app deletes a storage place for good, so its undo goes too", async ({ page }) => {
  const id = await signIn(page);
  await page.goto(`/h/${id}/settings/locations`);
  await page.getByRole("button", { name: "Ändern", exact: true }).click();
  await page.getByRole("button", { name: "Vorratskammer löschen" }).press("Enter");
  // Focus stops the toast's time, so only leaving can end it.
  await undoOf(page).focus();
  const deleted = page.waitForRequest((request) => request.method() === "DELETE");
  await leaveAndComeBack(page);
  await deleted;
  await expect(cardOf(page)).toBeHidden();
});

test("close stands in the same place in a short toast without undo, and works", async ({
  page,
}) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const id = await signIn(page);
  await page.goto(`/h/${id}/settings/receipt-shortcut`);
  await page.getByRole("button", { name: "Neuer Link" }).click();
  await expect(undoOf(page)).toBeVisible();
  const place = await boxOf(closeOf(page));
  await undoOf(page).click();
  await page.getByRole("button", { name: "Link kopieren" }).click();
  const copied = page.getByRole("status").filter({ hasText: "Link kopiert" });
  await expect(copied).toBeVisible();
  await expect(undoOf(page)).toBeHidden();
  expect(await boxOf(closeOf(page))).toEqual(place);
  await closeOf(page).tap(LONG_BEFORE_ITS_TIME);
  await expect(copied).toBeHidden(LONG_BEFORE_ITS_TIME);
});

test("close works beside two actions and three lines under a notch, 320 px", async ({ page }) => {
  await page.setViewportSize(SMALL_PHONE);
  const cdp = await page.context().newCDPSession(page);
  const notch = 47;
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: notch } });
  const id = await signIn(page);
  const food_id = crypto.randomUUID();
  await sendCommands(page, id, [
    {
      type: "create_food",
      id: food_id,
      name: LONG_NAME,
      category: "dairy",
      location_kind: "fridge",
    },
    await addOf(page, id, "Joghurt", { food_id }),
  ]);
  await page.reload();
  await expect(page.getByRole("button", { name: `Aufessen · ${LONG_NAME}` })).toBeVisible();
  const held = await holdAnswer(page);
  await eat(page, LONG_NAME);
  await held.arrived();
  const places = async () => [await boxOf(undoOf(page)), await boxOf(closeOf(page))];
  const before = await places();
  held.answer();
  await expect(stopOf(page)).toBeVisible();
  expect(await places()).toEqual(before);
  expect(await expectReadable(page, "zur Einkaufsliste hinzugefügt")).toEqual({ cut: false });
  expect((await boxOf(cardOf(page))).y).toBeGreaterThanOrEqual(notch);
  await closeOf(page).tap();
  await expect(cardOf(page)).toBeHidden(LONG_BEFORE_ITS_TIME);
});
