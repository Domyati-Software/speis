import { type Browser, expect, type Locator, type Page, test } from "@playwright/test";
import {
  addMember,
  boxOf,
  chooseLanguage,
  day,
  doubleText,
  finger,
  foodId,
  holdAnswer,
  middleOf,
  receiptPdf,
  sendCommands,
  signIn,
} from "./support";
import {
  addOf,
  answerExpired,
  cardOf,
  eat,
  eatLastYoghurt,
  expectKept,
  expectReadable,
  inviteHint,
  PHONE,
  runOut,
  SMALL_PHONE,
  stopOf,
  stopToasts,
  undoOf,
  watchUndo,
} from "./toastSupport";

test.describe.configure({ mode: "parallel" });
test.beforeEach(({ page }) => stopToasts(page));

/** What happens while undo shows, or together with it, without a tap on what opens or closes.
 * `waits` comes once the toast is gone, and not before. */
type ByItself = { happens: () => Promise<unknown>; waits?: Locator };
type Waiting = ByItself & { waits: Locator };

const question = (page: Page) => page.getByRole("dialog", { name: "Datum vorbei" });
const askTrip = (page: Page) => page.getByRole("dialog", { name: "Bist du gerade einkaufen?" });
const tabs = (page: Page) => page.getByRole("navigation", { name: "Hauptmenü" });
const stockRead = (page: Page) =>
  page.waitForResponse(
    (response) => response.request().method() === "GET" && response.url().endsWith("/stock"),
  );

/** Eats the last yoghurt while an expired cream waits on the server for the next stock read. */
async function expiredArrives(page: Page): Promise<Waiting> {
  const { id, answer } = await eatLastYoghurt(page);
  await sendCommands(page, id, [
    await addOf(page, id, "Sahne", { expires_on: day(-1), date_kind: "use_by" }),
  ]);
  return {
    happens: async () => {
      const read = stockRead(page);
      await answer();
      await read;
    },
    waits: question(page),
  };
}

/** Takes milk off the list of a household of two, and then puts butter in the basket. */
async function basketAsks(page: Page, browser: Browser): Promise<Waiting> {
  const id = await signIn(page);
  await addMember(browser, page, id, `Ben ${crypto.randomUUID().slice(0, 6)}`);
  await sendCommands(
    page,
    id,
    await Promise.all(
      ["Milch", "Butter"].map(async (name) => ({
        type: "shopping_add",
        food_id: await foodId(page, id, name),
      })),
    ),
  );
  await page.goto(`/h/${id}/shopping`);
  await expect(page.getByText("Die anderen bekommen Bescheid")).toBeVisible();
  await page.getByRole("button", { name: /^Milch/ }).click();
  await page
    .getByRole("dialog", { name: "Milch" })
    .getByRole("button", { name: "Von der Liste" })
    .click();
  await expect(undoOf(page)).toBeVisible();
  return {
    happens: () => page.getByRole("checkbox", { name: /^Butter/ }).check(),
    waits: askTrip(page),
  };
}

async function celebrationArrives(page: Page): Promise<Waiting> {
  const id = await signIn(page);
  await sendCommands(page, id, [await addOf(page, id, "Butter")]);
  const stats = await (await page.request.get(`/api/households/${id}/stats`)).json();
  await page.reload();
  // The app celebrates only a number that is higher than the one it saw before.
  await expect(inviteHint(page)).toBeVisible();
  await page.route("**/stats", (route) => route.fulfill({ json: { ...stats, total_added: 100 } }));
  return {
    happens: async () => {
      const read = page.waitForResponse("**/stats");
      await eat(page, "Butter");
      await read;
    },
    waits: page.getByRole("dialog", { name: "100 Dinge im Blick!" }),
  };
}

/** Opens a recipe for tomatoes, which are at home. `own` are tomatoes that the household entered as
 * a food of its own. */
