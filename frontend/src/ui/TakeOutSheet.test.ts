import { describe, expect, it } from "vitest";
import type { FoodChoice, StockItem } from "./model";
import {
  canEditLotPackSize,
  consumeIcon,
  defaultBulkPackSize,
  hasKnownBulkPack,
  individualUnits,
  packRemovalOptions,
  quickPackSteps,
  tracksWholePacks,
  wholePackLabel,
} from "./packQuantities";
import { asksHowMany } from "./TakeOutSheet";

function item(overrides: Partial<StockItem> = {}): StockItem {
  return {
    id: "water:pantry:2027-06-01:",
    key: { food_id: "water", location_id: "pantry", expires_on: "2027-06-01", variant: null },
    foodId: "water",
    names: { de: "Wasser", en: "Water" },
    short: { de: "WA", en: "WA" },
    icon: null,
    variant: null,
    needsVariant: false,
    category: "drinks",
    tile: "grey",
    location: { id: "pantry", name: "Vorrat", kind: "pantry" },
    level: "full",
    units: 12,
    expiresOn: "2027-06-01",
    dateKind: "best_before",
    openedOn: null,
    needsReview: false,
    estimated: true,
    homemade: false,
    counted: true,
    packSize: 6,
    predictions: {},
    openedDays: null,
    addedOn: "2026-12-01",
    addedBy: null,
    confirmedOn: "2026-12-01",
    confirmedAt: "2026-12-01T12:00:00Z",
    source: null,
    ...overrides,
  };
}

describe("packRemovalOptions", () => {
  it("offers the configured pack size only when it is smaller than the total", () => {
    expect(packRemovalOptions(item({ units: 18, packSize: 6 }))).toEqual([6]);
    expect(packRemovalOptions(item({ units: 24, packSize: 12 }))).toEqual([12]);
    expect(packRemovalOptions(item({ units: 12, packSize: 6 }))).toEqual([6]);
    expect(packRemovalOptions(item({ units: 6, packSize: 6 }))).toEqual([]);
  });

  it("offers configured pack sizes for non-drink counted foods without drink noise", () => {
    expect(packRemovalOptions(item({ category: "dairy", units: 20, packSize: 10 }))).toEqual([10]);
    expect(packRemovalOptions(item({ category: "bread", units: 8, packSize: 4 }))).toEqual([4]);
  });

  it("returns no bulk options for small whole-pack lots, milk, or homemade dishes", () => {
    expect(packRemovalOptions(item({ counted: false, packSize: null, units: 2 }))).toEqual([]);
    expect(
      packRemovalOptions(item({ category: "dairy", counted: false, packSize: null, units: 3 })),
    ).toEqual([]);
    expect(packRemovalOptions(item({ homemade: true, units: 12, packSize: 6 }))).toEqual([]);
  });
});

describe("quickPackSteps", () => {
  it("includes packs equal to the current total for one-tap zeroing in quantity sheets", () => {
    expect(quickPackSteps(item({ packSize: 6 }), 12)).toEqual([6]);
    expect(quickPackSteps(item({ packSize: 6 }), 6)).toEqual([6]);
    expect(quickPackSteps(item({ packSize: 6 }), 5)).toEqual([]);
  });
});

describe("asksHowMany", () => {
  it("asks only for piece-counted lots with multiple units", () => {
    expect(asksHowMany(item({ counted: true, units: 6, packSize: 6 }), "eaten")).toBe(true);
    expect(asksHowMany(item({ counted: true, units: 6, packSize: 6 }), "discarded")).toBe(true);
    expect(asksHowMany(item({ counted: true, units: 6, packSize: 6 }), "open")).toBe(false);
    expect(asksHowMany(item({ counted: true, units: 1, packSize: 6 }), "eaten")).toBe(false);
  });

  it("removes one whole pack immediately when counting by pack", () => {
    expect(asksHowMany(item({ counted: false, units: 12, packSize: null }), "eaten")).toBe(false);
    expect(asksHowMany(item({ counted: false, units: 2, packSize: null }), "eaten")).toBe(false);
    expect(
      asksHowMany(item({ category: "dairy", counted: false, units: 3, packSize: null }), "eaten"),
    ).toBe(false);
  });
});

