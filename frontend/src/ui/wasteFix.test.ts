import { describe, expect, it } from "vitest";
import { foodChoice, fridge } from "../test/fixtures";
import type { ShelfLifeLayers } from "./model";
import { shorterShelfLife } from "./wasteFix";

const keeps = (layers: Partial<ShelfLifeLayers>) =>
  foodChoice("yogurt", {
    predictions: { [fridge.id]: { fixed: null, learned: null, built_in: null, ...layers } },
  });
const thrown = (days: number, more = {}) => ({
  tip: "days" as const,
  days,
  early_location_id: fridge.id,
  ...more,
});

describe("shorterShelfLife", () => {
  it("offers one day less than the food usually lasted, where most of it was kept", () => {
    const food = keeps({ built_in: 14 });
    expect(shorterShelfLife(thrown(6), food, [fridge])).toEqual({
      food,
      location: fridge,
      days: 5,
    });
  });

  it("offers days for a food Speis has no shelf life for", () => {
    expect(shorterShelfLife(thrown(6), keeps({}), [fridge])?.days).toBe(5);
  });

  it.each([
    ["the food was thrown away on or after its date", thrown(6, { early_location_id: null })],
    ["it was opened and forgotten", thrown(6, { tip: "opened" })],
    ["the place is gone", thrown(6, { early_location_id: "cellar" })],
    ["it lasted a day at most", thrown(1)],
  ])("offers nothing when %s", (_, wasted) => {
    expect(shorterShelfLife(wasted, keeps({ built_in: 14 }), [fridge])).toBeNull();
  });

  it.each([
    ["the household fixed the days itself", { fixed: 14 }],
    ["the shelf life is that short already", { built_in: 5 }],
    ["typed dates already taught a shorter one", { built_in: 14, learned: { days: 4, count: 2 } }],
  ])("offers nothing when %s", (_, layers) => {
    expect(shorterShelfLife(thrown(6), keeps(layers), [fridge])).toBeNull();
  });

  it("offers nothing for a food that no longer exists", () => {
    expect(shorterShelfLife(thrown(6), undefined, [fridge])).toBeNull();
  });
});
