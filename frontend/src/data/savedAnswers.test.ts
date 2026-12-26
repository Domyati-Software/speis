import "fake-indexeddb/auto";
import { QueryClient, type QueryKey } from "@tanstack/react-query";
import { clear, del, get, keys as savedKeys, set } from "idb-keyval";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Me } from "../ui/model";
import { ApiError } from "./api";
import { receive } from "./receive";
import { createSavedAnswers, forgetOthers, outdated } from "./savedAnswers";
import { receiveProfile } from "./sync";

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

test.each([
  ["is empty", null],
  ["has no data", { version: "7", queryKey: me }],
  ["has no key", { version: "7", data: meIn("home") }],
  ["is a profile without households", { version: "7", queryKey: me, data: {} }],
  ["was written by an earlier version", { version: "6", queryKey: me, data: meIn("home") }],
  ["was written by a later version", { version: "8", queryKey: me, data: meIn("home") }],
])("a record that %s costs only itself", async (_, record) => {
  const tab = await openTab();
  await tab.ask(me, meIn("home"));
  await tab.ask(stock, "milk");
  await set('speis.answer.anna.["me"]', record);
  expect(await saved(me, stock)).toEqual([undefined, "milk"]);
});

test("an answer that could not be saved does not start the week again", async () => {
  const tab = await openTab();
  await tab.ask(stock, "milk");
  at(6 * DAY);
  const original = IDBObjectStore.prototype.put;
  const put = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
    this: IDBObjectStore,
    ...[value, name]: Parameters<typeof original>
  ) {
    const request = original.call(this, value, name);
    if (String(name).startsWith("speis.answer.")) this.transaction.abort();
    return request;
  });
  await tab.ask(stock, "bread");
  put.mockRestore();
  expect(await saved(stock)).toEqual(["milk"]);
  at(8 * DAY);
  expect(await saved(stock)).toEqual([undefined]);
});

test("answers of an unknown age are not shown", async () => {
  await (await openTab()).ask(stock, "milk");
  await del("speis.answered.anna");
  expect(await saved(stock)).toEqual([undefined]);
});

test("an answer that is not saved starts the week again too", async () => {
  const tab = await openTab();
  await tab.ask(stock, "milk");
  at(6 * DAY);
  await tab.ask(["invite", "code"], "secret");
  at(8 * DAY);
  expect(await saved(stock)).toEqual(["milk"]);
});

test("nothing about a lost household stays, whatever screen asked for it", async () => {
  const tab = await openTab();
  await tab.ask(["firstCheckLanding", "shared", "nudge"], "their milk");
  await tab.ask(["importReview", "shared", "receipt"], "their receipt");
  await tab.ask(me, meIn("home"));
  expect(await savedKeys()).toEqual(['speis.answer.anna.["me"]', "speis.answered.anna"]);
});

test("a profile returned for another change takes away the household it no longer lists", async () => {
  const tab = await openTab();
  const profile = (language: string, ...ids: string[]) =>
    ({ id: "anna", language, mainHouseholdId: "home", ...meIn(...ids) }) as Me;
  await tab.ask(me, profile("de", "home", "shared"));
  await tab.ask(shared, "their list");
  receiveProfile(tab.client, profile("en", "home"), (current) => ({ ...current, language: "en" }));
  expect(tab.shows(me)).toEqual(profile("en", "home"));
  expect(await saved(me, shared)).toEqual([profile("en", "home"), undefined]);
});

describe("answers of an account that is not signed in", () => {
  const names = (user: string) => [
    `speis.answer.${user}.["me"]`,
    `speis.answered.${user}`,
    `speis.cache.${user}`,
  ];
  const others = ["speis.outbox.anna", "sharedReceipt"];

  test.each([
    ["nobody is", null, []],
    ["someone else is", "ben", names("ben")],
  ])("are gone once %s", async (_, userId, stay) => {
    for (const name of [...names("anna"), ...names("ben"), "speis.cache", ...others]) {
      await set(name, "saved");
    }
    await forgetOthers(userId);
    expect(await savedKeys()).toEqual([...others, ...stay].sort());
  });
});

describe("without a database", () => {
  afterEach(() => vi.unstubAllGlobals());

  test.each([
    ["is missing", undefined],
    [
      "refuses to open",
      {
        open() {
          throw new DOMException("Denied", "SecurityError");
        },
      },
    ],
  ])("the app runs when it %s", async (_, database) => {
    vi.resetModules();
    vi.stubGlobal("indexedDB", database);
    const fresh = await import("./savedAnswers");
    const client = new QueryClient();
    const answers = fresh.createSavedAnswers(client, "anna", { maxAge: 1, skipped: new Set() });
    await answers.load();
    client.setQueryData(stock, "milk");
    expect(await client.fetchQuery({ queryKey: stock, queryFn: () => "bread" })).toBe("bread");
    await expect(fresh.forgetOthers(null)).rejects.toThrow();
    await answers.close();
  });
});