async function openRecipe(page: Page, own?: string) {
  const id = await signIn(page);
  const food_id = own ?? (await foodId(page, id, "Tomaten"));
  const more = own && {
    type: "create_food",
    id: own,
    name: "Tomaten",
    category: "vegetables",
    location_kind: "fridge",
  };
  await sendCommands(page, id, [
    ...(more ? [more] : []),
    await addOf(page, id, "Tomaten", { food_id }),
    {
      type: "save_recipe",
      recipe_id: crypto.randomUUID(),
      name: "Tomatensuppe",
      servings: 2,
      ingredients: [{ food_id, amount: "", staple: false }],
    },
  ]);
  await page.goto(`/h/${id}/recipes`);
  await page.getByRole("link", { name: /Tomatensuppe/ }).click();
  return id;
}

/** Opens a recipe on a phone that has to load Home first. `load` lets the code of Home in, and
 * `arrive` also waits until Home is there. */
async function openRecipeFarFromHome(page: Page, own?: string) {
  const id = await openRecipe(page, own);
  let load = () => {};
  const held = new Promise<void>((resolve) => {
    load = resolve;
  });
  await page.route(/_tabs\/index\.tsx\?tsr-split/, async (route) => {
    await held;
    await route.continue();
  });
  await page.reload();
  await page.getByRole("button", { name: "Das koche ich" }).click();
  const cooked = page.getByRole("button", { name: "Fertig gekocht" });
  return {
    id,
    cooked,
    load,
    arrive: async () => {
      await expect(tabs(page)).toBeHidden();
      load();
      // The month's card, which leads to another page and can lie under a toast that stands high.
      await expect(page.locator("a[href$='/waste']").first()).toBeVisible();
    },
  };
}

/** Cooks with tomatoes that someone else has meanwhile put together with the ones Speis knows, on a
 * phone that has to load Home first. The server refuses that, and `answer` lets the phone know. */
async function cookRefused(page: Page) {
  const own = crypto.randomUUID();
  const { id, cooked, arrive } = await openRecipeFarFromHome(page, own);
  await page.getByRole("switch").click({ force: true });
  const { foods } = await (await page.request.get(`/api/households/${id}/foods`)).json();
  const known = foods.find(
    (food: { id: string; name: { de: string } }) => food.name.de === "Tomaten" && food.id !== own,
  );
  await sendCommands(page, id, [{ type: "delete_food", food_id: own, replacement_id: known.id }]);
  const { answer } = await holdAnswer(page);
  const refusal = page.getByRole("alert").filter({ hasText: "konnte nicht gespeichert werden" });
  return { cooked, arrive, answer, refusal };
}

/** Someone else eats the yoghurt that the open question is about. */
const eatenElsewhere = async (page: Page, id: string) => {
  const { food_id, location_id, expires_on } = await addOf(page, id, "Joghurt", {
    expires_on: day(-1),
  });
  const lot = { food_id, location_id, expires_on };
  await sendCommands(page, id, [{ type: "use_up", lot, units: 1 }]);
};

/** Someone else enters a food that is past its date for longer than the one in the question. */
const olderElsewhere = async (page: Page, id: string) =>
  sendCommands(page, id, [
    await addOf(page, id, "Sahne", { expires_on: day(-5), date_kind: "best_before" }),
  ]);

const RECEIPT = {
  name: "receipt.pdf",
  mimeType: "application/pdf",
  buffer: receiptPdf("SCHLAGSAHNE         0,99 B"),
};
const receiptField = (page: Page) => page.getByLabel("Kassenbon einlesen");
const receipt = (page: Page) => page.getByRole("region", { name: "Kassenbon", exact: true });

