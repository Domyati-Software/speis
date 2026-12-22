import type { CategoryInfo } from "../data/map";
import type { FoodIconName } from "../ui/foodIcons.gen";
import type { Category, FoodChoice, Names, StockItem, TileHue } from "../ui/model";

const RECENT = 3;
const key = (householdId: string) => `speis.have.recent.${householdId}`;

export type CategoryBucket<T> = {
  key: Category;
  names: Names;
  icon: FoodIconName | null;
  tile: TileHue;
  items: T[];
};

/**
 * Buckets items by category in catalog order, then appends any stocked category missing from the
 * catalog so items never disappear when a catalog cache is stale.
 */
export function groupByCategory<T extends { category: Category }>(
  items: readonly T[],
  categories: readonly Pick<CategoryInfo, "key" | "name" | "icon" | "tile">[],
  fallbackLabel: string,
  include: Category | null = null,
): CategoryBucket<T>[] {
  const byKey = new Map<Category, T[]>();
  for (const item of items) {
    const bucket = byKey.get(item.category);
    if (bucket) bucket.push(item);
    else byKey.set(item.category, [item]);
  }
  const result: CategoryBucket<T>[] = [];
  for (const category of categories) {
    const grouped = byKey.get(category.key);
    if (grouped || category.key === include) {
      result.push({
        key: category.key,
        names: category.name,
        icon: category.icon,
        tile: category.tile,
        items: grouped ?? [],
      });
      byKey.delete(category.key);
    }
  }
  const fallbackNames: Names = { de: fallbackLabel, en: fallbackLabel };
  for (const [categoryKey, grouped] of byKey) {
    result.push({
      key: categoryKey,
      names: fallbackNames,
      icon: null,
      tile: "grey",
      items: grouped,
    });
  }
  if (include !== null && !result.some((entry) => entry.key === include)) {
    result.push({
      key: include,
      names: fallbackNames,
      icon: null,
      tile: "grey",
      items: [],
    });
  }
  return result;
}

/** Foods the household has had before that currently have no stock. */
export function outOfStockFoods(
  foods: readonly FoodChoice[],
  stock: readonly Pick<StockItem, "foodId">[],
): FoodChoice[] {
  const inStock = new Set(stock.map((item) => item.foodId));
  return foods.filter((food) => food.addCount > 0 && !inStock.has(food.id));
}

/** The foods this phone asked about last, newest first. Lost storage only loses the chips. */
export function recentSearches(householdId: string): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key(householdId)) ?? "[]");
    return Array.isArray(saved) ? saved.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export function rememberSearch(householdId: string, foodId: string): void {
  const next = [foodId, ...recentSearches(householdId).filter((id) => id !== foodId)];
  try {
    localStorage.setItem(key(householdId), JSON.stringify(next.slice(0, RECENT)));
  } catch {
    return;
  }
}
