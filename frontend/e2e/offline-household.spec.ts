import { type BrowserContext, expect, type Page, type Request, test } from "@playwright/test";
import { day, foodId, fridge, sendCommands, signIn } from "./support";

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** What Home asks for, and where. The device saves each of these answers. */
const REQUESTS = {
  firstCheck: /\/first-check$/,
  foods: /\/foods$/,
  household: /\/households\/[^/]+$/,
  imports: /\/ebon-imports$/,
  mcpConnections: /\/mcp-tokens$/,
  me: /\/api\/me$/,
  stock: /\/stock$/,
};
type Name = keyof typeof REQUESTS;
const HOME = Object.keys(REQUESTS) as Name[];

const food = (page: Page, name: string) => page.getByText(name, { exact: true });
const cutOff = (target: Page | BrowserContext) =>
  target.route("**/api/**", (route) => route.abort("internetdisconnected"));

/** The answers saved on the device: which, and for which households. */
async function savedAnswers(page: Page) {
  const keys = await page.evaluate(
    () =>
      new Promise<string[][]>((resolve, reject) => {
        const open = indexedDB.open("keyval-store");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const prefix = `speis.answer.${localStorage.getItem("speis.account")}.`;
          const names = open.result.transaction("keyval").objectStore("keyval").getAllKeys();
          names.onsuccess = () => {
            open.result.close();
            const answers = names.result.map(String).filter((name) => name.startsWith(prefix));
            resolve(answers.map((name) => JSON.parse(name.slice(prefix.length))));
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
    page.getByRole("link", { name: "Vorrat" }).click(),
  );
  await page.clock.fastForward(4_000);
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

test("a household the server has not confirmed for a week is gone, whatever was opened or refused since", async ({
  page,
  context,
}) => {
  await savedHome(page);
  await cutOff(context);
  await context.route("**/mcp-tokens", (route) => route.fulfill({ status: 404, json: {} }));
  const confirmed = HOME.filter((name) => name !== "mcpConnections");
  const now = Date.now();
  await page.clock.install({ time: now + 6 * DAY_MS });
  await openWithoutConnection(page, "/open/home", confirmed);
  expect(await savedNames(page)).toEqual(confirmed);
  await page.clock.setSystemTime(now + 8 * DAY_MS);
  await page.goto("/open/home");
  await expect.poll(() => savedNames(page)).toEqual([]);
  await expect(food(page, "Milch")).toBeHidden();
});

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
    await page.clock.install();
    await asksInVain(page, ["household", "stock"], 4, () => page.reload());
    await expect(food(page, "Kerzen")).toBeVisible();

    await ask(owner, "DELETE", `/api/households/${shared}/members/${id}`);
    // The device learns of it a minute later. Its tabs share one clock.
    const before = await page.evaluate(() => Date.now());
    await page.clock.setSystemTime(before + MINUTE_MS);
    const connected = await context.newPage();
    await connected.goto("/open/home");
    await expect(connected).toHaveURL(`/h/${own}`);
    await expect(connected.getByRole("link", { name: "Vorrat" })).toBeVisible();
    await expect.poll(async () => (await savedAnswers(connected)).households).toEqual([own]);
    await connected.close();

    await page.clock.setSystemTime(before + offset);
    await useOlderTab(page);
    await cutOff(context);
    const fresh = await context.newPage();
    await fresh.goto(`/h/${shared}/shopping`);
    await expect(fresh).toHaveURL(`/h/${own}`);
    await expect(fresh.getByRole("link", { name: "Vorrat" })).toBeVisible();
    expect((await savedAnswers(fresh)).households).toEqual([own]);
    await owner.close();
  });
}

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
  await other.goto("/open/home");
  const rest = HOME.filter((name) => name !== "stock");
  await expect.poll(() => savedNames(other)).toEqual(rest);
  await other.close();

  await useOlderTab(page);
  const fresh = await context.newPage();
  await fresh.goto("/open/home");
  await expect(fresh.getByRole("link", { name: "Vorrat" })).toBeVisible();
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
  const householdId = await savedHome(page);
  const now = Date.now();
  await page.clock.install({ time: now + 6 * DAY_MS });
  await cutOff(page);
  await page.reload();
  await expect(food(page, "Milch")).toBeVisible();

  const connected = await context.newPage();
  await connected.goto("/open/home");
  await add(connected, householdId, "Butter");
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
