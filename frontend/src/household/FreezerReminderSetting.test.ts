import { describe, expect, it } from "vitest";
import { parseBoundedInt } from "./FreezerReminderSetting";

describe("parseBoundedInt", () => {
  it("accepts integers within bounds", () => {
    expect(parseBoundedInt("1", 1, 24)).toBe(1);
    expect(parseBoundedInt(" 24 ", 1, 24)).toBe(24);
    expect(parseBoundedInt("365", 1, 365)).toBe(365);
  });

  it("rejects out-of-range and non-integer inputs", () => {
    expect(parseBoundedInt("0", 1, 24)).toBeNull();
    expect(parseBoundedInt("25", 1, 24)).toBeNull();
    expect(parseBoundedInt("366", 1, 365)).toBeNull();
    expect(parseBoundedInt("-1", 1, 24)).toBeNull();
    expect(parseBoundedInt("3.5", 1, 24)).toBeNull();
    expect(parseBoundedInt("abc", 1, 24)).toBeNull();
    expect(parseBoundedInt("", 1, 24)).toBeNull();
  });
});
