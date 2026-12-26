import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  boxOf,
  chooseLanguage,
  day,
  finger,
  foodId,
  holdAnswer,
  middleOf,
  openLotDate,
  saveLotDate,
  sendCommands,
  signIn,
} from "./support";
import {
  addOf,
  answerExpired,
  cardOf,
  closeOf,
  eat,
  eatInCheck,
  eatLastYoghurt,
  expectReadable,
  type Held,
  inviteHint,
  LONG_NAME,
  LONG_VARIETY,
  leaveAndComeBack,
  PHONE,
  runOut,
  SMALL_PHONE,
  startCheck,
  stopOf,
  stopToasts,
  undoOf,
} from "./toastSupport";

test.describe.configure({ mode: "parallel" });
test.beforeEach(({ page }) => stopToasts(page));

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
  // The phone may still show an answer from before the list was filled, and it already knows of the
  // cream. Once Enter sends a command, no newer answer would come until this test lets it.
  await expect(page.getByRole("button", { name: "Eins mehr" })).toHaveCount(wanted.length);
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

async function finishCheck(page: Page, last?: string): Promise<Held> {
  const eatNext = await startCheck(page, last);
  await (await eatNext(page.getByText("2/2"))).answer();
  return eatNext(page.getByRole("heading", { name: "Kühlschrank ist aktuell" }));
}

/** The button under a finger has to stay the same one: only then does an iPhone click it. */
async function sameButton(button: Locator) {
  const before = await button.elementHandle();
  return async () => expect(await before?.evaluate((element) => element.isConnected)).toBe(true);
}

async function expectAbove(page: Page, sheet: Locator) {
  await expect(sheet).toBeVisible();
  const free = async () => {
    const card = await boxOf(cardOf(page));
    return (await boxOf(sheet)).y - card.y - card.height;
  };
  await expect.poll(free).toBeGreaterThanOrEqual(0);
  expect((await boxOf(cardOf(page))).y).toBeGreaterThanOrEqual(0);
}

const tabs = (page: Page) => page.getByRole("navigation", { name: "Hauptmenü" });
const wayHome = (page: Page) => page.getByRole("link", { name: "Zurück zur Startseite" });

/** Each place, and what the toast there stands above. */
const PLACES: Record<
  string,
  { start: (page: Page) => Promise<Held>; free: (page: Page) => Locator }
> = {
  "on a page": { start: eatLastYoghurt, free: tabs },
  "when a saving is named": { start: skipPurchase, free: tabs },
  "between two cards of a check": {
    start: eatInCheck,
    free: (page) => page.getByRole("button", { name: "Noch da" }),
  },
  "at the end of a check": { start: (page) => finishCheck(page), free: wayHome },
  "above the next expired food": {
    start: answerExpired,
    free: (page) => page.getByRole("dialog", { name: "Datum vorbei" }),
  },
};

for (const [place, { start, free }] of Object.entries(PLACES)) {
  for (const size of [PHONE, SMALL_PHONE]) {
    test(`the toast leaves free what is below, and the answer moves none of its buttons ${place}, ${size.width} px`, async ({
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
      const card = await boxOf(cardOf(page));
      expect(card.y).toBeGreaterThanOrEqual(0);
      expect(card.y + card.height).toBeLessThanOrEqual((await boxOf(free(page))).y);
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
  const hint = inviteHint(page);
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
    await touch.move({ x: at.x, y: at.y - 60 });
    await touch.move({ x: at.x, y: at.y - 260 });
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
    const { sent, answer } = await eatLastYoghurt(page);
    await answer();
    await press(page, middleOf(await boxOf(undoOf(page))));
    await expect(stopOf(page)).toBeVisible();
    await runOut(page);
    await expect(cardOf(page)).toBeHidden();
    await eat(page, "Butter");
    await expect.poll(() => sent).toEqual(["use_up", "use_up"]);
  });
}

test("a press that is cancelled at once does not stop the toast's time", async ({ page }) => {
  const { answer } = await eatLastYoghurt(page);
  await answer();
  await undoOf(page).evaluate((button) => {
    for (const type of ["pointerdown", "pointercancel"]) {
      button.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7 }));
    }
  });
  await runOut(page);
  await expect(cardOf(page)).toBeHidden();
});

test("leaving the app during a touch from before the second action runs nothing", async ({
  page,
}) => {
  const { sent, answer } = await eatLastYoghurt(page);
  const touch = await finger(page);
  await touch.down({ x: 145, y: middleOf(await boxOf(undoOf(page))).y });
  await answer();
  await leaveAndComeBack(page);
  await touch.up();
  await expect(stopOf(page)).toBeVisible();
  await runOut(page);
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
    await runOut(page);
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
    expect(card.y + card.height).toBeLessThanOrEqual((await boxOf(wayHome(page))).y);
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
  const cook = await boxOf(page.getByRole("button", { name: "Das koche ich" }));
  expect(before.y + before.height).toBeLessThanOrEqual(cook.y);
  const touch = await finger(page);
  await touch.down(middleOf(before));
  answer();
  await expect(listed).toBeHidden();
  expect(await boxOf(undoOf(page))).toEqual(before);
  await touch.up();
  await expect(cardOf(page)).toBeHidden();
  await expect.poll(() => sent).toEqual(["shopping_add", "add", "undo"]);
});

