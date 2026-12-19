import { beforeEach, describe, expect, it, vi } from "vitest";
import { ASK_AGAIN_MS, asksAboutTrip, declineTrip, tripDeclinedAt } from "./trip";

const now = Date.parse("2026-12-09T17:40:00+01:00");
const ask = (over: Partial<Parameters<typeof asksAboutTrip>[0]> = {}) =>
  asksAboutTrip({ hasTrip: false, online: true, declinedAt: null, now, ...over });

describe("asksAboutTrip", () => {
  it("asks a member without a trip", () => {
    expect(ask()).toBe(true);
  });

  it("does not ask a member who is already shopping, or a phone that is offline", () => {
    expect(ask({ hasTrip: true })).toBe(false);
    expect(ask({ online: false })).toBe(false);
  });

  it("waits two hours after a no", () => {
    expect(ask({ declinedAt: now - ASK_AGAIN_MS + 1 })).toBe(false);
    expect(ask({ declinedAt: now - ASK_AGAIN_MS })).toBe(true);
  });
});

describe("the no on this phone", () => {
  const stored = new Map<string, string>();
  beforeEach(() => {
    stored.clear();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => stored.get(k) ?? null,
      setItem: (k: string, v: string) => stored.set(k, v),
    });
  });

  it("is kept per household", () => {
    declineTrip("home", now);
    expect(tripDeclinedAt("home")).toBe(now);
    expect(tripDeclinedAt("office")).toBeNull();
    expect(ask({ declinedAt: tripDeclinedAt("home") })).toBe(false);
    expect(ask({ declinedAt: tripDeclinedAt("office") })).toBe(true);
  });

  it("is never there without storage", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    expect(() => declineTrip("home", now)).not.toThrow();
    expect(tripDeclinedAt("home")).toBeNull();
  });
});
