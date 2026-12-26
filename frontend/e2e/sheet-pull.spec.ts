import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  boxOf,
  doubleText,
  drag,
  finger,
  foodId,
  middleOf,
  type Point,
  sendCommands,
  signIn,
} from "./support";
import {
  addOf,
  cardOf,
  leaveAndComeBack,
  PHONE,
  runOut,
  SMALL_PHONE,
  stopToasts,
  undoOf,
} from "./toastSupport";

test.describe.configure({ mode: "parallel" });

const down = (y: number): Point => ({ x: 0, y });
const closeOf = (sheet: Locator) => sheet.getByRole("button", { name: "Schließen" });
const topOf = async (sheet: Locator) => (await boxOf(sheet)).y;

/** Where a finger can take the sheet: on the bar, beside it, on the lower edge of what the bar
 * takes, and on the heading. */
const PLACES = {
  bar: async (sheet: Locator) => {
    const { x, y, width } = await boxOf(sheet);
    return { x: x + width / 2, y: y + 12 };
  },
  "corner beside the bar": async (sheet: Locator) => {
    const { x, y } = await boxOf(sheet);
    return { x: x + 24, y: y + 6 };
  },
  "last of the bar's 44 px, with a smaller default font": async (sheet: Locator) => {
    const browser = await sheet.page().context().newCDPSession(sheet.page());
    await browser.send("Page.setFontSizes", { fontSizes: { standard: 14, fixed: 12 } });
    const { x, y } = await boxOf(sheet);
    return { x: x + 6, y: y + 43 };
  },
  heading: async (sheet: Locator) => middleOf(await boxOf(sheet.getByRole("heading").first())),
  "line under the heading, below what the bar takes": async (sheet: Locator) => {
    const at = middleOf(await boxOf(sheet.getByText("Kühlschrank", { exact: true })));
    expect(at.y).toBeGreaterThan((await topOf(sheet)) + 44);
    return at;
  },
};

/** The menu of a food. */
async function openMenu(page: Page) {
  const id = await signIn(page);
  await sendCommands(page, id, [
    await addOf(page, id, "Milch"),
    await addOf(page, id, "Butter"),
    await addOf(page, id, "Joghurt"),
  ]);
  await page.reload();
  const opener = page.getByRole("button", { name: "Aktionen für Milch" });
  await expect(opener).toBeVisible();
  await opener.click();
  const sheet = page.getByRole("dialog");
  await expect(sheet).toBeVisible();
  return { id, opener, sheet };
}

/** Makes the screen so short that the page behind a sheet scrolls, and scrolls it. */
async function scrollBehind(page: Page) {
  await page.setViewportSize({ width: 390, height: 600 });
  await page.evaluate(() => window.scrollTo(0, 60));
  const scrolled = () => page.evaluate(() => window.scrollY);
  expect(await scrolled()).toBe(60);
  return scrolled;
}

/** The icons of a food: a sheet with a long list. */
async function openIcons(page: Page) {
  const id = await signIn(page);
  await page.goto(`/h/${id}/food/${await foodId(page, id, "Butter")}`);
  await page.getByRole("button", { name: "Symbol ändern" }).click();
  const sheet = page.getByRole("dialog", { name: "Symbol auswählen" });
  await expect(sheet).toBeVisible();
  return sheet;
}

/** The question after cooking, on the page of a recipe. */
async function openRecipe(page: Page) {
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
  return {
    cook: page.getByRole("button", { name: "Das koche ich" }),
    sheet: page.getByRole("dialog", { name: "Was hast du verbraucht?" }),
  };
}

for (const [place, at] of Object.entries(PLACES)) {
  test(`a sheet goes with the finger and closes, pulled by the ${place}`, async ({ page }) => {
    const { opener, sheet } = await openMenu(page);
    const url = page.url();
    const scrolled = await scrollBehind(page);
    const from = await at(sheet);
    const { y, height } = await boxOf(sheet);
    const way = Math.ceil(height * 0.4);
    const touch = await finger(page);
    await drag(touch, from, down(way));
    await expect.poll(() => topOf(sheet)).toBeCloseTo(y + way, 0);
    await touch.up();
    await expect(sheet).toBeHidden();
    await expect(opener).toBeFocused();
    expect(await scrolled()).toBe(60);
    expect(page.url()).toBe(url);
  });
}

test("a short flick closes the sheet", async ({ page }) => {
  const { sheet } = await openMenu(page);
  const touch = await finger(page);
  await touch.flick(await PLACES.bar(sheet), down(40));
  await expect(sheet).toBeHidden();
});