test("a toast makes way for a sheet that opens, and is back in its place once it closes", async ({
  page,
}) => {
  await listParmesan(page);
  const onPage = await boxOf(cardOf(page));
  await page.getByRole("button", { name: "Das koche ich" }).click();
  const sheet = page.getByRole("dialog", { name: "Was hast du verbraucht?" });
  await expectAbove(page, sheet);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect.poll(() => boxOf(cardOf(page))).toEqual(onPage);
});

test("the tallest sheet leaves room for a toast that is there as it opens, 320 px", async ({
  page,
}) => {
  await page.setViewportSize(SMALL_PHONE);
  const id = await signIn(page);
  await page.goto(`/h/${id}/food/${await foodId(page, id, "Butter")}`);
  await page.getByRole("button", { name: "Auf die Einkaufsliste" }).click();
  await page.getByRole("button", { name: "Symbol ändern" }).click();
  await expectAbove(page, page.getByRole("dialog", { name: "Symbol auswählen" }));
});

test("a toast that comes during a celebration leaves its buttons free, 320 px", async ({
  page,
}) => {
  await page.setViewportSize(SMALL_PHONE);
  const id = await signIn(page);
  await sendCommands(page, id, [await addOf(page, id, "Butter")]);
  const stats = await (await page.request.get(`/api/households/${id}/stats`)).json();
  await page.reload();
  // The app celebrates only a number that is higher than the one it saw before.
  await expect(inviteHint(page)).toBeVisible();
  await page.route("**/stats", (route) => route.fulfill({ json: { ...stats, total_added: 100 } }));
  let reached = false;
  await page.route("**/commands", (route) => {
    if (!reached) return route.abort();
    const commands: { id: string }[] = route.request().postDataJSON();
    const no = { status: "rejected", reason: "stock_changed" };
    return route.fulfill({ json: commands.map((command) => ({ id: command.id, ...no })) });
  });
  await eat(page, "Butter");
  await page.reload();
  const card = page.getByRole("dialog", { name: "100 Dinge im Blick!" });
  await expect(card).toBeVisible();
  // The server can be reached again and refuses what the phone had kept.
  reached = true;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  const refusal = page.getByRole("alert").filter({ hasText: "hat sich geändert" });
  await expect(refusal).toBeVisible();
  const toast = await boxOf(refusal);
  const first = await boxOf(card.getByRole("button").first());
  expect(toast.y + toast.height).toBeLessThanOrEqual(first.y);
});

/** Takes food from the shopping list on the add screen, which stays open. */
async function addFromList(page: Page) {
  const id = await signIn(page);
  await sendCommands(page, id, [
    { type: "shopping_add", food_id: await foodId(page, id, "Butter") },
  ]);
  await page.reload();
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  const list = page.getByRole("group", { name: "Von deiner Liste" });
  await list.getByRole("button", { name: /Butter/ }).click();
  await expect(undoOf(page)).toBeVisible();
}

for (const { from, start, back } of [
  { from: "a recipe", start: listParmesan, back: "Zurück" },
  { from: "the add screen", start: addFromList, back: "Auspacken beenden" },
]) {
  for (const way of [`“${back}”`, "the browser's Back"]) {
    for (const size of [PHONE, SMALL_PHONE]) {
      test(`a toast that comes along from ${from} with ${way} takes its place on the page behind, ${size.width} px`, async ({
        page,
      }) => {
        await page.setViewportSize(size);
        await start(page);
        if (way === "the browser's Back") await page.goBack();
        else await page.getByRole("button", { name: back }).click();
        await expect(tabs(page)).toBeVisible();
        const gap = async () => {
          const card = await boxOf(cardOf(page));
          return (await boxOf(tabs(page))).y - card.y - card.height;
        };
        await expect.poll(gap).toBeLessThan(60);
        expect(await gap()).toBeGreaterThanOrEqual(0);
      });
    }
  }
}