describe("a copy saved by an earlier version", () => {
  const blob = "speis.cache.anna";
  const copy = (answers: [QueryKey, unknown, string][], timestamp = START, buster = "7") =>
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
    ["is over a week old", START - 8 * DAY * 1000, "7"],
    ["has a shape the app no longer reads", START, "2"],
  ])("is thrown away when it %s", async (_, timestamp, buster) => {
    await set(blob, copy([[stock, "milk", "success"]], timestamp, buster));
    expect(await saved(stock)).toEqual([undefined]);
    expect(await get(blob)).toBeUndefined();
  });

  // With an old tab left open, or after a rollback, that version saves beside this one. Nothing
  // tells the two apart, nor which version heard last. An update must not cost the household, so
  // only a profile takes one away, by not listing it.
  describe("saved after this version ran", () => {
    const profile = (main: string, ...ids: string[]) => ({
      ...meIn(...ids),
      mainHouseholdId: main,
    });
    /** This version heard of these households, the earlier one saves its copy, and a tab opens. */
    async function open(ours: object, text: string, seconds = 0) {
      const tab = await openTab();
      await tab.ask(me, ours);
      await tab.ask(stock, "milk");
      await tab.ask(shared, "their list");
      await set(blob, text);
      at(seconds);
      const first = await saved(me, stock, shared);
      expect(await get(blob)).toBeUndefined();
      expect(await saved(me, stock, shared)).toEqual(first);
      return first;
    }
    /** One launch with a connection fills the records again. */
    async function expectRefill() {
      const connected = await openTab();
      await connected.ask(me, profile("home", "home"));
      await connected.ask(stock, "oats");
      expect(await saved(me, stock, shared)).toEqual([profile("home", "home"), "oats", undefined]);
    }
    const both = profile("home", "home", "shared");
    const nothing = [undefined, undefined, undefined];

    test("takes away the household it learned is gone", async () => {
      const text = copy([[me, profile("home", "home"), "success"]]);
      expect(await open(both, text)).toEqual([profile("home", "home"), "milk", undefined]);
      await expectRefill();
    });

    test("takes it away however old it is", async () => {
      const text = copy([[me, profile("home", "home"), "success"]], START - 8 * DAY * 1000);
      expect(await open(both, text)).toEqual([profile("home", "home"), "milk", undefined]);
      await expectRefill();
    });

    test("leaves a main household that is still there", async () => {
      const text = copy([[me, profile("home", "home"), "success"]]);
      const ours = profile("shared", "home", "shared");
      expect(await open(ours, text)).toEqual([profile("home", "home"), "milk", undefined]);
      await expectRefill();
    });

    test("does not bring back the household this version learned is gone", async () => {
      const text = copy([
        [me, both, "success"],
        [shared, "their list", "success"],
      ]);
      const ours = profile("home", "home");
      const tab = await openTab();
      await tab.ask(me, both);
      await tab.ask(shared, "their list");
      await tab.ask(stock, "milk");
      await tab.ask(me, ours);
      await set(blob, text);
      expect(await saved(me, stock, shared)).toEqual([ours, "milk", undefined]);
    });

    test("does not replace the answers of a household both list", async () => {
      const text = copy([
        [me, both, "success"],
        [stock, "old milk", "success"],
      ]);
      expect(await open(both, text)).toEqual([both, "milk", "their list"]);
    });

    test.each([
      ["lost its profile to a missing connection", copy([[stock, "old milk", "success"]])],
      ["is empty", copy([])],
    ])("takes nothing away when it %s", async (_, text) => {
      expect(await open(both, text)).toEqual([both, "milk", "their list"]);
      await expectRefill();
    });

    test.each([
      ["lists none of the same households", copy([[me, profile("new", "new"), "success"]])],
      ["is damaged", '{"buster":"7"'],
      ["has a shape the app no longer reads", copy([[me, both, "success"]], START, "2")],
    ])("leaves nothing when it %s", async (_, text) => {
      expect(await open(both, text)).toEqual(nothing);
      await expectRefill();
    });

    test("does not come back once this version's own answers are over a week old", async () => {
      const text = copy([[me, both, "success"]], START + 8 * DAY * 1000);
      expect(await open(profile("home", "home"), text, 8 * DAY)).toEqual(nothing);
      await set(blob, text);
      expect(await saved(me, stock, shared)).toEqual(nothing);
      await expectRefill();
    });
  });

  test("leaves nothing when it is damaged and this version never ran", async () => {
    await set(blob, "{");
    expect(await saved(stock)).toEqual([undefined]);
    expect(await get(blob)).toBeUndefined();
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
