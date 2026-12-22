import { describe, expect, it } from "vitest";
import type { FoodChoice } from "../ui/model";
import { groupByCategory, outOfStockFoods } from "./browse";

function makeFood(id: string, addCount: number): FoodChoice {
  return {
    id,
    names: { de: id, en: id },
    short: { de: id.slice(0, 2), en: id.slice(0, 2) },
    icon: null,
    category: "dairy",
    tile: "blue",
    locationKind: "fridge",
    defaultLocationId: null,
    predictions: {},
    kindDays: {},
    openedDays: null,
    dateKind: "best_before",
    addCount,
    minQuantity: 0,
    custom: false,
    homemade: false,
    aliases: [],
    variants: [],
    needsVariant: false,
    packSize: null,
  };
}

const CATEGORIES = [
  {
    key: "dairy",
    name: { de: "Milchprodukte & Eier", en: "Dairy & eggs" },
    icon: "milk",
    tile: "blue",
  },
  {
    key: "cake",
    name: { de: "Kuchen & süßes Gebäck", en: "Cake & sweet pastries" },
    icon: "cake-slice",
    tile: "lilac",
  },
] as const;

describe("groupByCategory", () => {
  it("groups items in catalog order and keeps unknown categories visible", () => {
    const items = [
      { id: "1", category: "custom-stale-id" },
      { id: "2", category: "cake" },
      { id: "3", category: "dairy" },
      { id: "4", category: "custom-stale-id" },
    ];
    const groups = groupByCategory(items, CATEGORIES, "Kategorie");
    expect(groups.map((g) => [g.key, g.names.de, g.tile, g.items.map((i) => i.id)])).toEqual([
      ["dairy", "Milchprodukte & Eier", "blue", ["3"]],
      ["cake", "Kuchen & süßes Gebäck", "lilac", ["2"]],
      ["custom-stale-id", "Kategorie", "grey", ["1", "4"]],
    ]);
  });

  it("keeps an active empty category filter chip", () => {
    const groups = groupByCategory(
      [{ id: "1", category: "dairy" }],
      CATEGORIES,
      "Kategorie",
      "cake",
    );
    expect(groups.map((g) => [g.key, g.items.length])).toEqual([
      ["dairy", 1],
      ["cake", 0],
    ]);
  });
});

describe("outOfStockFoods", () => {
  it("returns only previously added foods that are not in stock", () => {
    const stocked = makeFood("milk", 3);
    const emptied = makeFood("butter", 2);
    const neverAdded = makeFood("cream", 0);

    expect(outOfStockFoods([stocked, emptied, neverAdded], [{ foodId: stocked.id }])).toEqual([
      emptied,
    ]);
  });
});