const BY_ITSELF: Record<string, (page: Page, browser: Browser) => Promise<ByItself>> = {
  "an expired food arrives": expiredArrives,
  "a celebration arrives": celebrationArrives,
  "the basket asks about a trip": basketAsks,
  "the food in question is eaten elsewhere": async (page) => {
    const { id, answer } = await answerExpired(page);
    await eatenElsewhere(page, id);
    return {
      happens: async () => {
        await answer();
        await expect(question(page)).toBeHidden();
      },
    };
  },
  "an older food arrives during a question": async (page) => {
    const { id, answer } = await answerExpired(page);
    await olderElsewhere(page, id);
    return {
      happens: async () => {
        const read = stockRead(page);
        await answer();
        await read;
        // The question on the screen is still the same one.
        await expect(question(page).getByRole("heading", { name: /Joghurt/ })).toBeVisible();
      },
    };
  },
  "a question is answered, and the next one comes at once": async (page) => {
    const id = await signIn(page);
    await sendCommands(page, id, [
      await addOf(page, id, "Joghurt", { expires_on: day(-1) }),
      await addOf(page, id, "Hähnchenbrust", { expires_on: day(-2), date_kind: "use_by" }),
    ]);
    await page.reload();
    await expect(question(page)).toBeVisible();
    return {
      happens: async () => {
        await question(page).getByRole("button", { name: "Gegessen", exact: true }).click();
        await expect(question(page).getByRole("heading", { name: /Joghurt/ })).toBeVisible();
        await expect(undoOf(page)).toBeVisible();
      },
    };
  },
  "a recipe is cooked": async (page) => {
    await openRecipe(page);
    await page.getByRole("button", { name: "Das koche ich" }).click();
    return {
      happens: async () => {
        await page.getByRole("button", { name: "Fertig gekocht" }).click();
        await expect(tabs(page)).toBeVisible();
        await expect(undoOf(page)).toBeVisible();
      },
    };
  },
  "a recipe is cooked, and Home takes longer than a second": async (page) => {
    const { cooked, arrive } = await openRecipeFarFromHome(page);
    return {
      happens: async () => {
        await cooked.click();
        await expect(undoOf(page)).toBeVisible();
        await arrive();
      },
    };
  },
  "Home comes late, and then a refusal": async (page) => {
    const { cooked, arrive, answer, refusal } = await cookRefused(page);
    return {
      happens: async () => {
        await cooked.click();
        await expect(undoOf(page)).toBeVisible();
        await arrive();
        answer();
        await expect(refusal).toBeVisible();
      },
    };
  },
  "Home comes late, and then a refusal, each after a tap elsewhere": async (page) => {
    const { cooked, arrive, answer, refusal } = await cookRefused(page);
    return {
      happens: async () => {
        await cooked.click();
        await expect(undoOf(page)).toBeVisible();
        await page.getByRole("heading", { name: "Was hast du verbraucht?" }).tap();
        await arrive();
        await page.getByRole("heading", { level: 1 }).tap();
        answer();
        await expect(refusal).toBeVisible();
      },
    };
  },
  "a recipe is deleted": async (page) => {
    await openRecipe(page);
    await page.getByRole("button", { name: "Rezept bearbeiten" }).click();
    return {
      happens: async () => {
        await page.getByRole("button", { name: "Rezept löschen" }).click();
        await expect(tabs(page)).toBeVisible();
        await expect(undoOf(page)).toBeVisible();
      },
    };
  },
  "a receipt is added": async (page) => {
    await signIn(page);
    await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
    await receiptField(page).setInputFiles(RECEIPT);
    const add = receipt(page).getByRole("button", { name: "1 hinzufügen" });
    await expect(add).toBeVisible();
    return {
      happens: async () => {
        await add.click();
        await expect(tabs(page)).toBeVisible();
        await expect(undoOf(page)).toBeVisible();
      },
    };
  },
  "a receipt has been read": async (page) => {
    const id = await signIn(page);
    await sendCommands(page, id, [
      { type: "shopping_add", food_id: await foodId(page, id, "Butter") },
    ]);
    await page.goto(`/h/${id}/add`);
    const list = page.getByRole("group", { name: "Von deiner Liste" });
    await list.getByRole("button", { name: /Butter/ }).click();
    await expect(undoOf(page)).toBeVisible();
    return {
      happens: async () => {
        await receiptField(page).setInputFiles(RECEIPT);
        await expect(receipt(page)).toBeVisible();
      },
    };
  },
  "a receipt has moved to another household": async (page) => {
    const id = await signIn(page);
    const headers = { Origin: new URL(page.url()).origin };
    for (const [url, data] of [
      ["/api/households", { name: "Ferienhaus" }],
      [
        `/api/households/${id}/receipts/waiting`,
        { store: "rewe", lines: [{ name: "MILCH", text: "MILCH", units: 1 }] },
      ],
    ] as const) {
      expect((await page.request.post(url, { headers, data })).ok()).toBe(true);
    }
    await page.goto(`/h/${id}/add`);
    await page.getByRole("button", { name: "Verschieben" }).click();
    return {
      happens: async () => {
        await page.getByRole("dialog").getByRole("button", { name: "Ferienhaus" }).click();
        await expect(undoOf(page)).toBeVisible();
      },
    };
  },
};

