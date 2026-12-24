import { afterEach, describe, expect, it, vi } from "vitest";
import { haptic } from "./haptics";

function phone(reducedMotion = false) {
  const vibrate = vi.fn(() => true);
  vi.stubGlobal("navigator", { vibrate });
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: reducedMotion && query === "(prefers-reduced-motion: reduce)",
  }));
  return vibrate;
}

afterEach(() => vi.unstubAllGlobals());

describe("haptic", () => {
  it("buzzes briefly for a tap and a little longer for a finished action", () => {
    const vibrate = phone();

    haptic();
    haptic("confirm");

    expect(vibrate.mock.calls).toEqual([[10], [15]]);
  });

  it("stays silent for people who asked for less motion", () => {
    const vibrate = phone(true);

    haptic("confirm");

    expect(vibrate).not.toHaveBeenCalled();
  });

  it("does nothing on a phone that cannot vibrate, such as an iPhone", () => {
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("matchMedia", undefined);

    expect(() => haptic()).not.toThrow();
  });

  it("ignores a browser that refuses to vibrate", () => {
    phone().mockImplementation(() => {
      throw new Error("blocked");
    });

    expect(() => haptic()).not.toThrow();
  });
});
