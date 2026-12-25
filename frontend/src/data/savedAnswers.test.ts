import { dehydrate, hydrate, QueryClient, type QueryKey } from "@tanstack/react-query";
import type { PersistedClient } from "@tanstack/react-query-persist-client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ApiError } from "./api";
import { createSavedAnswers, outdated } from "./savedAnswers";

const START = Date.parse("2026-12-25T12:00:00Z");
const noConnection = new TypeError("Failed to fetch");
const me = ["me"];
const stock = ["stock", "home"];
const shared = ["stock", "shared"];
const meIn = (...ids: string[]) => ({ households: ids.map((id) => ({ id })) });

let device: PersistedClient | undefined;
beforeEach(() => {
  device = undefined;
  vi.useFakeTimers({ now: START });
});
afterEach(() => void vi.useRealTimers());

/** The device's clock at this many seconds. */
const at = (seconds: number) => vi.setSystemTime(START + seconds * 1000);

/** A tab that starts from what the device holds. Like the app, it saves on every change. */
function openTab() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const answers = createSavedAnswers(client);
  let timestamp = device?.timestamp ?? 0;
  if (device) hydrate(client, device.clientState);
  const save = () => {
    const clientState = dehydrate(client, { shouldDehydrateQuery: answers.keeps });
    device = structuredClone(answers.merge(device, { buster: "6", timestamp, clientState }));
  };
  client.getQueryCache().subscribe(save);
  return {
    client,
    save,
    /** Asks the server. An error is a request that failed. */
    async ask(queryKey: QueryKey, answer: unknown) {
      if (!(answer instanceof TypeError)) timestamp = Date.now();
      const queryFn = () => (answer instanceof Error ? Promise.reject(answer) : answer);
      await client.invalidateQueries({ queryKey, refetchType: "none" });
      await client.fetchQuery({ queryKey, queryFn }).catch(() => undefined);
    },
  };
}

const saved = (key: QueryKey) =>
  device?.clientState.queries.find((q) => q.queryHash === JSON.stringify(key))?.state.data;

test.each([
  ["no connection", noConnection],
  ["a server error", new ApiError(500, null)],
  ["an unavailable server", new ApiError(503, null)],
  ["too many requests", new ApiError(429, null)],
])("a saved answer survives %s", async (_, error) => {
  const tab = openTab();
  await tab.ask(stock, "milk");
  at(1);
  await tab.ask(stock, error);
  expect(tab.client.getQueryState(stock)?.status).toBe("error");
  expect(saved(stock)).toBe("milk");
});

test.each([401, 403, 404])(
  "a %i removes the saved answer until a new one arrives",
  async (status) => {
    const tab = openTab();
    await tab.ask(stock, "milk");
    at(1);
    await tab.ask(stock, new ApiError(status, null));
    expect(saved(stock)).toBeUndefined();
    at(2);
    await tab.ask(stock, noConnection);
    expect(saved(stock)).toBeUndefined();
    at(3);
    await tab.ask(stock, "bread");
    expect(saved(stock)).toBe("bread");
  },
);

test("a refusal counts even when the retry after it finds no connection", async () => {
  const tab = openTab();
  await tab.ask(stock, "milk");
  at(1);
  const failures = [new ApiError(404, null), noConnection];
  const queryFn = () => Promise.reject(failures.shift());
  const asked = tab.client.fetchQuery({ queryKey: stock, queryFn, retry: 1, retryDelay: 0 });
  asked.catch(() => undefined);
  await vi.runAllTimersAsync();
  expect(tab.client.getQueryData(stock)).toBe("milk");
  expect(saved(stock)).toBeUndefined();
});

test("a request that never succeeded saves nothing", async () => {
  const tab = openTab();
  await tab.ask(stock, noConnection);
  await tab.ask(stock, null);
  expect(device?.clientState.queries).toEqual([]);
});

