import { afterEach, describe, expect, test, vi } from "vitest";
import { ApiError } from "./api";
import { NotStarted, outcomeOf } from "./outcome";

afterEach(() => vi.unstubAllGlobals());
const online = (onLine: boolean) => vi.stubGlobal("navigator", { onLine });

describe("outcomeOf", () => {
  test("a yes is saved", async () => {
    online(true);
    expect(await outcomeOf(async () => undefined)).toEqual({ kind: "saved" });
  });

  test("offline, nothing is sent", async () => {
    online(false);
    const request = vi.fn(async () => undefined);
    expect(await outcomeOf(request)).toEqual({ kind: "not_sent" });
    expect(request).not.toHaveBeenCalled();
  });

  test.each([400, 401, 403, 409, 422, 429])("a %i is a no, with its reason", async (status) => {
    online(true);
    const no = () => Promise.reject(new ApiError(status, "location_not_empty"));
    expect(await outcomeOf(no)).toEqual({ kind: "refused", detail: "location_not_empty" });
  });

  test("a step that failed on this phone was not sent, whatever its reason", async () => {
    online(true);
    const failed = new NotStarted(new DOMException("push service error", "AbortError"));
    expect(await outcomeOf(() => Promise.reject(failed))).toEqual({
      kind: "refused",
      detail: null,
    });
    expect(failed.message).toBe("push service error");
  });

  test.each([
    ["a lost answer", new TypeError("Failed to fetch")],
    ["a request given up", new DOMException("Aborted", "AbortError")],
    ["a proxy that waited too long", new ApiError(504, null)],
    ["a server that broke", new ApiError(500, null)],
    ["a request sent again after the first was done", new ApiError(404, "location_not_found")],
  ])("%s says neither saved nor lost", async (_, error) => {
    online(true);
    expect(await outcomeOf(() => Promise.reject(error))).toEqual({ kind: "unknown" });
  });
});
