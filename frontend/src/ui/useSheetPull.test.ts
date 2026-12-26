import { expect, test } from "vitest";
import { letsGo, type Step } from "./useSheetPull";

const HEIGHT = 400;

/** The finger's way down from where it began, step by step: how far, and after how long. */
test.each<[string, [down: number, ms: number][], boolean]>([
  [
    "a slow pull past a quarter of the sheet",
    [
      [60, 400],
      [100, 900],
    ],
    true,
  ],
  [
    "a slow pull that stops short",
    [
      [60, 400],
      [99, 900],
    ],
    false,
  ],
  [
    "a flick",
    [
      [10, 20],
      [40, 50],
    ],
    true,
  ],
  [
    "a flick at the end of a slow pull",
    [
      [20, 500],
      [30, 560],
      [70, 600],
    ],
    true,
  ],
  [
    "a fast pull that then rests",
    [
      [60, 60],
      [60, 400],
    ],
    false,
  ],
  [
    "a fast pull with a very short rest",
    [
      [60, 60],
      [60, 90],
    ],
    true,
  ],
  ["a tap that slips", [[12, 8]], false],
  [
    "far down, and flicked back up",
    [
      [200, 400],
      [150, 440],
    ],
    false,
  ],
  [
    "far down, and slowly a little back",
    [
      [200, 400],
      [190, 600],
    ],
    true,
  ],
  ["up", [[-80, 60]], false],
])("%s", (_, way, closes) => {
  const steps: Step[] = [[0, 0], ...way].map(([y = 0, at = 0]) => ({ y: 500 + y, at }));
  const [from, to] = [steps[0], steps.at(-1)];
  if (!from || !to) throw new Error("no way");
  expect(letsGo(from, steps, to, HEIGHT)).toBe(closes);
});
