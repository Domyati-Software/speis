import { afterEach, expect, it, vi } from "vitest";
import { FOOD_ICONS, FOOD_VARIANTS } from "../ui/foodIcons.gen";
import { type Ink, illustration } from "./paint";

afterEach(() => vi.unstubAllGlobals());

it("can draw every food illustration", () => {
  // The browser specs look at the pictures. This one meets every icon, so a new one that uses an
  // SVG transform the canvas code does not know fails here and not on someone's card.
  vi.stubGlobal(
    "Path2D",
    class {
      ellipse(...numbers: number[]) {
        expect(numbers.every(Number.isFinite)).toBe(true);
      }
    },
  );
  const ctx = new Proxy({}, { get: () => () => undefined, set: () => true }) as Ink;
  for (const nodes of Object.values({ ...FOOD_ICONS, ...FOOD_VARIANTS }))
    illustration(ctx, nodes, 0, 0, 100);
});
