import {
  type Browser,
  type BrowserContext,
  expect as expectSoon,
  type Page,
  type Request,
  test,
} from "@playwright/test";
import { day, foodId, fridge, sendCommands, signIn } from "./support";

// Each test opens the app several times. On a busy machine the dev server takes over 10 s to hand out
// its modules for one of them.
const expect = expectSoon.configure({ timeout: 30_000 });
test.describe.configure({ timeout: 120_000 });

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** What Home asks for, and where. The device saves each of these answers. */
const REQUESTS = {
  firstCheck: /\/first-check$/,
  foods: /\/foods$/,
  household: /\/households\/[^/]+$/,
  impact: /\/impact$/,
  imports: /\/ebon-imports$/,
  me: /\/api\/me$/,
  recipes: /\/recipes$/,
  stock: /\/stock$/,
};
type Name = keyof typeof REQUESTS;
const HOME = Object.keys(REQUESTS) as Name[];

const food = (page: Page, name: string) => page.getByText(name, { exact: true });
const cutOff = (target: Page | BrowserContext) =>
  target.route("**/api/**", (route) => route.abort("internetdisconnected"));

/** The answers saved on the device, for any account: which, and for which households. */
async function savedAnswers(page: Page) {
  const keys = await page.evaluate(
    () =>
      new Promise<string[][]>((resolve, reject) => {
        const open = indexedDB.open("keyval-store");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const names = open.result.transaction("keyval").objectStore("keyval").getAllKeys();
          names.onsuccess = () => {
            open.result.close();
            const answers = names.result
              .map(String)
              .filter((name) => /^speis\.answer\./.test(name));
            resolve(answers.map((name) => JSON.parse(name.slice(name.indexOf("[")))));
          };
        };
      }),
  );
  return {
    names: keys.map(([name]) => name).sort(),
    households: [...new Set(keys.flatMap(([, household]) => household ?? []))],
  };
}

const savedNames = async (page: Page) => (await savedAnswers(page)).names;

/** Home lists food by name in its last three days. */
async function add(page: Page, householdId: string, name: string, daysLeft = 1) {
  await sendCommands(page, householdId, [
    {
      type: "add",
      food_id: await foodId(page, householdId, name),
      location_id: await fridge(page, householdId),
      expires_on: day(daysLeft),
      date_kind: "best_before",
      units: 1,
    },
  ]);
}

/** Leaves someone with milk at home whose device saved everything Home shows. */
async function savedHome(page: Page): Promise<string> {
  const householdId = await signIn(page);
  await add(page, householdId, "Milch");
  await page.reload();
  await expect(food(page, "Milch")).toBeVisible();
  await expect.poll(() => savedNames(page)).toEqual(HOME);
  return householdId;
}

/** Does something that makes the page ask for these answers, and waits until each request for them
 * has failed this many times. The app gives up after the fourth. */
async function asksInVain(page: Page, names: Name[], times: number, act: () => Promise<unknown>) {
  const failed: string[] = [];
  const note = (request: Request) => failed.push(new URL(request.url()).pathname);
  page.on("requestfailed", note);
  await act();
  await expect
    .poll(async () => {
      // The page's clock runs ahead through the seconds between tries.
      await page.clock.fastForward(4_000);
      return names.filter(
        (name) => failed.filter((path) => REQUESTS[name].test(path)).length >= times,
      );
    })
    .toEqual(names);
  page.off("requestfailed", note);
}

/** Opens the household without a connection and leaves it open until the app has given up on every
 * answer. The pages still load, as the service worker serves them in production. */
const openWithoutConnection = (page: Page, path: string, names = HOME) =>
  asksInVain(page, names, 4, async () => {
    await page.goto(path);
    await expect(food(page, "Milch")).toBeVisible();
  });

/** An older tab that heard nothing goes to another page of the app and asks in vain. A copy it would
 * save after that has been saved, as its clock runs on. */
async function useOlderTab(page: Page) {
  await asksInVain(page, ["household", "stock"], 1, () =>
    page.getByRole("link", { name: "Vorrat", exact: true }).click(),
  );
  await page.clock.fastForward(4_000);
}

