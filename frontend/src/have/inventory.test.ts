import { expect, it } from "vitest";
import { foodChoice, fridge, stockItem } from "../test/fixtures";
import { browseInventory, NO_FILTERS } from "./inventory";

const pantry = { id: "p", name: "Shelf", kind: "pantry" } as const;
const milk = foodChoice("milk", { aliases: ["whole"], addCount: 3 });
const butter = foodChoice("butter", { addCount: 1 });
const inventory = {
  foods: new Map([milk, butter].map((food) => [food.id, food])),
  items: [
    stockItem("a", "milk", { variant: "Vanilla" }),
    stockItem("b", "cake", { category: "cake" }),
    stockItem("c", "milk", { location: pantry }),
  ],
  locations: [fridge, pantry],
  categories: [{ key: "dairy", name: { de: "Milch", en: "Dairy" }, icon: null, tile: "blue" }],
  fallbackCategory: "Other",
  language: "en",
} as const;

it("counts each shelf across locations and each category within the selected shelf", () => {
  const location = { kind: "location", id: fridge.id } as const;
  const filtered = browseInventory(inventory, { ...NO_FILTERS, location, category: "dairy" });
  expect(filtered.shelves.map((shelf) => shelf.items.length)).toEqual([1, 1]);
  expect(filtered.allCount).toBe(2);
  expect(filtered.resultCount).toBe(1);
  expect(filtered.categoryOptions.map((option) => option.key)).toEqual(["dairy", "cake"]);
  expect(filtered.sections[0]?.items).toEqual([inventory.items[0]]);
  expect(
    browseInventory(inventory, { ...NO_FILTERS, location }).sections.map((s) => s.title),
  ).toEqual(["Dairy", "Other"]);
});

it("searches catalog aliases across batches and a variety only on its own batch", () => {
  expect(browseInventory(inventory, { ...NO_FILTERS, query: "whole" }).resultCount).toBe(2);
  const result = browseInventory(inventory, { ...NO_FILTERS, query: "vanill" });
  expect(result.sections).toHaveLength(1);
  expect(result.sections[0]?.items).toEqual([inventory.items[0]]);
});

it("distinguishes no matches from restocking the last empty food", () => {
  const location = { kind: "outOfStock" } as const;
  const filters = { ...NO_FILTERS, location };
  expect(browseInventory(inventory, filters).emptyMatches).toEqual([butter]);
  const noMatches = browseInventory(inventory, { ...filters, query: "milk" });
  expect(noMatches.activeLocation).toEqual(location);
  expect(noMatches.resultCount).toBe(0);
  expect(noMatches.sections).toEqual([]);
  const restocked = { ...inventory, items: [...inventory.items, stockItem("d", "butter")] };
  expect(browseInventory(restocked, filters).activeLocation.kind).toBe("all");
});

it("falls back to all places when a linked place no longer exists", () => {
  const gone = { ...NO_FILTERS, location: { kind: "location" as const, id: "deleted-freezer" } };
  expect(browseInventory(inventory, gone).activeLocation).toEqual({ kind: "all" });
  expect(browseInventory({ ...inventory, locations: [] }, gone).activeLocation).toEqual(
    gone.location,
  );
});