for (const [how, way] of [
  ["not far enough", down(30)],
  ["up", down(-200)],
  ["to the side", { x: -120, y: 4 }],
] as const) {
  test(`a sheet pulled ${how} stands where it stood`, async ({ page }) => {
    const { sheet } = await openMenu(page);
    const scrolled = await scrollBehind(page);
    const before = await boxOf(sheet);
    const touch = await finger(page);
    await drag(touch, await PLACES.heading(sheet), way);
    expect(await topOf(sheet)).toBeCloseTo(before.y + Math.max(0, way.y), 0);
    await touch.up();
    await expect.poll(() => boxOf(sheet)).toEqual(before);
    expect(await scrolled()).toBe(60);
    // It is not only on its way out.
    await closeOf(sheet).click();
    await expect(sheet).toBeHidden();
  });
}

test("a sheet with choices in it gives a little and holds, until Close", async ({ page }) => {
  const { cook, sheet } = await openRecipe(page);
  await cook.click();
  await sheet.getByText("Reste", { exact: false }).first().click();
  const before = await boxOf(sheet);
  const touch = await finger(page);
  await drag(touch, await PLACES.bar(sheet), down(400));
  const given = (await topOf(sheet)) - before.y;
  expect(given).toBeGreaterThan(8);
  expect(given).toBeLessThan(40);
  await touch.up();
  await expect.poll(() => boxOf(sheet)).toEqual(before);
  await touch.flick(await PLACES.bar(sheet), down(200));
  await expect.poll(() => boxOf(sheet)).toEqual(before);
  await closeOf(sheet).click();
  await expect(sheet).toBeHidden();
});

test("a drag in the content scrolls it and leaves the sheet alone", async ({ page }) => {
  const sheet = await openIcons(page);
  const before = await boxOf(sheet);
  const scrolled = () =>
    sheet.evaluate((panel) =>
      Math.max(...[...panel.querySelectorAll("*")].map((part) => part.scrollTop)),
    );
  const touch = await finger(page);
  await drag(touch, { x: 195, y: 650 }, down(-250));
  await touch.up();
  await expect.poll(scrolled).toBeGreaterThan(100);
  // Back to its beginning, and further.
  for (let again = 0; again < 3; again++) {
    await drag(touch, { x: 195, y: 400 }, down(350));
    expect(await boxOf(sheet)).toEqual(before);
    await touch.up();
  }
  await expect.poll(scrolled).toBe(0);
  expect(await boxOf(sheet)).toEqual(before);
});

test("a drag that begins on Close does nothing", async ({ page }) => {
  const { sheet } = await openMenu(page);
  const before = await boxOf(sheet);
  const touch = await finger(page);
  await drag(touch, middleOf(await boxOf(closeOf(sheet))), down(200));
  expect(await boxOf(sheet)).toEqual(before);
  await touch.up();
  await touch.flick(middleOf(await boxOf(closeOf(sheet))), down(200));
  await page.evaluate(() => new Promise(requestAnimationFrame));
  expect(await boxOf(sheet)).toEqual(before);
});

for (const size of [PHONE, SMALL_PHONE]) {
  test(`undo stays put during a pull and comes down once the sheet is closed, ${size.width} px`, async ({
    page,
  }) => {
    await stopToasts(page);
    await page.setViewportSize(size);
    const { cook, sheet } = await openRecipe(page);
    await page.getByRole("button", { name: "Parmesan auf die Einkaufsliste" }).click();
    await expect(undoOf(page)).toBeVisible();
    const low = await boxOf(cardOf(page));
    await cook.click();
    await expect(sheet).toBeVisible();
    await expect.poll(async () => (await boxOf(cardOf(page))).y).toBeLessThan(low.y);
    const high = await boxOf(cardOf(page));
    const touch = await finger(page);

    await drag(touch, await PLACES.bar(sheet), down(40));
    expect(await boxOf(cardOf(page))).toEqual(high);
    await touch.up();
    await expect.poll(async () => (await boxOf(sheet)).y).toBeGreaterThan(high.y + high.height);
    expect(await boxOf(cardOf(page))).toEqual(high);

    const from = await PLACES.bar(sheet);
    await drag(touch, from, down(size.height - from.y - 20));
    expect(await boxOf(cardOf(page))).toEqual(high);
    await touch.up();
    await expect(sheet).toBeHidden();
    await expect.poll(() => boxOf(cardOf(page))).toEqual(low);
    await undoOf(page).tap();
    await expect(
      page.getByRole("button", { name: "Parmesan auf die Einkaufsliste" }),
    ).toBeVisible();
  });
}

