import "fake-indexeddb/auto";
import { QueryClient, type QueryKey } from "@tanstack/react-query";
import { clear, get, set } from "idb-keyval";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ApiError } from "./api";
import { receive } from "./receive";
import { createSavedAnswers, outdated } from "./savedAnswers";

const START = Date.parse("2026-12-25T12:00:00Z");
const DAY = 24 * 60 * 60;
const noConnection = new TypeError("Failed to fetch");
const refusal = new ApiError(404, null);
const me = ["me"];
const stock = ["stock", "home"];
const household = ["household", "home"];
const shared = ["stock", "shared"];
const meIn = (...ids: string[]) => ({ households: ids.map((id) => ({ id })) });

beforeEach(() => void vi.useFakeTimers({ now: START, toFake: ["Date"] }));
afterEach(async () => {
  vi.useRealTimers();
  await clear();
});

/** The device's clock at this many seconds. */
const at = (seconds: number) => vi.setSystemTime(START + seconds * 1000);

/** A tab that starts from what the device holds. */
async function openTab() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const answers = createSavedAnswers(client, "anna", {
    maxAge: 7 * DAY * 1000,
    skipped: new Set(["invite"]),
  });
  await answers.load();
  return {
    client,
    answers,
    shows: (key: QueryKey) => client.getQueryData(key),
    /** Asks the server. An error is a request that failed. */
    async ask(queryKey: QueryKey, answer: unknown) {
      if (!(answer instanceof Error)) answers.renew();
      const queryFn = () => (answer instanceof Error ? Promise.reject(answer) : answer);
      await client.fetchQuery({ queryKey, queryFn, staleTime: 0 }).catch(() => undefined);
    },
  };
}

/** What a tab opened now, without a connection, shows for each key. */
async function saved(...queryKeys: QueryKey[]) {
  const tab = await openTab();
  return queryKeys.map(tab.shows);
}

test.each([
  ["no connection", noConnection],
  ["a server error", new ApiError(500, null)],
  ["an unavailable server", new ApiError(503, null)],
  ["too many requests", new ApiError(429, null)],
])("a saved answer survives %s", async (_, error) => {
  const tab = await openTab();
  await tab.ask(stock, "milk");
  await tab.ask(stock, error);
  expect(tab.client.getQueryState(stock)?.status).toBe("error");
  expect(await saved(stock)).toEqual(["milk"]);
});

test.each([401, 403, 404])(
  "a %i removes the saved answer until a new one arrives",
  async (status) => {
    const tab = await openTab();
    await tab.ask(stock, "milk");
    await tab.ask(stock, new ApiError(status, null));
    expect(await saved(stock)).toEqual([undefined]);
    await tab.ask(stock, noConnection);
    expect(await saved(stock)).toEqual([undefined]);
    await tab.ask(stock, "bread");
    expect(await saved(stock)).toEqual(["bread"]);
  },
);

test("a refusal counts even when the retry after it finds no connection", async () => {
  const tab = await openTab();
  await tab.ask(stock, "milk");
  const failures = [refusal, noConnection];
  const queryFn = () => Promise.reject(failures.shift());
  await tab.client
    .fetchQuery({ queryKey: stock, queryFn, retry: 1, retryDelay: 0 })
    .catch(() => undefined);
  expect(tab.shows(stock)).toBe("milk");
  expect(await saved(stock)).toEqual([undefined]);
});

test("a request that never succeeded saves nothing", async () => {
  const tab = await openTab();
  await tab.ask(stock, noConnection);
  await tab.ask(me, null);
  expect(await saved(stock, me)).toEqual([undefined, undefined]);
});

test("an answer that must stay in memory is not saved", async () => {
  const tab = await openTab();
  await tab.ask(["invite"], "code");
  expect(tab.shows(["invite"])).toBe("code");
  expect(await saved(["invite"])).toEqual([undefined]);
});

/** A tab that was open when the shared household was saved, and heard nothing since. */
async function openSinceBefore() {
  const first = await openTab();
  await first.ask(me, meIn("home", "shared"));
  await first.ask(shared, "their list");
  const stale = await openTab();
  await stale.ask(shared, noConnection);
  return stale;
}

/** Another tab learns that the person left the shared household. */
async function learnRemoval() {
  const tab = await openTab();
  await tab.ask(me, meIn("home"));
  await tab.ask(stock, "milk");
}

describe.each([
  ["runs on", 10],
  ["is set back", -8],
  ["is set forward", DAY],
  ["stands still", 0],
])("a household another tab learned is gone stays gone when the clock %s", (_, seconds) => {
  test("and a tab that heard nothing asks again", async () => {
    const stale = await openSinceBefore();
    await learnRemoval();
    at(seconds);
    await stale.ask(shared, noConnection);
    await stale.ask(me, noConnection);
    expect(await saved(me, shared, stock)).toEqual([meIn("home"), undefined, "milk"]);
  });

  test("and that tab then hears about something else", async () => {
    const stale = await openSinceBefore();
    await learnRemoval();
    at(seconds);
    await stale.ask(["foods", "home"], "catalog");
    expect(await saved(me, shared, ["foods", "home"])).toEqual([
      meIn("home"),
      undefined,
      "catalog",
    ]);
  });

  test("and that tab changes a setting", async () => {
    const stale = await openSinceBefore();
    await learnRemoval();
    at(seconds);
    receive<object>(stale.client, me, (current) => current && { ...current, language: "en" });
    expect(stale.shows(me)).toEqual({ ...meIn("home", "shared"), language: "en" });
    expect(await saved(me, shared)).toEqual([{ ...meIn("home"), language: "en" }, undefined]);
  });
});

