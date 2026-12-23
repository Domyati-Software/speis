import { afterEach, expect, it, vi } from "vitest";
import { Route as Add } from "../routes/h/$householdId/add";
import { Route as Open } from "../routes/open.$target";
import { Route as Welcome } from "../routes/welcome";
import {
  clearShare,
  loadShare,
  retainShare,
  SHARED_TTL_MS,
  type SharedReceiptStore,
  saveShare,
  sharedBatch,
  sharedReviewDestination,
} from "./sharedReceipt";

function memoryStore(): SharedReceiptStore {
  const map = new Map<string, Parameters<SharedReceiptStore["set"]>[1]>();
  return {
    get: async (key) => map.get(key),
    set: async (key, value) => {
      map.set(key, value);
    },
    del: async (key) => {
      map.delete(key);
    },
    keys: async () => [...map.keys()],
  };
}

const image = (n: number) => new File([String(n)], `${n}.png`, { type: "image/png" });
const pdf = new File(["receipt"], "receipt.pdf", { type: "application/pdf" });
afterEach(() => {
  vi.useRealTimers();
});

it("carries numeric shared=1 and the ID through Open, onboarding and Add", () => {
  for (const route of [Open, Welcome, Add]) {
    const validate = route.options.validateSearch;
    if (typeof validate !== "function") throw new Error("Missing route validator");
    expect(validate({ shared: 1, shareId: "abc" })).toEqual({
      shared: true,
      shareId: "abc",
    });
    expect(validate({ shared: 0, shareId: "abc" })).toEqual({});
  }
});

it("keeps shares independent across sign-in, repeated reads and explicit cleanup", async () => {
  vi.useFakeTimers();
  const db = memoryStore();
  const a = await saveShare([pdf], db);
  const b = await saveShare([image(1)], db);
  expect(a).not.toBe(b);
  vi.advanceTimersByTime(SHARED_TTL_MS + 1);
  expect(await loadShare(a, db)).toEqual([pdf]);
  expect(await loadShare(a, db)).toEqual([pdf]);
  await clearShare(a, db);
  expect(await loadShare(a, db)).toBeUndefined();
  expect((await loadShare(b, db))?.[0]?.name).toBe("1.png");
});

it("retains failures for ten minutes from failure and sweeps abandoned retries", async () => {
  vi.useFakeTimers();
  const db = memoryStore();
  const id = await saveShare([pdf], db);
  vi.advanceTimersByTime(60000);
  await retainShare(id, [pdf], db);
  vi.advanceTimersByTime(SHARED_TTL_MS - 1);
  expect(await loadShare(id, db)).toEqual([pdf]);
  vi.advanceTimersByTime(1);
  await saveShare([image(1)], db);
  expect(await db.keys()).toHaveLength(1);
  expect(await loadShare(id, db)).toBeUndefined();
});

it("accepts eight ordered screenshots, never a truncated or mixed batch", () => {
  const files = Array.from({ length: 8 }, (_, i) => image(8 - i));
  expect(sharedBatch(files)).toEqual({ kind: "gallery", files });
  for (const n of [9, 21])
    expect(sharedBatch(Array.from({ length: n }, (_, i) => image(i)))).toBeNull();
  for (const batch of [[], [pdf, pdf], [pdf, image(1)], [new File([], "empty.pdf")]])
    expect(sharedBatch(batch)).toBeNull();
});

it("enforces PDF and combined screenshot byte limits", () => {
  const mib = 1024 * 1024;
  const file = (bytes: number, name: string) => new File([new Uint8Array(bytes)], name);
  expect(sharedBatch([file(2 * mib, "a.pdf")])?.kind).toBe("pdf");
  expect(sharedBatch([file(2 * mib + 1, "a.pdf")])).toBeNull();
  const large = file(8 * mib, "a.png");
  expect(sharedBatch([large, large])?.kind).toBe("gallery");
  expect(sharedBatch([large, large, image(1)])).toBeNull();
});

it("only bypasses review after the server confirms the waiting receipt", () => {
  expect(sharedReviewDestination({ waitingId: null }, true)).toBe("review");
  expect(sharedReviewDestination({ waitingId: "saved" }, false)).toBe("review");
  expect(sharedReviewDestination({ waitingId: "saved" }, true)).toBe("waiting");
});
