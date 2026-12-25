import { describe, expect, it } from "vitest";
import {
  bagLine,
  context,
  cream,
  creamLine,
  milk,
  milkLine,
  review,
  water,
  waterLine,
} from "../test/receipt";
import type { ReceiptItem } from "../ui/model";
import { linksToSave, type ReceiptReview, receipt, teaches } from "./receipt";

// The row's note and the link that adding sends are one rule: `receipt.test.ts` covers the
// commands, and this covers that the note agrees with them.
describe("a line says it is remembered", () => {
  /** What adding links, as short strings. */
  const linked = (state: ReceiptReview) =>
    [...linksToSave(state)].map(
      ([text, { foodId, variant }]) => `${text}=${foodId}${variant ? ` ${variant}` : ""}`,
    );
  const taught = (state: ReceiptReview) => {
    const links = linksToSave(state);
    return state.rows.filter((row) => teaches(row, links)).map((row) => row.name);
  };
  const pudding: ReceiptItem = {
    text: "PROTEINPUDD. SCH",
    name: "PROTEINPUDD. SCH",
    units: 1,
    offered: { kind: "known", foodId: milk.id, variant: "Schoko", units: 1 },
    match: { kind: "known", food: milk, variant: "Schoko" },
  };

  it("only where the member chose, and only while the line is added", () => {
    const lines = [milkLine, creamLine, waterLine, bagLine];
    // A match, a guess and a line Speis already knows is not food are all Speis's own.
    expect(taught(review(lines))).toEqual([]);
    const chosen = review(lines, [
      { type: "pick", index: 2, food: water },
      { type: "not_food", index: 1 },
    ]);
    expect(taught(chosen)).toEqual(["SAHNE", "NATURELLE"]);
    expect(taught(receipt(chosen, { type: "toggle", index: 2 }, context()))).toEqual(["SAHNE"]);
  });

  it("for a new variety of a line Speis knew or guessed, as that is linked", () => {
    const variety = (index: number) => ({ type: "set_variant", index, variant: "Bio" }) as const;
    const state = review([pudding, creamLine], [variety(0), variety(1)]);

    expect(taught(state)).toEqual(["PROTEINPUDD. SCH", "SAHNE"]);
    expect(linked(state)).toEqual(["PROTEINPUDD. SCH=milk Bio", "SAHNE=cream Bio"]);
  });

  it("for a guess the member confirmed", () => {
    expect(taught(review([creamLine], [{ type: "pick", index: 0, food: cream }]))).toEqual([
      "SAHNE",
    ]);
  });

  it("not for a choice that links nothing, as Speis knew it", () => {
    const again = review(
      [pudding, bagLine],
      [
        { type: "pick", index: 0, food: milk, variant: "Schoko" },
        { type: "is_food", index: 1 },
        { type: "not_food", index: 1 },
      ],
    );

    expect(taught(again)).toEqual([]);
    expect(linked(again)).toEqual([]);
  });

  it("not for a variety Speis filled in by itself, though that is linked", () => {
    const paste: ReceiptItem = {
      text: "ALDI 4711",
      name: "TOMATENMARK  3-FACH",
      units: 1,
      offered: { kind: "known", foodId: milk.id, variant: null, units: 1 },
      match: { kind: "known", food: milk, variant: null },
    };

    expect(taught(review([paste]))).toEqual([]);
    expect(linked(review([paste]))).toEqual(["ALDI 4711=milk TOMATENMARK 3-FACH"]);
  });
});