test("food the server refused stays gone when another tab heard of it in the same millisecond", async () => {
  const early = await openTab();
  await early.ask(stock, "milk");
  const other = await openTab();
  await other.ask(stock, refusal);
  await early.ask(stock, noConnection);
  await early.ask(["recipes", "home"], "soup");
  expect(await saved(stock, ["recipes", "home"])).toEqual([undefined, "soup"]);
});

test("a tab that learns of the removal also removes what another tab saved", async () => {
  const early = await openTab();
  await early.ask(me, meIn("home", "shared"));
  const other = await openTab();
  await other.ask(shared, "their list");
  expect(await saved(shared)).toEqual(["their list"]);
  await early.ask(me, meIn("home"));
  expect(await saved(shared)).toEqual([undefined]);
});

test("a confirmed change is saved although another tab read the household after this one", async () => {
  const tab = await openTab();
  await tab.ask(household, { name: "Home", locations: ["Fridge"], weekStreak: 1 });
  at(2);
  await (await openTab()).ask(household, { name: "Home", locations: ["Fridge"], weekStreak: 2 });
  at(4);
  const answer = { name: "Home", locations: ["Fridge", "Cellar"] };
  receive<object>(tab.client, household, (before) => ({ ...before, ...answer }));
  expect(tab.shows(household)).toEqual({ ...answer, weekStreak: 1 });
  expect(await saved(household)).toEqual([{ ...answer, weekStreak: 2 }]);
});

test("changes that two tabs confirm at the same moment are both saved", async () => {
  const first = await openTab();
  await first.ask(me, meIn("home"));
  const second = await openTab();
  receive<object>(first.client, me, (current) => ({ ...current, language: "en" }));
  receive<object>(second.client, me, (current) => ({ ...current, digestTimes: ["07:00"] }));
  expect(await saved(me)).toEqual([{ ...meIn("home"), language: "en", digestTimes: ["07:00"] }]);
});

test("a change the server has not confirmed is not saved", async () => {
  const tab = await openTab();
  await tab.ask(household, { name: "Home" });
  tab.client.setQueryData(household, { name: "Garden flat" });
  await tab.ask(household, noConnection);
  expect(await saved(household)).toEqual([{ name: "Home" }]);
});

test("a week without an answer that succeeded empties the device", async () => {
  const tab = await openTab();
  await tab.ask(stock, "milk");
  at(6 * DAY);
  await (await openTab()).ask(stock, noConnection);
  await tab.ask(["recipes", "home"], refusal);
  expect(await saved(stock)).toEqual(["milk"]);
  at(8 * DAY);
  expect(await saved(stock)).toEqual([undefined]);
});

test("any answer that succeeded keeps the device's answers for another week", async () => {
  const tab = await openTab();
  await tab.ask(stock, "milk");
  at(6 * DAY);
  await tab.ask(["recipes", "home"], "soup");
  at(8 * DAY);
  expect(await saved(stock)).toEqual(["milk"]);
});

test("closing the account leaves nothing, whatever still arrives", async () => {
  const tab = await openTab();
  await tab.ask(stock, "milk");
  const closed = tab.answers.close();
  await tab.ask(stock, "bread");
  await closed;
  expect(await saved(stock)).toEqual([undefined]);
});

describe("a copy saved by an earlier version", () => {
  const blob = "speis.cache.anna";
  const copy = (answers: [QueryKey, unknown, string][], timestamp = START, buster = "6") =>
    JSON.stringify({
      buster,
      timestamp,
      clientState: {
        mutations: [],
        queries: answers.map(([queryKey, data, status]) => ({ queryKey, state: { data, status } })),
      },
    });

  test("opens with this one, also after its requests failed", async () => {
    await set(
      blob,
      copy([
        [me, meIn("home"), "success"],
        [stock, "milk", "error"],
      ]),
    );
    expect(await saved(me, stock)).toEqual([meIn("home"), "milk"]);
    expect(await get(blob)).toBeUndefined();
    expect(await saved(me, stock)).toEqual([meIn("home"), "milk"]);
  });

  test("keeps the time of its last answer", async () => {
    await set(blob, copy([[stock, "milk", "success"]]));
    at(6 * DAY);
    expect(await saved(stock)).toEqual(["milk"]);
    at(8 * DAY);
    expect(await saved(stock)).toEqual([undefined]);
  });

  test.each([
    ["is over a week old", START - 8 * DAY * 1000, "6"],
    ["has a shape the app no longer reads", START, "2"],
  ])("is thrown away when it %s", async (_, timestamp, buster) => {
    await set(blob, copy([[stock, "milk", "success"]], timestamp, buster));
    expect(await saved(stock)).toEqual([undefined]);
    expect(await get(blob)).toBeUndefined();
  });

  test("does not replace newer answers when a tab still running that version saves again", async () => {
    await (await openTab()).ask(stock, "bread");
    await set(blob, copy([[shared, "their list", "success"]]));
    expect(await saved(stock, shared)).toEqual(["bread", undefined]);
  });
});

test.each([
  ["an answer whose request failed", "milk", noConnection, true],
  ["an answer whose request the server failed", "milk", new ApiError(503, null), true],
  ["an answer that just arrived", "milk", "oats", false],
  ["an answer the server refuses", "milk", refusal, false],
  ["an answer that never arrived, whose screen offers a retry", noConnection, noConnection, false],
])("asks again by itself: %s", async (_, first, second, asksAgain) => {
  const tab = await openTab();
  await tab.ask(stock, first);
  await tab.ask(stock, second);
  const query = tab.client.getQueryCache().find({ queryKey: stock });
  expect(query && outdated(query)).toBe(asksAgain);
});
