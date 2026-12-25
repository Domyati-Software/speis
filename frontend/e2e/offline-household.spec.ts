import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { day, foodId, fridge, sendCommands, signIn } from "./support";

const DAY_MS = 24 * 60 * 60 * 1000;
/** What Home asks for. The device saves each of these answers. */
const HOME = ["firstCheck", "foods", "household", "imports", "mcpConnections", "me", "stock"];

const food = (page: Page, name: string) => page.getByText(name, { exact: true });
const cutOff = (target: Page | BrowserContext) =>
  target.route("**/api/**", (route) => route.abort("internetdisconnected"));

/** The answers saved on the device: which, for which households, and how often the app gave up on
 * asking for each again. */
async function savedAnswers(page: Page) {
  const queries = await page.evaluate(
    () =>
      new Promise<{ queryKey: string[]; state: { errorUpdateCount: number } }[]>(
        (resolve, reject) => {
          const open = indexedDB.open("keyval-store");
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const store = open.result.transaction("keyval").objectStore("keyval");
            const copy = store.get(`speis.cache.${localStorage.getItem("speis.account")}`);
            copy.onsuccess = () => {
              open.result.close();
              resolve(copy.result ? JSON.parse(copy.result).clientState.queries : []);
            };
          };
        },
      ),
  );
  return {
    names: queries.map(({ queryKey }) => queryKey[0]).sort(),
    households: [...new Set(queries.flatMap(({ queryKey }) => queryKey[1] ?? []))],
    failures: Object.fromEntries(
      queries.map(({ queryKey, state }) => [queryKey[0], state.errorUpdateCount]),
    ),
  };
}

const savedNames = async (page: Page) => (await savedAnswers(page)).names;

async function add(page: Page, householdId: string, name: string) {
  await sendCommands(page, householdId, [
    {
      type: "add",
      food_id: await foodId(page, householdId, name),
      location_id: await fridge(page, householdId),
      expires_on: day(10),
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

/** Opens the household without a connection and leaves it open until the app has given up on every
 * answer once more and saved that. The page's clock runs ahead through the seconds between tries.
 * The pages still load, as the service worker serves them in production. */
async function openWithoutConnection(page: Page, path: string) {
  await page.goto("/impressum");
  const before = (await savedAnswers(page)).failures;
  await page.goto(path);
  await expect(food(page, "Milch")).toBeVisible();
  await expect
    .poll(async () => {
      await page.clock.fastForward(4_000);
      const { failures } = await savedAnswers(page);
      return HOME.filter((name) => (failures[name] ?? 0) > (before[name] ?? 0));
    })
    .toEqual(HOME);
}

/** Counts how often this tab writes its answers to the device. */
const countSaves = (page: Page) =>
  page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      if (String(key).startsWith("speis.cache.")) {
        document.documentElement.dataset.saves = `${Number(document.documentElement.dataset.saves ?? 0) + 1}`;
      }
      return put.call(this, value, key);
    };
  });
const saves = (page: Page) =>
  page.evaluate(() => Number(document.documentElement.dataset.saves ?? 0));

/** Goes to another page of the app, which asks again, and waits until this tab has saved. */
async function saveFrom(page: Page) {
  const before = await saves(page);
  await page.getByRole("link", { name: "Vorrat" }).click();
  await expect.poll(() => saves(page)).toBeGreaterThan(before);
}

test("the household and its stock still show on the second and third launch without a connection", async ({
  page,
  context,
}) => {
  await savedHome(page);
  await cutOff(context);
  await page.clock.install();
  for (const path of ["/open/home", "/", "/open/home"]) {
    await openWithoutConnection(page, path);
  }
  expect(await savedNames(page)).toEqual(HOME);
});

test("a household the server has not confirmed for a week is gone, however often it was opened without a connection", async ({
  page,
  context,
}) => {
  await savedHome(page);
  await cutOff(context);
  const now = Date.now();
  await page.clock.install({ time: now + 6 * DAY_MS });
  await openWithoutConnection(page, "/open/home");
  expect(await savedNames(page)).toEqual(HOME);
  await page.clock.setSystemTime(now + 8 * DAY_MS);
  await page.goto("/open/home");
  await expect.poll(() => savedNames(page)).toEqual([]);
  await expect(food(page, "Milch")).toBeHidden();
});

test("a household someone was removed from stays gone, even with an older tab still open on it", async ({
  page,
  context,
  browser,
}) => {
  const owner = await browser.newPage();
  const shared = await signIn(owner);
  await sendCommands(owner, shared, [{ type: "shopping_add", text: "Kerzen", quantity: 1 }]);
  const ask = (from: Page, method: string, path: string) =>
    from.evaluate(
      async ([method, path]) => {
        const response = await fetch(path as string, { method });
        if (!response.ok) throw new Error(`${path} answered ${response.status}`);
        return response.status === 204 ? null : response.json();
      },
      [method, path],
    );
  const { code } = await ask(owner, "POST", `/api/households/${shared}/invites`);
  const own = await signIn(page);
  await ask(page, "POST", `/api/invites/${code}/accept`);
  const { id } = await ask(page, "GET", "/api/me");

  await page.goto(`/h/${shared}/shopping`);
  await expect(food(page, "Kerzen")).toBeVisible();
  await expect.poll(async () => (await savedAnswers(page)).households).toContain(shared);
  await cutOff(page);
  await countSaves(page);
  await page.reload();
  await expect(food(page, "Kerzen")).toBeVisible();

  await ask(owner, "DELETE", `/api/households/${shared}/members/${id}`);
  const connected = await context.newPage();
  await connected.goto("/open/home");
  await expect(connected).toHaveURL(`/h/${own}`);
  await expect.poll(async () => (await savedAnswers(connected)).households).toEqual([own]);
  await connected.close();

  await saveFrom(page);
  await cutOff(context);
  const fresh = await context.newPage();
  await fresh.goto(`/h/${shared}/shopping`);
  await expect(fresh).toHaveURL(`/h/${own}`);
  await expect(fresh.getByRole("link", { name: "Vorrat" })).toBeVisible();
  expect((await savedAnswers(fresh)).households).toEqual([own]);
  await owner.close();
});

test("food seen on day six still shows without a connection on day eight, even with a tab open since before", async ({
  page,
  context,
}) => {
  const householdId = await savedHome(page);
  const now = Date.now();
  await page.clock.install({ time: now + 6 * DAY_MS });
  await cutOff(page);
  await countSaves(page);
  await page.reload();
  await expect(food(page, "Milch")).toBeVisible();

  const connected = await context.newPage();
  await connected.goto("/open/home");
  await add(connected, householdId, "Butter");
  await connected.reload();
  await expect(food(connected, "Butter")).toBeVisible();
  await expect.poll(() => savedNames(connected)).toEqual(HOME);
  await connected.close();

  await saveFrom(page);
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
    await page.clock.install();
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
