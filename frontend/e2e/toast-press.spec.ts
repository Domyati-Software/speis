import { expect, type Locator, type Page, test } from "@playwright/test";
import { boxOf, finger, holdAnswer, middleOf, type Point, sendCommands, signIn } from "./support";
import {
  addOf,
  answerExpired,
  cardOf,
  closeOf,
  eat,
  eatInCheck,
  eatLastYoghurt,
  expectReadable,
  LONG_NAME,
  leaveAndComeBack,
  PHONE,
  SMALL_PHONE,
  stopOf,
  undoOf,
} from "./toastSupport";

test.describe.configure({ mode: "parallel" });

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
    // Undone before it is sent, it would just be dropped.
    await expect.poll(() => sent).toEqual(["use_up", "set_min_quantity"]);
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
