import { describe, expect, it } from "vitest";
import { customWarningDays, normalizeWarningDays, toggleWarningDay } from "./ExpiryWarningDays";

describe("ExpiryWarningDays helpers", () => {
  it("deduplicates and sorts warning days descending", () => {
    expect(normalizeWarningDays([-1, 2, 0, 2, 7])).toEqual([7, 2, 0, -1]);
  });

  it("toggles days on and off and blocks removing the last active day", () => {
    expect(toggleWarningDay([2, 0, -1], 7)).toEqual([7, 2, 0, -1]);
    expect(toggleWarningDay([2, 0, -1], 0)).toEqual([2, -1]);
    expect(toggleWarningDay([2], 2)).toBeNull();
  });

  it("extracts non-preset custom days in descending order", () => {
    expect(customWarningDays([2, 0, -1, 5, 14, 7])).toEqual([14, 5]);
  });
});
