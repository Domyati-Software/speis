import { describe, expect, it } from "vitest";
import { isPresetCheckDays, parseCustomCheckDays } from "./CheckReminderSetting";

describe("parseCustomCheckDays", () => {
  it.each([
    ["1", 1],
    ["3", 3],
    ["10", 10],
    [" 14 ", 14],
    ["60", 60],
  ])("accepts %j as %d", (input, expected) => {
    expect(parseCustomCheckDays(input)).toBe(expected);
  });

  it.each(["", "   ", "0", "-1", "61", "999", "7.5", "abc", "10d"])(
    "rejects out-of-range or non-integer input %j",
    (input) => {
      expect(parseCustomCheckDays(input)).toBeNull();
    },
  );
});

describe("isPresetCheckDays", () => {
  it("recognizes 3, 7 and 14 as presets", () => {
    expect(isPresetCheckDays(3)).toBe(true);
    expect(isPresetCheckDays(7)).toBe(true);
    expect(isPresetCheckDays(14)).toBe(true);
    expect(isPresetCheckDays(1)).toBe(false);
    expect(isPresetCheckDays(10)).toBe(false);
    expect(isPresetCheckDays(60)).toBe(false);
  });
});
