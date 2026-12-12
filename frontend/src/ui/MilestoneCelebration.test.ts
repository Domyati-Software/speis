import { describe, expect, it } from "vitest";
import { highestMilestone } from "./MilestoneCelebration";

describe("highestMilestone", () => {
  it("returns 0 below the first milestone", () => {
    expect(highestMilestone(0)).toBe(0);
    expect(highestMilestone(49)).toBe(0);
  });

  it("returns the highest crossed milestone at and above each threshold", () => {
    expect(highestMilestone(50)).toBe(50);
    expect(highestMilestone(99)).toBe(50);
    expect(highestMilestone(100)).toBe(100);
    expect(highestMilestone(499)).toBe(100);
    expect(highestMilestone(500)).toBe(500);
    expect(highestMilestone(999)).toBe(500);
    expect(highestMilestone(1000)).toBe(1000);
    expect(highestMilestone(2500)).toBe(1000);
  });
});
