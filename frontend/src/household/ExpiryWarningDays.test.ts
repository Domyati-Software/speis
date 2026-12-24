import { describe, expect, it } from "vitest";
import {
  customWarningDays,
  normalizeWarningDays,
  parseCustomWarningDay,
  toggleWarningDay,
} from "./ExpiryWarningDays";

describe("ExpiryWarningDays helpers", () => {
  it("deduplicates and sorts warning days descending", () => {
    expect(normalizeWarningDays([-1, 2, 0, 2, 7])).toEqual([7, 2, 0, -1]);
  });

  it("toggles days on and off and blocks removing the last active day", () => {
    expect(toggleWarningDay([2, 0, -1], 7)).toEqual([7, 2, 0, -1]);
    expect(toggleWarningDay([2, 0, -1], 0)).toEqual([2, -1]);
    expect(toggleWarningDay([2], 2)).toBeNull();
  });

  it("validates custom days in 1..30 only", () => {
    expect(parseCustomWarningDay("1")).toBe(1);
    expect(parseCustomWarningDay("14")).toBe(14);
    expect(parseCustomWarningDay("30")).toBe(30);
    expect(parseCustomWarningDay("0")).toBeNull();
    expect(parseCustomWarningDay("-1")).toBeNull();
    expect(parseCustomWarningDay("31")).toBeNull();
    expect(parseCustomWarningDay("5.5")).toBeNull();
    expect(parseCustomWarningDay("")).toBeNull();
  });

  it("extracts non-preset custom days in descending order", () => {
    expect(customWarningDays([2, 0, -1, 5, 14, 7])).toEqual([14, 5]);
  });
});