// Installing the clock takes two steps, and between them it reads 1970. On a page of the app, an answer
// saved in between would count as decades old. Each test moves the clock from here on.
test.beforeEach(({ page }) => page.clock.install());

/** Puts the household back as the app saved it before Home showed last month's results. */
const saveHouseholdBeforeHome = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open("keyval-store");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const act = open.result.transaction("keyval", "readwrite");
          let changed = 0;
          const cursor = act.objectStore("keyval").openCursor();
          cursor.onsuccess = () => {
            const record = cursor.result;
            if (!record) return;
            if (/^speis\.answer\..*\["household",/.test(String(record.key))) {
              const { lastMonth, ...data } = record.value.data;
              data.lastMonthDiscarded = lastMonth.discarded;
              record.update({ ...record.value, version: "6", data });
              changed++;
            }
            record.continue();
          };
          act.onerror = () => reject(act.error);
          act.oncomplete = () => {
            open.result.close();
            resolve(changed);
          };
        };
      }),
  );

test("Home opens on a device that saved the household before an update", async ({ page }) => {
  const householdId = await savedHome(page);
  expect(await saveHouseholdBeforeHome(page)).toBe(1);
  await page.goto(`/h/${householdId}`);
  await expect(food(page, "Milch")).toBeVisible();
  await expect(page.getByText("Something went wrong!")).toHaveCount(0);
});

test("the household and its stock still show on the second and third launch without a connection", async ({
  page,
  context,
}) => {
  await savedHome(page);
  await cutOff(context);
  for (const path of ["/open/home", "/", "/open/home"]) {
    await openWithoutConnection(page, path);
  }
  expect(await savedNames(page)).toEqual(HOME);
});

test("a household the server has not confirmed for a week is gone, whatever was opened or refused since", async ({
  page,
  context,
}) => {
  await savedHome(page);
  // Home shows what was saved while its own requests still run. One answered after the clock has moved
  // would begin the week again, so the app is closed first.
  await page.goto("about:blank");
  await cutOff(context);
  await context.route("**/ebon-imports", (route) => route.fulfill({ status: 404, json: {} }));
  const confirmed = HOME.filter((name) => name !== "imports");
  const now = Date.now();
  await page.clock.setSystemTime(now + 6 * DAY_MS);
  await openWithoutConnection(page, "/open/home", confirmed);
  expect(await savedNames(page)).toEqual(confirmed);
  await page.clock.setSystemTime(now + 8 * DAY_MS);
  await page.goto("/open/home");
  await expect.poll(() => savedNames(page)).toEqual([]);
  await expect(food(page, "Milch")).toBeHidden();
});

const ask = (from: Page, method: string, path: string) =>
  from.evaluate(
    async ([method, path]) => {
      const response = await fetch(path as string, { method });
      if (!response.ok) throw new Error(`${path} answered ${response.status}`);
      return response.status === 204 ? null : response.json();
    },
    [method, path],
  );

/** Leaves someone on the saved shopping list of a household they joined. `remove` takes them out. */
async function savedMembership(page: Page, browser: Browser) {
  const owner = await browser.newPage();
  const shared = await signIn(owner);
  await sendCommands(owner, shared, [{ type: "shopping_add", text: "Kerzen", quantity: 1 }]);
  const { code } = await ask(owner, "POST", `/api/households/${shared}/invites`);
  const own = await signIn(page);
  await ask(page, "POST", `/api/invites/${code}/accept`);
  const { id } = await ask(page, "GET", "/api/me");
  await page.goto(`/h/${shared}/shopping`);
  await expect(food(page, "Kerzen")).toBeVisible();
  await expect
    .poll(async () => (await savedAnswers(page)).households.sort())
    .toEqual([own, shared].sort());
  return {
    own,
    shared,
    list: `/h/${shared}/shopping`,
    async remove() {
      await ask(owner, "DELETE", `/api/households/${shared}/members/${id}`);
      await owner.close();
    },
  };
}

/** Opens the list of a household the device knows is gone, without a connection. */
async function expectGone(context: BrowserContext, { own, list }: { own: string; list: string }) {
  await cutOff(context);
  const fresh = await context.newPage();
  await fresh.goto(list);
  await expect(fresh).toHaveURL(`/h/${own}`);
  await expect(fresh.getByRole("link", { name: "Vorrat", exact: true })).toBeVisible();
  expect((await savedAnswers(fresh)).households).toEqual([own]);
  await fresh.close();
}