for (const [what, start] of Object.entries(BY_ITSELF)) {
  for (const size of [PHONE, SMALL_PHONE]) {
    test(`where undo stands nothing else acts until the toast is gone: ${what}, ${size.width} px`, async ({
      page,
      browser,
    }) => {
      await page.setViewportSize(size);
      const { happens, waits } = await start(page, browser);
      const watch = await watchUndo(page);
      await happens();
      expect(await watch.end()).toEqual([]);
      if (waits) await expect(waits).toBeVisible();
    });
  }
}

/** Ways to keep a toast, and what ends each. */
const KEEP: Record<string, (page: Page) => Promise<() => Promise<unknown>>> = {
  "a finger": async (page) => {
    const touch = await finger(page);
    await touch.down(middleOf(await boxOf(undoOf(page))));
    return async () => {
      await touch.move({ x: 200, y: 300 });
      await touch.up();
    };
  },
  "the mouse": async (page) => {
    await stopOf(page).hover();
    return () => page.mouse.move(0, 0);
  },
  focus: async (page) => {
    await undoOf(page).focus();
    return () => undoOf(page).blur();
  },
};

for (const [what, keep] of Object.entries(KEEP)) {
  test(`a question that waits for a toast kept by ${what} comes once the toast is gone`, async ({
    page,
  }) => {
    const { happens } = await expiredArrives(page);
    await happens();
    const release = await keep(page);
    await expectKept(page);
    await expect(undoOf(page)).toBeVisible();
    await expect(question(page)).toBeHidden();
    await release();
    await runOut(page);
    await expect(cardOf(page)).toBeHidden();
    await expect(question(page)).toBeVisible();
  });
}

for (const [what, start, from, back] of [
  ["expired food", expiredArrives, "Einkaufen", "Zuhause"],
  ["a trip", basketAsks, "Zuhause", "Einkaufen"],
] as const) {
  test(`a question about ${what} that waits comes when the person is back on its page`, async ({
    page,
    browser,
  }) => {
    const { happens, waits } = await start(page, browser);
    await happens();
    await page.getByRole("link", { name: from, exact: true }).click();
    await expect(undoOf(page)).toBeVisible();
    await runOut(page);
    await expect(undoOf(page)).toBeHidden();
    await expect(waits).toBeHidden();
    await page.getByRole("link", { name: back, exact: true }).click();
    await expect(waits).toBeVisible();
  });
}

test("the basket no longer asks about a trip that was started while the question waited", async ({
  page,
  browser,
}) => {
  const { happens, waits } = await basketAsks(page, browser);
  await happens();
  await page.getByRole("button", { name: "Ich bin einkaufen" }).click();
  await page.getByRole("button", { name: "Fertig" }).click();
  await expect(page.getByRole("button", { name: "Ich bin einkaufen" })).toBeVisible();
  await runOut(page);
  await expect(undoOf(page)).toBeHidden();
  await expect(waits).toBeHidden();
});

test("a refusal that comes while the next page loads stays, and no undo takes its place", async ({
  page,
}) => {
  const { cooked, arrive, answer, refusal } = await cookRefused(page);
  answer();
  await cooked.click();
  await expect(refusal).toBeVisible();
  // Nothing was booked, so it can be tried again.
  await expect(cooked).toBeEnabled();
  await arrive();
  await expect(refusal).toBeVisible();
  await expect(undoOf(page)).toBeHidden();
});

