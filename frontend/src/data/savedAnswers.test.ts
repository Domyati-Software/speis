import { dehydrate, QueryClient } from "@tanstack/react-query";
import { expect, test } from "vitest";
import { ApiError } from "./api";
import { createSavedAnswers } from "./savedAnswers";

const key = ["stock", "home"];

/** Asks for the stock once per answer, an error being a request that failed, and returns the stock
 * the device holds after each. Like the app, it saves on every change. */
async function savedAfter(...answers: unknown[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const shouldDehydrateQuery = createSavedAnswers();
  const save = () => dehydrate(client, { shouldDehydrateQuery }).queries[0]?.state.data;
  client.getQueryCache().subscribe(save);
  const saved = [];
  for (const answer of answers) {
    const queryFn = () => (answer instanceof Error ? Promise.reject(answer) : answer);
    await client.fetchQuery({ queryKey: key, queryFn }).catch(() => undefined);
    saved.push(save());
  }
  return saved;
}

const noConnection = new TypeError("Failed to fetch");

test.each([
  ["no connection", noConnection],
  ["a server error", new ApiError(500, null)],
  ["an unavailable server", new ApiError(503, null)],
  ["too many requests", new ApiError(429, null)],
])("a saved answer survives %s", async (_, error) => {
  expect(await savedAfter("milk", error, error)).toEqual(["milk", "milk", "milk"]);
});

test.each([401, 403, 404])(
  "a %i removes the saved answer until a new one arrives",
  async (status) => {
    expect(await savedAfter("milk", new ApiError(status, null), noConnection, "bread")).toEqual([
      "milk",
      undefined,
      undefined,
      "bread",
    ]);
  },
);

test("a refusal counts even when the retry after it finds no connection", async () => {
  const client = new QueryClient();
  const shouldDehydrateQuery = createSavedAnswers();
  const save = () => dehydrate(client, { shouldDehydrateQuery }).queries;
  client.getQueryCache().subscribe(save);
  client.setQueryData(key, "milk");
  const failures = [new ApiError(404, null), noConnection];
  const queryFn = () => Promise.reject(failures.shift());
  await client.fetchQuery({ queryKey: key, queryFn, retry: 1, retryDelay: 0 }).catch(() => {});
  expect(client.getQueryData(key)).toBe("milk");
  expect(save()).toEqual([]);
});

test("a request that never succeeded saves nothing", async () => {
  expect(await savedAfter(noConnection, null)).toEqual([undefined, undefined]);
});