test("a toast goes up for the buttons of a recipe, and down again on the way back", async ({
  page,
}) => {
  const id = await signIn(page);
  await sendCommands(page, id, [
    await addOf(page, id, "Butter"),
    await addOf(page, id, "Tomaten"),
    {
      type: "save_recipe",
      recipe_id: crypto.randomUUID(),
      name: "Tomatensuppe",
      servings: 2,
      ingredients: [{ food_id: await foodId(page, id, "Tomaten"), amount: "", staple: false }],
    },
  ]);
  await page.reload();
  await eat(page, "Butter");
  await expect(stopOf(page)).toBeVisible();
  const low = await boxOf(cardOf(page));
  await page.getByRole("link", { name: /Tomatensuppe/ }).click();
  await expect(tabs(page)).toBeHidden();
  await expect.poll(async () => (await boxOf(cardOf(page))).y).toBeLessThan(low.y);
  await page.goBack();
  await expect(tabs(page)).toBeVisible();
  await expect.poll(() => boxOf(cardOf(page))).toEqual(low);
});

for (const [way, close] of Object.entries({
  "its Close button": (page: Page) =>
    page.getByRole("dialog").getByRole("button", { name: "Schließen" }).click(),
  Escape: (page: Page) => page.keyboard.press("Escape"),
  "the browser's Back": (page: Page) => page.goBack(),
})) {
  test(`a toast goes up for a sheet, and down again when ${way} closes it`, async ({ page }) => {
    const id = await signIn(page);
    await sendCommands(page, id, [
      {
        type: "save_recipe",
        recipe_id: crypto.randomUUID(),
        name: "Tomatensuppe",
        servings: 2,
        ingredients: [{ food_id: await foodId(page, id, "Parmesan"), amount: "", staple: false }],
      },
    ]);
    await page.goto(`/h/${id}/recipes`);
    await page.getByRole("link", { name: /Tomatensuppe/ }).click();
    const cook = page.getByRole("button", { name: "Das koche ich" });
    const sheet = page.getByRole("dialog", { name: "Was hast du verbraucht?" });
    // An earlier sheet: the app hears of Back from then on, long before this toast does.
    await cook.click();
    await expect(sheet).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await page.getByRole("button", { name: "Parmesan auf die Einkaufsliste" }).click();
    await expect(undoOf(page)).toBeVisible();
    const low = await boxOf(cardOf(page));
    await cook.click();
    await expect(sheet).toBeVisible();
    await expect.poll(async () => (await boxOf(cardOf(page))).y).toBeLessThan(low.y);
    await close(page);
    await expect(sheet).toBeHidden();
    await expect.poll(async () => (await boxOf(cardOf(page))).y).toBe(low.y);
  });
}

test("a toast stands above the keyboard", async ({ page }) => {
  await page.addInitScript(() => {
    // The keyboard of a phone covers the page and only makes the part that can be seen smaller.
    Object.defineProperty(VisualViewport.prototype, "height", { get: () => 480 });
  });
  await eatLastYoghurt(page);
  const card = await boxOf(cardOf(page));
  expect(card.y + card.height).toBeLessThanOrEqual(480);
});

test("a tap elsewhere does what it always does, and the toast keeps its place and its five seconds", async ({
  page,
}) => {
  // What Home still loads pushes the hint down. On a tall screen it stays clear of the toast.
  await page.setViewportSize({ width: 390, height: 1200 });
  await page.clock.install();
  const { sent, answer } = await eatLastYoghurt(page);
  await answer();
  // From here on only the test moves the time, by 2.5 s and 2.5 s again.
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 1000)));
  const before = await boxOf(cardOf(page));
  await page.clock.runFor(1500);
  const touch = await finger(page);
  for (const target of [page.getByRole("heading").first(), inviteHint(page)]) {
    // The list above still closes its gap. A trial waits until the target stands still.
    await target.click({ trial: true });
    await touch.down(middleOf(await boxOf(target)));
    await touch.up();
  }
  await expect(inviteHint(page)).toBeHidden();
  await expect(undoOf(page)).toBeVisible();
  expect(await boxOf(cardOf(page))).toEqual(before);
  // Had a tap started the time again, half of it would be left.
  await page.clock.runFor(2500);
  await expect(cardOf(page)).toBeHidden();
  expect(sent).toEqual(["use_up"]);
});

test("the next change replaces the toast, and only that one can still be undone", async ({
  page,
}) => {
  const { sent, answer } = await eatLastYoghurt(page);
  await answer();
  await eat(page, "Butter");
  await expect(cardOf(page)).toHaveCount(1);
  await expect(cardOf(page)).toContainText("Butter");
  await expect(cardOf(page)).not.toContainText("Joghurt");
  // An undo before this command leaves the phone would only drop it. `sync.test.ts` tests that.
  await expect.poll(() => sent).toEqual(["use_up", "use_up"]);
  await undoOf(page).click();
  await expect(page.getByRole("button", { name: "Aufessen · Butter" })).toBeVisible();
  await expect(cardOf(page)).toBeHidden();
  await expect.poll(() => sent).toEqual(["use_up", "use_up", "undo"]);
  await expect(page.getByRole("button", { name: "Aufessen · Joghurt" })).toBeHidden();
});