/** A tab that was open when the shared household was saved, and heard nothing since. */
async function openSinceBefore() {
  const first = openTab();
  await first.ask(me, meIn("home", "shared"));
  await first.ask(shared, "their list");
  const stale = openTab();
  await stale.ask(shared, noConnection);
  return stale;
}

/** Another tab learns that the person left the shared household. */
async function learnRemoval() {
  const tab = openTab();
  tab.client.removeQueries({ queryKey: shared });
  await tab.ask(me, meIn("home"));
  await tab.ask(stock, "milk");
  expect([saved(me), saved(shared)]).toEqual([meIn("home"), undefined]);
}

test("a tab that heard nothing does not bring back a household another tab removed", async () => {
  const stale = await openSinceBefore();
  at(10);
  await learnRemoval();
  at(20);
  await stale.ask(shared, noConnection);
  await stale.ask(me, noConnection);
  expect([saved(me), saved(shared), saved(stock)]).toEqual([meIn("home"), undefined, "milk"]);
});

test("nor when it then gets another answer or changes a setting itself", async () => {
  const stale = await openSinceBefore();
  at(10);
  await learnRemoval();
  at(20);
  await stale.ask(["foods", "home"], "catalog");
  stale.client.setQueryData(me, { ...meIn("home", "shared"), language: "en" });
  stale.client.setQueryData(shared, "their list, changed");
  expect([saved(me), saved(shared)]).toEqual([meIn("home"), undefined]);
  expect(saved(["foods", "home"])).toBe("catalog");
});

test("a tab that learns of the removal also removes what another tab saved", async () => {
  const early = openTab();
  await early.ask(me, meIn("home", "shared"));
  at(1);
  const other = openTab();
  await other.ask(shared, "their list");
  expect(saved(shared)).toBe("their list");
  at(10);
  await early.ask(me, meIn("home"));
  expect(saved(shared)).toBeUndefined();
});

test("a tab that heard nothing keeps the newer answers and their time", async () => {
  const stale = await openSinceBefore();
  at(100);
  const fresh = openTab();
  await fresh.ask(shared, "newer list");
  at(200);
  await stale.ask(shared, noConnection);
  expect(saved(shared)).toBe("newer list");
  expect(device?.timestamp).toBe(START + 100_000);
});

test("a tab keeps what another tab saved and it never asked for", async () => {
  const tab = openTab();
  await tab.ask(me, meIn("home"));
  const other = openTab();
  await other.ask(stock, "milk");
  at(10);
  await tab.ask(["recipes", "home"], "soup");
  expect([saved(stock), saved(["recipes", "home"])]).toEqual(["milk", "soup"]);
});

test("a change made on this device is saved with the time of the answer it changes", async () => {
  const tab = openTab();
  await tab.ask(me, meIn("home"));
  at(60);
  tab.client.setQueryData(me, { ...meIn("home"), language: "en" });
  expect(saved(me)).toEqual({ ...meIn("home"), language: "en" });
  expect(device?.clientState.queries[0]?.state.dataUpdatedAt).toBe(START);
});

test("fresh answers replace saved ones after the device's clock was corrected backwards", async () => {
  const ahead = openTab();
  await ahead.ask(me, meIn("home"));
  await ahead.ask(stock, "milk");
  at(-3600);
  const tab = openTab();
  await tab.ask(me, meIn("home"));
  await tab.ask(stock, "bread");
  expect(saved(stock)).toBe("bread");
});

test.each([
  ["an answer whose request failed", "milk", noConnection, true],
  ["an answer whose request the server failed", "milk", new ApiError(503, null), true],
  ["an answer that just arrived", "milk", "oats", false],
  ["an answer the server refuses", "milk", new ApiError(404, null), false],
  ["an answer that never arrived, whose screen offers a retry", noConnection, noConnection, false],
])("asks again by itself: %s", async (_, first, second, asksAgain) => {
  const tab = openTab();
  await tab.ask(stock, first);
  at(1);
  await tab.ask(stock, second);
  const query = tab.client.getQueryCache().find({ queryKey: stock });
  expect(query && outdated(query)).toBe(asksAgain);
});