for (const [what, end] of [
  ["the browser takes the finger", (_, touch) => touch.cancel()],
  // The finger that lifts later no longer has the sheet.
  ["the person leaves the app", (page, touch) => leaveAndComeBack(page).then(touch.up)],
] satisfies [
  string,
  (page: Page, touch: Awaited<ReturnType<typeof finger>>) => Promise<unknown>,
][]) {
  test(`a sheet is back in its place when ${what}`, async ({ page }) => {
    const { sheet } = await openMenu(page);
    const before = await boxOf(sheet);
    const touch = await finger(page);
    await drag(touch, await PLACES.bar(sheet), down(250));
    expect(await topOf(sheet)).toBeGreaterThan(before.y + 200);
    await end(page, touch);
    await expect.poll(() => boxOf(sheet)).toEqual(before);
    await touch.flick(await PLACES.bar(sheet), down(60));
    await expect(sheet).toBeHidden();
  });
}

test("a second finger changes nothing about the first one's pull", async ({ page }) => {
  const { sheet } = await openMenu(page);
  const before = await boxOf(sheet);
  const touch = await finger(page);
  const bar = await PLACES.bar(sheet);
  const heading = await PLACES.heading(sheet);
  await touch.down(bar, heading);
  await touch.move({ x: bar.x, y: bar.y + 30 });
  await expect.poll(() => topOf(sheet)).toBeCloseTo(before.y + 30, 0);
  await touch.liftSecond(heading);
  await new Promise((resolve) => setTimeout(resolve, 200));
  await touch.up();
  await expect.poll(() => boxOf(sheet)).toEqual(before);

  await touch.down(bar, heading);
  await touch.move({ x: bar.x, y: bar.y + 300 });
  await touch.liftSecond(heading);
  await touch.up();
  await expect(sheet).toBeHidden();
});

test("a second finger that lifts last where undo comes to stand does not undo", async ({
  page,
}) => {
  await stopToasts(page);
  const undone: string[] = [];
  page.on("request", (request) => {
    if (request.postData()?.includes('"undo"')) undone.push(request.url());
  });
  const { cook, sheet } = await openRecipe(page);
  await page.getByRole("button", { name: "Parmesan auf die Einkaufsliste" }).click();
  const second = middleOf(await boxOf(undoOf(page)));
  await cook.click();
  await expect(sheet).toBeVisible();
  const bar = await PLACES.bar(sheet);
  const to = { x: bar.x, y: bar.y + 250 };
  const touch = await finger(page);
  await touch.down(bar, second);
  await touch.move(to);
  await touch.liftFirst(to);
  await expect(sheet).toBeHidden();
  await touch.up();
  await runOut(page);
  await expect(cardOf(page)).toBeHidden();
  await expect(page.getByText("auf der Liste", { exact: true })).toBeVisible();
  expect(undone).toEqual([]);
});

test("a mouse selects the heading, and pulls by the bar also out of the window", async ({
  page,
}) => {
  const { sheet } = await openMenu(page);
  const before = await boxOf(sheet);
  const words = await boxOf(sheet.getByRole("heading"));
  await page.mouse.move(words.x + 1, words.y + words.height / 2);
  await page.mouse.down();
  await page.mouse.move(words.x + words.width, words.y + words.height + 40, { steps: 5 });
  expect(await boxOf(sheet)).toEqual(before);
  await page.mouse.up();
  expect(await page.evaluate(() => getSelection()?.toString().trim())).toBeTruthy();
  expect(await boxOf(sheet)).toEqual(before);

  const { x, y } = await PLACES.bar(sheet);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, PHONE.height + 80, { steps: 5 });
  await page.mouse.up();
  await expect(sheet).toBeHidden();
});

test("from 640 px there is no pull", async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 844 });
  const { sheet } = await openMenu(page);
  const before = await boxOf(sheet);
  const touch = await finger(page);
  for (const at of [PLACES.bar, PLACES.heading]) {
    await drag(touch, await at(sheet), down(300));
    expect(await boxOf(sheet)).toEqual(before);
    await touch.up();
  }
  await expect(sheet).toBeVisible();
});

test("where the text is so large that the whole sheet scrolls, its heading scrolls and its bar pulls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 400 });
  const { sheet } = await openMenu(page);
  await doubleText(page);
  await expect
    .poll(() => sheet.evaluate((panel) => panel.scrollHeight - panel.clientHeight))
    .toBeGreaterThan(40);
  const before = await boxOf(sheet);
  const touch = await finger(page);
  await drag(touch, await PLACES.heading(sheet), down(-120));
  await touch.up();
  await expect.poll(() => sheet.evaluate((panel) => panel.scrollTop)).toBeGreaterThan(20);
  expect(await boxOf(sheet)).toEqual(before);
  await sheet.evaluate((panel) => panel.scrollTo(0, 0));
  await drag(touch, await PLACES.bar(sheet), down(300));
  await touch.up();
  await expect(sheet).toBeHidden();
});