/** One launch with a connection brings back everything they may still see, and nothing else. */
async function expectRecovery(context: BrowserContext, home: { own: string; list: string }) {
  await context.unroute("**/api/**");
  const fresh = await context.newPage();
  await fresh.goto(home.list);
  await expect(fresh).toHaveURL(`/h/${home.own}`);
  await expect
    .poll(() => savedNames(fresh))
    .toEqual(expect.arrayContaining(["household", "me", "stock"]));
  await expect.poll(async () => (await savedAnswers(fresh)).households).toEqual([home.own]);
  await fresh.close();
  await expectGone(context, home);
}

for (const [clock, offset] of [
  ["runs on", 2 * MINUTE_MS],
  ["is set back", 0],
  ["is set forward", DAY_MS],
] as const) {
  test(`a household someone was removed from stays gone with an older tab open on it, when the clock ${clock}`, async ({
    page,
    context,
    browser,
  }) => {
    const home = await savedMembership(page, browser);
    await cutOff(page);
    await asksInVain(page, ["household", "stock"], 4, () => page.reload());
    await expect(food(page, "Kerzen")).toBeVisible();

    await home.remove();
    // The device learns of it a minute later. Its tabs share one clock.
    const before = await page.evaluate(() => Date.now());
    await page.clock.setSystemTime(before + MINUTE_MS);
    const connected = await context.newPage();
    await connected.goto("/open/home");
    await expect(connected).toHaveURL(`/h/${home.own}`);
    await expect(connected.getByRole("link", { name: "Vorrat", exact: true })).toBeVisible();
    await expect.poll(async () => (await savedAnswers(connected)).households).toEqual([home.own]);
    await connected.close();

    await page.clock.setSystemTime(before + offset);
    await useOlderTab(page);
    await expectGone(context, home);
  });
}

/** The version before this one saves every answer as one text, beside the records of this version,
 * which it does not know. A tab of it saves the profile it holds, or none once its request failed. */
const saveAsEarlierVersion = (page: Page, profile: { lists: string[] } | "failed") =>
  page.evaluate(
    (profile) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("keyval-store");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const account = localStorage.getItem("speis.account");
          const transaction = open.result.transaction("keyval", "readwrite");
          const saved = transaction.objectStore("keyval");
          const answers = saved.getAll(
            IDBKeyRange.bound(`speis.answer.${account}.`, `speis.answer.${account}.\uffff`),
          );
          answers.onsuccess = () => {
            const queries = answers.result.flatMap(({ queryKey, data }) => {
              if (queryKey[0] !== "me") return [{ queryKey, state: { status: "success", data } }];
              if (profile === "failed") return [];
              const households = profile.lists.map((id) => ({ ...data.households[0], id }));
              return [{ queryKey, state: { status: "success", data: { ...data, households } } }];
            });
            const copy = { buster: "7", timestamp: Date.now(), clientState: { queries } };
            saved.put(JSON.stringify(copy), `speis.cache.${account}`);
          };
          transaction.onabort = () => reject(transaction.error);
          transaction.oncomplete = () => {
            open.result.close();
            resolve();
          };
        };
      }),
    profile,
  );

// A tab of the earlier version does not reload when it opened before a service worker was there, or
// when the update came while it was still starting.
for (const [then, failed] of [
  ["saves once more", false],
  ["saves once more after its requests failed", true],
] as const) {
  test(`the household still shows without a connection after an update, when an open tab of the earlier version ${then}`, async ({
    page,
    context,
  }) => {
    const home = await savedHome(page);
    await cutOff(context);
    await saveAsEarlierVersion(page, failed ? "failed" : { lists: [home] });
    for (const path of ["/open/home", "/"]) {
      await openWithoutConnection(page, path);
    }
    expect(await savedNames(page)).toEqual(HOME);
  });
}

test("a household someone was removed from while Speis was rolled back stays gone after the update", async ({
  page,
  context,
  browser,
}) => {
  const home = await savedMembership(page, browser);
  await cutOff(page);
  await home.remove();
  await saveAsEarlierVersion(page, { lists: [home.own] });
  await page.close();
  await expectGone(context, home);
  await expectRecovery(context, home);
});