describe("shared pack quantities", () => {
  it.each(["drinks", "dairy", "bread"] as const)("keeps exact partial packs for %s", (category) => {
    const stock = item({ category, counted: false, units: 3, packSize: 6, missingBottles: 3 });
    expect(tracksWholePacks(stock)).toBe(true);
    expect(individualUnits(stock)).toBe(15);
    expect(individualUnits({ ...stock, counted: true, units: 15 })).toBe(15);
    expect(tracksWholePacks({ ...stock, homemade: true })).toBe(false);
  });

  it("does not treat normal products without a bulk pack as whole-pack mode", () => {
    const milk = item({
      foodId: "milk",
      foodKey: "milk",
      category: "dairy",
      counted: false,
      packSize: null,
      units: 2,
    });
    const juice = item({
      foodId: "orange_juice",
      foodKey: "orange_juice",
      category: "drinks",
      counted: false,
      packSize: null,
      units: 2,
    });
    const avocado = item({
      foodId: "avocado",
      foodKey: "avocado",
      category: "vegetables",
      counted: true,
      packSize: 1,
      units: 3,
    });

    expect(tracksWholePacks(milk)).toBe(false);
    expect(tracksWholePacks(juice)).toBe(false);
    expect(tracksWholePacks(avocado)).toBe(false);
    expect(consumeIcon(milk)).toBe("utensils");
    expect(consumeIcon(juice)).toBe("drink");
    expect(consumeIcon(avocado)).toBe("utensils");
    expect(canEditLotPackSize(milk)).toBe(false);
    expect(canEditLotPackSize(juice)).toBe(false);
    expect(canEditLotPackSize(avocado)).toBe(false);
  });

  it("uses pack consume icons only when tracking whole packs with a known pack size", () => {
    expect(
      consumeIcon(item({ category: "drinks", counted: false, packSize: null, units: 2 })),
    ).toBe("drink");
    expect(consumeIcon(item({ category: "drinks", counted: true, packSize: 6, units: 6 }))).toBe(
      "drink",
    );
    expect(consumeIcon(item({ category: "drinks", counted: false, packSize: 6, units: 2 }))).toBe(
      "drinkPack",
    );
    expect(consumeIcon(item({ category: "dairy", counted: true, packSize: 10, units: 10 }))).toBe(
      "utensils",
    );
    expect(consumeIcon(item({ category: "dairy", counted: false, packSize: 10, units: 2 }))).toBe(
      "pack",
    );
  });

  it("exposes bulk-pack settings and pack-size editing only for products with a known bulk pack", () => {
    const baseFood = {
      key: null,
      homemade: false,
      packSize: null,
      defaultPackSize: null,
      variantPackSizes: {},
    } satisfies Pick<
      FoodChoice,
      "key" | "homemade" | "packSize" | "defaultPackSize" | "variantPackSizes"
    >;

    // Normal products without a known bulk pack
    expect(hasKnownBulkPack({ ...baseFood, key: "milk" })).toBe(false);
    expect(hasKnownBulkPack({ ...baseFood, key: "orange_juice" })).toBe(false);
    expect(hasKnownBulkPack({ ...baseFood, key: "avocado", packSize: 1, defaultPackSize: 1 })).toBe(
      false,
    );
    expect(hasKnownBulkPack({ ...baseFood })).toBe(false);
    expect(hasKnownBulkPack({ ...baseFood, homemade: true, packSize: 6 })).toBe(false);

    // Products with a known bulk pack
    expect(hasKnownBulkPack({ ...baseFood, key: "eggs", packSize: 10, defaultPackSize: 10 })).toBe(
      true,
    );
    expect(hasKnownBulkPack({ ...baseFood, key: "eggs", defaultPackSize: 10 })).toBe(true);
    expect(hasKnownBulkPack({ ...baseFood, key: "water" })).toBe(true);
    expect(hasKnownBulkPack({ ...baseFood, variantPackSizes: { Still: 6 } })).toBe(true);

    // Pack-size editing in QuantitySheet
    expect(canEditLotPackSize(item({ foodKey: "water", packSize: null, counted: false }))).toBe(
      true,
    );
    expect(canEditLotPackSize(item({ foodKey: "eggs", packSize: 10, counted: true }))).toBe(true);
    expect(canEditLotPackSize(item({ foodKey: "eggs", packSize: 10, homemade: true }))).toBe(false);
  });

  it("formats whole and partial packs cleanly", () => {
    expect(wholePackLabel({ units: 2, packSize: 6, missingBottles: 0 })).toBe("2 × 6");
    expect(wholePackLabel({ units: 2, packSize: 6, missingBottles: 1 })).toBe("1 + 5/6");
    expect(wholePackLabel({ units: 1, packSize: 6, missingBottles: 2 })).toBe("4/6");
  });

  it("picks default bulk pack size from remembered default or liquid fallback", () => {
    expect(defaultBulkPackSize({ defaultPackSize: 12, category: "drinks" })).toBe(12);
    expect(defaultBulkPackSize({ defaultPackSize: null, category: "drinks" })).toBe(6);
    expect(defaultBulkPackSize({ defaultPackSize: null, category: "dairy" })).toBe(1);
  });
});