test("the sheet that took the place of another gives focus back when it is pulled down", async ({
  page,
}) => {
  const { opener, sheet } = await openMenu(page);
  await sheet.getByRole("button", { name: "Umräumen" }).click();
  const next = page.getByRole("dialog", { name: "Wohin mit Milch?" });
  await expect(next).toBeVisible();
  const touch = await finger(page);
  await touch.flick(await PLACES.bar(next), down(80));
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(opener).toBeFocused();
});

/** A recipe that someone began and now leaves with Back. The router holds Back for the answer. */
async function leaveRecipe(page: Page) {
  await signIn(page);
  await page.getByRole("link", { name: "Rezepte" }).click();
  await page.getByRole("link", { name: "Rezept anlegen" }).click();
  await page.getByLabel("Rezeptname").fill("Linsensuppe");
  await page.goBack();
  const sheet = page.getByRole("dialog", { name: "Rezept nicht speichern?" });
  await expect(sheet).toBeVisible();
  return sheet;
}

test("the question before leaving a recipe, pulled down, keeps the recipe", async ({ page }) => {
  const sheet = await leaveRecipe(page);
  const touch = await finger(page);
  await touch.flick(await PLACES.bar(sheet), down(80));
  await expect(sheet).toBeHidden();
  await expect(page.getByLabel("Rezeptname")).toHaveValue("Linsensuppe");
  await page.goBack();
  await expect(sheet).toBeVisible();
});

test.describe("with motion", () => {
  test.use({ contextOptions: { reducedMotion: "no-preference" } });

  /** Notes where the picture of a closed sheet stands at the beginning, in the middle and at the end
   * of its way out. It takes the times itself: a busy machine can show too few frames. */
  const watchLeaving = (page: Page) =>
    page.evaluateHandle(() => {
      const tops: number[] = [];
      const look = () => {
        const panel = document.querySelector(".sheet-leaving > .sheet-panel");
        const [way] = panel?.getAnimations() ?? [];
        if (!panel || !way) return requestAnimationFrame(look);
        way.pause();
        for (const part of [0, 0.5, 1]) {
          way.currentTime = part * Number(way.effect?.getComputedTiming().endTime);
          tops.push(panel.getBoundingClientRect().top);
        }
        way.play();
      };
      look();
      return tops;
    });

  /** Waits until nothing on the sheet moves any more. */
  const settled = (sheet: Locator) =>
    sheet.evaluate((panel) => Promise.all(panel.getAnimations().map(({ finished }) => finished)));

  for (const [what, open] of [
    ["menu", async (page: Page) => (await openMenu(page)).sheet],
    ["question that the router asks", leaveRecipe],
  ] as const) {
    test(`a ${what} leaves from where the finger let go`, async ({ page }) => {
      const sheet = await open(page);
      await settled(sheet);
      const watch = await watchLeaving(page);
      const touch = await finger(page);
      await drag(touch, await PLACES.bar(sheet), down(120));
      const released = await topOf(sheet);
      await touch.up();
      await expect(sheet).toBeHidden();
      await expect.poll(() => watch.evaluate((tops) => tops.length)).toBe(3);
      const [first = 0, middle = 0, last = 0] = await watch.evaluate((tops) => tops);
      expect(first).toBeCloseTo(released, 0);
      expect(middle).toBeGreaterThan(first + 20);
      expect(last).toBeGreaterThanOrEqual(PHONE.height);
      await expect(page.locator(".sheet-leaving")).toHaveCount(0);
    });
  }

  test("a finger takes a sheet that is still on its way in, without a jump", async ({ page }) => {
    const { sheet } = await openMenu(page);
    await settled(sheet);
    const stands = await topOf(sheet);
    const bar = await PLACES.bar(sheet);
    // Half way up, and held there: a test cannot meet it within a third of a second.
    await sheet.evaluate((panel) => {
      const rising = panel.animate(
        [{ transform: "translateY(100px)" }, { transform: "none" }],
        1e6,
      );
      rising.currentTime = 5e5;
    });
    const touch = await finger(page);
    await drag(touch, { x: bar.x, y: bar.y + 50 }, down(20));
    expect(await topOf(sheet)).toBeCloseTo(stands + 70, 0);
    await touch.up();
    await expect.poll(() => topOf(sheet)).toBeCloseTo(stands, 0);
  });
});
