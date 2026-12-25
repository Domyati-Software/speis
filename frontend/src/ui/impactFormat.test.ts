import { describe, expect, it } from "vitest";
import { comparable } from "./impactFormat";

const tally = (eaten: number, frozen: number, thrown_away: number) => ({
  eaten,
  frozen,
  thrown_away,
});

describe("comparable", () => {
  it("compares two months that each have an outcome and a discard between them", () => {
    expect(comparable(tally(2, 0, 1), tally(1, 0, 3))).toBe(true);
    expect(comparable(tally(0, 1, 0), tally(0, 0, 2))).toBe(true);
    expect(comparable(tally(0, 0, 2), tally(3, 0, 0))).toBe(true);
  });

  it("does not let a month in which nothing has happened beat the one before", () => {
    expect(comparable(tally(0, 0, 0), tally(2, 0, 3))).toBe(false);
  });

  it("measures nothing against a month without an outcome", () => {
    expect(comparable(tally(1, 0, 2), tally(0, 0, 0))).toBe(false);
  });

  it("has nothing to compare where neither month threw anything away", () => {
    expect(comparable(tally(4, 1, 0), tally(2, 0, 0))).toBe(false);
  });
});