/** What a person does on Home before the next toast comes. */
const NEXT: Record<string, (page: Page) => Promise<unknown>> = {
  "a tap": (page) => eat(page, "Tomatensuppe"),
  "a key": (page) => page.getByRole("button", { name: "Aufessen · Tomatensuppe" }).press("Enter"),
  "a swipe and a tap": async (page) => {
    const at = middleOf(await boxOf(undoOf(page)));
    const touch = await finger(page);
    await touch.down(at);
    for (const y of [20, 40, 60, 80]) await touch.move({ x: at.x, y: at.y + y });
    await touch.up();
    await expect(cardOf(page)).toBeHidden();
    await eat(page, "Tomatensuppe");
  },
};

for (const [what, next] of Object.entries(NEXT)) {
  test(`a toast that ${what} brings leaves the high place of the one before`, async ({ page }) => {
    const { cooked, arrive } = await openRecipeFarFromHome(page);
    await cooked.click();
    await expect(undoOf(page)).toBeVisible();
    await arrive();
    const gap = async () => {
      const card = await boxOf(cardOf(page));
      return (await boxOf(tabs(page))).y - card.y - card.height;
    };
    expect(await gap()).toBeGreaterThan(100);
    await next(page);
    await expect(cardOf(page)).toContainText("Tomatensuppe gegessen");
    expect(await gap()).toBeLessThan(60);
  });
}

test("a finger that rests on undo while the next page arrives still undoes", async ({ page }) => {
  const { cooked, arrive } = await openRecipeFarFromHome(page);
  const { sent, answer } = await holdAnswer(page);
  answer();
  await cooked.click();
  await expect(undoOf(page)).toBeVisible();
  const place = await boxOf(undoOf(page));
  const touch = await finger(page);
  await touch.down(middleOf(place));
  await arrive();
  expect(await boxOf(undoOf(page))).toEqual(place);
  await touch.up();
  await expect(cardOf(page)).toBeHidden();
  await expect.poll(() => sent.at(-1)).toBe("undo");
});

for (const size of [PHONE, SMALL_PHONE]) {
  test(`undo that waits for Home comes down with Back, and stands above the tabs after Forward, ${size.width} px`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    const { cooked, load } = await openRecipeFarFromHome(page);
    await cooked.click();
    await expect(undoOf(page)).toBeVisible();
    const gapAbove = async (part: Locator) => {
      const card = await boxOf(cardOf(page));
      return (await boxOf(part)).y - card.y - card.height;
    };
    await page.goBack();
    await expect(page.getByRole("dialog")).toBeHidden();
    const cook = page.getByRole("button", { name: "Das koche ich" });
    await expect.poll(() => gapAbove(cook)).toBeLessThan(60);
    expect(await gapAbove(cook)).toBeGreaterThanOrEqual(0);
    const home = page.waitForResponse(/_tabs\/index\.tsx\?tsr-split/);
    load();
    await home;
    await page.goForward();
    await expect(tabs(page)).toBeVisible();
    await expect.poll(() => gapAbove(tabs(page))).toBeLessThan(60);
    expect(await gapAbove(tabs(page))).toBeGreaterThanOrEqual(0);
  });
}

test("food added on the way to a page that never comes can still be undone", async ({ page }) => {
  const id = await signIn(page);
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await page.getByRole("group", { name: "Häufig" }).getByRole("button", { name: "Brot" }).click();
  await page.evaluate(() => {
    history.back = () => {};
  });
  const lots = async () =>
    (await (await page.request.get(`/api/households/${id}/stock`)).json()).lots.length;
  await page.getByRole("button", { name: "Auspacken beenden" }).click();
  await expect.poll(lots).toBe(1);
  await undoOf(page).click();
  await expect.poll(lots).toBe(0);
  await expect(page).toHaveURL(/\/add$/);
});

