import { describe, expect, it } from "vitest";
import { bagLine, creamLine, milk, milkLine, review, water, waterLine } from "../test/receipt";
import type { ReceiptItem } from "../ui/model";
import type { ReceiptReview } from "./receipt";
import { reviewSteps } from "./reviewSteps";

describe("reviewSteps", () => {
  const open = (state: ReceiptReview) =>
    Object.fromEntries(reviewSteps(state.rows).map((step) => [step.kind, step.open]));

  it("counts lines without a food, ticked guesses and the packs to add, in that order", () => {
    const state = review([milkLine, creamLine, waterLine, bagLine]);

    expect(reviewSteps(state.rows)).toEqual([
      { kind: "match", open: 1, done: false, current: true },
      { kind: "check", open: 1, done: false, current: false },
      { kind: "add", open: 3, done: false, current: false },
    ]);
  });

  it("follows each answer", () => {
    const lines = [milkLine, creamLine, waterLine];
    const pickWater = { type: "pick", index: 2, food: water } as const;

    expect(open(review(lines, [pickWater]))).toEqual({ match: 0, check: 1, add: 5 });
    expect(open(review(lines, [{ type: "not_food", index: 2 }]))).toEqual({
      match: 0,
      check: 1,
      add: 3,
    });
    expect(open(review(lines, [{ type: "pick", index: 1, food: milk }]))).toEqual({
      match: 1,
      check: 0,
      add: 3,
    });
  });

  it("asks nothing about a guess that is left out", () => {
    const state = review([creamLine], [{ type: "toggle", index: 0 }]);

    expect(open(state)).toEqual({ match: 0, check: 0, add: 0 });
  });

  it.each<[string, ReceiptItem[], string, string[]]>([
    ["a line without a food", [milkLine, creamLine, waterLine], "match", []],
    ["a guess, once every line has a food", [milkLine, creamLine], "check", ["match"]],
    ["adding, once nothing is open", [milkLine], "add", ["match", "check"]],
    ["adding, even with nothing to add", [bagLine], "add", ["match", "check"]],
  ])("is on %s", (_, items, current, done) => {
    const steps = reviewSteps(review(items).rows);

    expect(steps.filter((step) => step.current).map((step) => step.kind)).toEqual([current]);
    expect(steps.filter((step) => step.done).map((step) => step.kind)).toEqual(done);
  });
});
