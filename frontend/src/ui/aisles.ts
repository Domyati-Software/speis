import type { ShoppingItem } from "./model";

export function readOrder(home: string): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(`speis.aisles.${home}`) ?? "[]");
    return Array.isArray(value) ? value.filter((key) => typeof key === "string") : [];
  } catch {
    return [];
  }
}

export function saveOrder(home: string, order: string[]) {
  try {
    localStorage.setItem(`speis.aisles.${home}`, JSON.stringify(order));
  } catch {
    /* Keep the in-memory preference when storage is disabled. */
  }
}

export function orderedKeys(catalog: string[], saved: string[]) {
  const valid = new Set(catalog);
  return [...new Set([...saved.filter((key) => valid.has(key)), ...catalog])];
}

export function aisles(
  items: ShoppingItem[],
  foods: ReadonlyMap<string, { category: string }> | undefined,
  order: string[],
) {
  const groups = new Map(order.map((key) => [key, [] as ShoppingItem[]]));
  const other: ShoppingItem[] = [];
  for (const item of items) {
    if (item.checked) continue;
    const category = item.foodId && foods?.get(item.foodId)?.category;
    ((category && groups.get(category)) || other).push(item);
  }
  if (other.length) groups.set("", other);
  return [...groups].filter(([, rows]) => rows.length);
}
