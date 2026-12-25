import { afterEach, expect, it, vi } from "vitest";
import { createApiData, isServerAway } from "./api";

afterEach(() => vi.unstubAllGlobals());

async function failureOf(fetch: () => Promise<Response>): Promise<unknown> {
  vi.stubGlobal("fetch", fetch);
  return createApiData("https://speis.test")
    .household("home")
    .then(
      () => undefined,
      (error: unknown) => error,
    );
}

it.each([
  ["no connection", () => Promise.reject(new TypeError("Failed to fetch")), true],
  ["a failing server", async () => Response.json({}, { status: 503 }), true],
  ["a household that is gone", async () => Response.json({}, { status: 404 }), false],
])("tells %s from a request that would fail again", async (_, fetch, away) => {
  const error = await failureOf(fetch);
  expect(error).toBeInstanceOf(Error);
  expect(isServerAway(error)).toBe(away);
});

it("does not take a mistake in the code for a missing connection", () => {
  expect(isServerAway(new TypeError("Cannot read properties of undefined"))).toBe(false);
});
