import type { CategoryInfo } from "../data/map";
import {
  type Category,
  type FoodChoice,
  type Language,
  type Location,
  lotName,
  type StockItem,
  searchFoods,
} from "../ui/model";
import { groupByCategory, outOfStockFoods } from "./browse";

type LocationFilter = { kind: "all" } | { kind: "location"; id: string } | { kind: "outOfStock" };

type InventoryFilters = {
  query: string;
  category: Category | null;
  location: LocationFilter;
};

export const NO_FILTERS: InventoryFilters = {
  query: "",
  category: null,
  location: { kind: "all" },
};

type Inventory = {
  items: readonly StockItem[];
  foods: ReadonlyMap<string, FoodChoice>;
  locations: readonly Location[];
  categories: readonly Pick<CategoryInfo, "key" | "name" | "icon" | "tile">[];
  fallbackCategory: string;
  language: Language;
};

/** Each filter counts the results of the other filters, so switching shelves or categories
 * shows exactly the batches promised by the control. Empty foods have their own shelf. */
export function browseInventory(
  { items, foods, locations, categories, fallbackCategory, language }: Inventory,
  { query, category, location }: InventoryFilters,
) {
  const outOfStock = outOfStockFoods([...foods.values()], items);
  const activeLocation: LocationFilter =
    (location.kind === "outOfStock" && !outOfStock.length) ||
    (location.kind === "location" &&
      locations.length > 0 &&
      !locations.some((place) => place.id === location.id))
      ? { kind: "all" }
      : location;

  const matches = query.trim()
    ? searchFoods(
        items.map((item) => ({
          item,
          names: item.names,
          aliases: [
            ...(foods.get(item.foodId)?.aliases ?? []),
            lotName(item.names[language] || item.names.de, item, item.variant, language),
          ],
        })),
        query,
        language,
      ).map(({ item }) => item)
    : items;
  const empty = query.trim() ? searchFoods(outOfStock, query, language) : outOfStock;
  const inCategory = (item: { category: Category }) => !category || item.category === category;
  const emptyMatches = empty.filter(inCategory);
  const all = matches.filter(inCategory);
  const byLocation = new Map<string, StockItem[]>();
  for (const item of all) {
    const bucket = byLocation.get(item.location.id);
    if (bucket) bucket.push(item);
    else byLocation.set(item.location.id, [item]);
  }
  const shelves = locations.map(({ id, name, kind }) => ({
    key: id,
    title: name,
    kind,
    items: byLocation.get(id) ?? [],
  }));

  const counts = { activeLocation, outOfStock, emptyMatches, allCount: all.length, shelves };
  if (activeLocation.kind === "outOfStock") {
    return {
      ...counts,
      categoryOptions: groupByCategory(empty, categories, fallbackCategory, category),
      sections: [],
      resultCount: emptyMatches.length,
    };
  }

  const selected = activeLocation.kind === "location" ? activeLocation.id : null;
  const inLocation =
    selected === null ? matches : matches.filter((item) => item.location.id === selected);
  const categoryOptions = groupByCategory(inLocation, categories, fallbackCategory, category);
  // A single shelf without a category filter is easier to scan in category order.
  const sections =
    selected !== null && !category
      ? categoryOptions.map(({ key, names, items }) => ({
          key,
          title: names[language] || names.de,
          items,
        }))
      : shelves.filter(
          (shelf) => shelf.items.length && (selected === null || shelf.key === selected),
        );

  return {
    ...counts,
    categoryOptions,
    sections,
    resultCount: sections.reduce((total, section) => total + section.items.length, 0),
  };
}
