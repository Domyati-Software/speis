import { describe, expect, it } from "vitest";
import { type OfferedSteps, welcomePath } from "./steps";

const ALL: OfferedSteps = { household: true, demo: true, invite: true, home: true, notify: true };
const NO_DEMO: OfferedSteps = { ...ALL, demo: false };

describe("welcomePath", () => {
  it("goes back from the invite to the demo when the demo is offered", () => {
    expect(welcomePath("household", "invite", ALL)).toEqual({
      step: "invite",
      next: "home",
      prev: "demo",
      progress: { step: 3, of: 5 },
    });
  });

  it("leaves out a demo that is not offered, back, forwards and in the count", () => {
    expect(welcomePath("household", "invite", NO_DEMO)).toMatchObject({
      prev: "household",
      progress: { step: 2, of: 4 },
    });
    expect(welcomePath("household", "household", NO_DEMO).next).toBe("invite");
  });

  it("shows the next offered step when one that is not offered is asked for", () => {
    expect(welcomePath("household", "demo", NO_DEMO).step).toBe("invite");
    expect(welcomePath("household", "home", { ...ALL, home: false }).step).toBe("notify");
  });

  it("counts from where someone started, as after joining through an invite", () => {
    expect(welcomePath("demo", "demo", { ...ALL, invite: false })).toEqual({
      step: "demo",
      next: "home",
      prev: undefined,
      progress: { step: 1, of: 3 },
    });
  });
});