for (const { language, eaten, stop, label, listed, off } of [
  {
    language: "Deutsch",
    eaten: "Gegessen",
    stop: "Nicht nachkaufen",
    label: "Datum vorbei",
    listed: "zur Einkaufsliste hinzugefügt",
    off: "automatisches Nachkaufen aus",
  },
  {
    language: "English",
    eaten: "Eaten",
    stop: "Don’t restock",
    label: "Past its date",
    listed: "added to Shopping",
    off: "Automatic restocking off",
  },
] as const) {
  for (const text of ["ordinary", "doubled"] as const) {
    for (const height of [568, 844]) {
      test(`both actions stand whole above a sheet with ${text} text, 320 x ${height} px, ${language}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: 320, height });
        const id = await signIn(page);
        if (language === "English") {
          await page.goto(`/h/${id}/settings`);
          await chooseLanguage(page, language);
        }
        await sendCommands(page, id, [
          await addOf(page, id, "Joghurt", { expires_on: day(-1) }),
          await addOf(page, id, "Butter", { expires_on: day(-2) }),
        ]);
        if (text === "doubled") await doubleText(page);
        await page.goto(`/h/${id}`);
        const sheet = page.getByRole("dialog", { name: label });
        const { answer } = await holdAnswer(page);
        await sheet.getByRole("button", { name: eaten, exact: true }).click();
        const undo = page.getByRole("button", { name: /^(Rückgängig|Undo)$/ });
        const before = await boxOf(undo);
        answer();
        const stops = page.getByRole("button", { name: stop });
        await expect(stops).toBeVisible();
        expect(await boxOf(undo)).toEqual(before);
        expect(await expectReadable(page, listed)).toEqual({ cut: false });
        const card = await boxOf(cardOf(page));
        expect(card.y + card.height).toBeLessThanOrEqual((await boxOf(sheet)).y);
        const { x, y } = middleOf(await boxOf(stops));
        await page.touchscreen.tap(x, y);
        await expect(cardOf(page)).toContainText(off);
      });
    }
  }
}

/** The sheets of Vorrat, and what opens each. */
const IN_STOCK: Record<string, { opener: string; sheet: string }> = {
  "the batches of a food": { opener: "Alle Butter zeigen", sheet: "Butter" },
  "the category picker": { opener: "Kategorie: Alle Kategorien", sheet: "Kategorie" },
};

for (const [what, { opener, sheet: name }] of Object.entries(IN_STOCK)) {
  for (const [width, height, text] of [
    [390, 844, "ordinary"],
    [320, 844, "doubled"],
    [320, 568, "doubled"],
  ] as const) {
    test(`a toast stands whole above ${what}, and both can be used, ${width} x ${height} px with ${text} text`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      const id = await signIn(page);
      await sendCommands(page, id, [
        await addOf(page, id, "Joghurt", { expires_on: day(3) }),
        await addOf(page, id, "Butter", { expires_on: day(5) }),
        await addOf(page, id, "Butter", { expires_on: day(9) }),
        // With food of one category only there is nothing to pick.
        await addOf(page, id, "Paprika", { expires_on: day(9) }),
      ]);
      if (text === "doubled") await doubleText(page);
      await page.goto(`/h/${id}/inventory`);
      await page.getByRole("button", { name: "Als Bilder zeigen" }).click();
      await page.getByRole("button", { name: "Aktionen für Joghurt" }).click();
      const menu = page.getByRole("dialog", { name: "Aktionen für Joghurt" });
      await menu.getByRole("button", { name: "Aufessen" }).click();
      await expect(stopOf(page)).toBeVisible();
      await page.getByRole("button", { name: opener }).click();
      const sheet = page.getByRole("dialog", { name });
      await expect(sheet).toBeVisible();
      const free = async () => {
        const card = await boxOf(cardOf(page));
        return (await boxOf(sheet)).y - card.y - card.height;
      };
      await expect.poll(free).toBe(8);
      expect(await expectReadable(page, "Einkaufsliste")).toEqual({ cut: false });
      // The last button of the sheet can be reached too.
      const last = sheet.getByRole("button").last();
      await last.scrollIntoViewIfNeeded();
      await expect(last).toBeInViewport({ ratio: 1 });
      await last.click({ trial: true });
      await undoOf(page).tap();
      await expect(cardOf(page)).toBeHidden();
      await expect(sheet).toBeVisible();
    });
  }
}
