import type { StockItem } from "./model";

type PackStock = Pick<StockItem, "units" | "packSize" | "counted" | "homemade" | "missingBottles">;

/** Pack behavior is independent of food category; category only supplies labels and icons. */
export function tracksWholePacks(item: PackStock): boolean {
  return !item.homemade && !item.counted && (item.packSize ?? 1) > 1;
}

export function individualUnits(item: PackStock): number {
  return tracksWholePacks(item)
    ? item.units * (item.packSize ?? 1) - (item.missingBottles ?? 0)
    : item.units;
}