// Nothing on the device tells these apart from an open tab after an update, so the household stays. The
// same can happen after an update, when such a tab heard of the removal.
for (const [then, copy] of [
  ["an older tab of it saved last", ({ own, shared }) => ({ lists: [own, shared] })],
  ["its requests failed", () => "failed"],
] as [
  string,
  (home: { own: string; shared: string }) => Parameters<typeof saveAsEarlierVersion>[1],
][]) {
  test(`known limit: a household someone was removed from shows until the next connection, when the earlier version heard of it and then ${then}`, async ({
    page,
    context,
    browser,
  }) => {
    const home = await savedMembership(page, browser);
    await cutOff(page);
    await home.remove();
    await saveAsEarlierVersion(page, copy(home));
    await page.close();

    await cutOff(context);
    const fresh = await context.newPage();
    await fresh.goto(home.list);
    await expect(food(fresh, "Kerzen")).toBeVisible();
    await fresh.close();
    await expectRecovery(context, home);
  });
}

test("changing the reminder time takes away the household someone was removed from", async ({
  page,
  context,
  browser,
}) => {
  const home = await savedMembership(page, browser);
  await page.goto(`/h/${home.own}/settings/reminder`);
  const noon = page.getByRole("button", { name: /12:00/ }).first();
  await expect(noon).toBeVisible();
  await page.waitForLoadState("networkidle");
  // Only the answer to the change reaches the device.
  await page.route("**/api/**", (route) =>
    route.request().method() === "PUT" ? route.continue() : route.abort("internetdisconnected"),
  );
  await home.remove();
  await noon.click();
  await expect.poll(async () => (await savedAnswers(page)).households).toEqual([home.own]);
  await page.close();
  await expectGone(context, home);
});

test("a household someone left stays gone, though only the answer to leaving it arrived", async ({
  page,
  context,
  browser,
}) => {
  const home = await savedMembership(page, browser);
  await page.goto(`/h/${home.shared}/settings/households`);
  const leave = page.getByRole("button", { name: /verlassen$/ });
  await expect(leave).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.route("**/api/**", (route) =>
    route.request().method() === "DELETE" ? route.continue() : route.abort("internetdisconnected"),
  );
  await leave.press("Enter");
  await expect(page).toHaveURL(`/h/${home.own}`);
  // The toast still offers undo, so nothing was sent and the device keeps the household.
  expect((await savedAnswers(page)).households.sort()).toEqual([home.own, home.shared].sort());
  await page.clock.fastForward(5_000);
  await expect.poll(async () => (await savedAnswers(page)).households).toEqual([home.own]);
  await page.close();
  await expectGone(context, home);
});

test("nothing stays on the device once nobody is signed in, even after signing out in an earlier version", async ({
  page,
  context,
}) => {
  await savedHome(page);
  // That version forgets who was signed in and leaves the records, which it does not know.
  await page.goto("/logo.svg");
  await page.evaluate(() => localStorage.removeItem("speis.account"));
  await context.clearCookies();
  expect(await savedNames(page)).toEqual(HOME);
  await page.goto("/login");
  await expect.poll(() => savedNames(page)).toEqual([]);
});

test("Speis runs with a connection, and says so without one, when the browser refuses its database", async ({
  page,
  context,
}) => {
  await savedHome(page);
  await context.addInitScript(() => {
    IDBFactory.prototype.open = () => {
      throw new DOMException("Denied", "SecurityError");
    };
  });
  await page.reload();
  await expect(food(page, "Milch")).toBeVisible();
  await cutOff(context);
  await page.reload();
  await expect(page.getByText("Something went wrong!")).toBeVisible();
});

