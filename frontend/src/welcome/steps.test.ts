import { describe, expect, it } from "vitest";
import { type OfferedSteps, welcomePath } from "./steps";

const ALL: OfferedSteps = { intro: true, demo: true, home: true, notify: true, household: true };

describe("welcomePath", () => {
  it("introduces Speis before the demo and leaves setup until the end", () => {
    expect(welcomePath("intro", undefined, ALL)?.next).toBe("demo");
    expect(welcomePath("intro", "notify", ALL)?.next).toBe("household");
    expect(welcomePath("intro", "household", ALL)).toEqual({
      step: "household",
      next: undefined,
      prev: "notify",
      progress: { step: 5, of: 5 },
    });
  });
  it("skips unavailable steps in both directions and in the count", () => {
    const short = { ...ALL, demo: false, home: false };
    expect(welcomePath("intro", "intro", short)?.next).toBe("notify");
    expect(welcomePath("intro", "demo", short)).toEqual({
      step: "notify",
      next: "household",
      prev: "intro",
      progress: { step: 2, of: 3 },
    });
  });
  it("finishes after reminders for invited members and returning devices", () => {
    const joined = { ...ALL, household: false };
    expect(welcomePath("intro", "notify", joined)?.next).toBeUndefined();
    expect(welcomePath("home", "notify", joined)).toEqual({
      step: "notify",
      next: undefined,
      prev: "home",
      progress: { step: 2, of: 2 },
    });
  });
  it("is done when no step from the one asked for is offered", () => {
    const android = { ...ALL, notify: false, household: false };
    expect(welcomePath("intro", "notify", android)).toBeNull();
    expect(welcomePath("intro", "demo", { ...android, home: false })).toEqual({
      step: "demo",
      next: undefined,
      prev: "intro",
      progress: { step: 2, of: 2 },
    });
  });
});
