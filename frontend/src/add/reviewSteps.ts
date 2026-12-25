import { type ReceiptRow, unitsToAdd } from "./receipt";

/**
 * One thing to do on a review: lines without a food, checked foods Speis guessed, and packs to
 * add. `open` is how much of it there is. Adding is never done while the review is open, since
 * its button closes the review. `current` marks the first step that is not done.
 */
export type ReviewStep = {
  kind: "match" | "check" | "add";
  open: number;
  done: boolean;
  current: boolean;
};

export function reviewSteps(rows: readonly ReceiptRow[]): ReviewStep[] {
  const lines = rows.map((row) => row.line);
  const open = {
    match: lines.filter((line) => line.kind === "needs_food").length,
    check: lines.filter((line) => line.kind === "food" && line.checked && line.suggested).length,
    add: unitsToAdd(rows),
  };
  const current = open.match > 0 ? "match" : open.check > 0 ? "check" : "add";
  return (["match", "check", "add"] as const).map((kind) => ({
    kind,
    open: open[kind],
    done: kind !== "add" && open[kind] === 0,
    current: kind === current,
  }));
}