test("food the server refuses stays gone, even when another tab heard of it in the same millisecond", async ({
  page,
  context,
}) => {
  await savedHome(page);
  const moment = Date.now();
  await page.clock.setFixedTime(moment);
  await page.reload();
  await expect(food(page, "Milch")).toBeVisible();
  await expect.poll(() => savedNames(page)).toEqual(HOME);
  await cutOff(context);

  const other = await context.newPage();
  await other.route("**/stock", (route) => route.fulfill({ status: 404, json: {} }));
  await other.clock.setFixedTime(moment);
  const refused = other.waitForResponse("**/stock");
  await other.goto("/open/home");
  await (await refused).finished();
  // Without this, a version that saves on a timer would never get to save the refusal.
  await other.clock.setSystemTime(moment + 1_000);
  const rest = HOME.filter((name) => name !== "stock");
  await expect.poll(() => savedNames(other)).toEqual(rest);
  await other.close();

  await useOlderTab(page);
  const fresh = await context.newPage();
  await fresh.goto("/open/home");
  await expect(fresh.getByRole("link", { name: "Vorrat", exact: true })).toBeVisible();
  expect(await savedNames(fresh)).toEqual(rest);
  await expect(food(fresh, "Milch")).toBeHidden();
});

test("a place added in one tab shows without a connection, although another tab read the household before", async ({
  page,
  context,
}) => {
  const householdId = await savedHome(page);
  const places = `/h/${householdId}/settings/locations`;
  await page.goto(places);
  await expect(page.getByRole("button", { name: "Ort hinzufügen" })).toBeVisible();
  const other = await context.newPage();
  await other.goto("/open/home");
  await expect(food(other, "Milch")).toBeVisible();
  await other.waitForLoadState("networkidle");
  await other.close();

  await page.getByRole("button", { name: "Ort hinzufügen" }).click();
  await page.getByRole("textbox", { name: "Name des Orts" }).fill("Keller");
  const refreshed = page.waitForResponse("**/foods");
  await page.getByRole("button", { name: "Hinzufügen", exact: true }).click();
  await expect(food(page, "Keller")).toBeVisible();
  await refreshed;
  await page.close();

  await cutOff(context);
  const fresh = await context.newPage();
  await fresh.goto(places);
  await expect(food(fresh, "Keller")).toBeVisible();
});

test("food seen on day six still shows without a connection on day eight, even with a tab open since before", async ({
  page,
  context,
}) => {
  const householdId = await signIn(page);
  await add(page, householdId, "Milch", 9);
  await page.reload();
  const date = Temporal.PlainDate.from(day(9)).toLocaleString("de", {
    day: "numeric",
    month: "short",
  });
  const next = page.getByRole("link", { name: `Nächstes Datum Milch ${date}`, exact: true });
  await expect(next).toBeVisible();
  // Home asks for recipes once food is in its last three days.
  await expect.poll(() => savedNames(page)).toEqual(HOME.filter((name) => name !== "recipes"));
  const now = Date.now();
  await page.clock.setSystemTime(now + 6 * DAY_MS);
  await cutOff(page);
  await page.reload();
  await expect(food(page, "Milch")).toBeVisible();

  const connected = await context.newPage();
  await connected.goto("/open/home");
  await add(connected, householdId, "Butter", 9);
  await connected.reload();
  await expect(food(connected, "Butter")).toBeVisible();
  await expect.poll(() => savedNames(connected)).toEqual(HOME);
  await connected.close();

  await useOlderTab(page);
  await cutOff(context);
  await page.clock.setSystemTime(now + 8 * DAY_MS);
  const fresh = await context.newPage();
  await fresh.goto("/open/home");
  await expect(food(fresh, "Butter")).toBeVisible();
  await expect(food(fresh, "Milch")).toBeVisible();
});

for (const [when, happens] of [
  [
    "when the connection returns",
    (page: Page) => page.evaluate(() => void window.dispatchEvent(new Event("online"))),
  ],
  // The device never noticed a missing connection. Speis asks for the account once a minute.
  ["once a request gets through again", (page: Page) => page.clock.fastForward(60_000)],
] as const) {
  test(`a household opened without a connection shows what is new ${when}`, async ({
    page,
    context,
  }) => {
    const householdId = await savedHome(page);
    await cutOff(page);
    await openWithoutConnection(page, "/open/home");

    const other = await context.newPage();
    await other.goto("/impressum");
    await add(other, householdId, "Butter");
    await other.close();
    await expect(food(page, "Butter")).toBeHidden();
    await page.unroute("**/api/**");
    await happens(page);
    await expect(food(page, "Butter")).toBeVisible();
  });
}
