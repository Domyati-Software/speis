import { type FoodChoice, isLiquid, type StockItem } from "./model";

type PackStock = Pick<StockItem, "units" | "packSize" | "counted" | "homemade" | "missingBottles">;
type PackFood = Pick<
  FoodChoice,
  "key" | "homemade" | "packSize" | "defaultPackSize" | "variantPackSizes"
>;

/** Built-in foods commonly bought in multi-packs even before a household saves a pack size. */
const BULK_PACK_FOOD_KEYS: ReadonlySet<string> = new Set(["water"]);

function isKnownBulkPackKey(key: string | null | undefined): boolean {
  return key != null && BULK_PACK_FOOD_KEYS.has(key);
}

/**
 * Whether a food has a known bulk pack (configured/catalog pack size > 1, per-variant pack sizes,
 * or an explicit bulk-pack catalog food such as water). Normal single-container products return
 * false so bulk-pack toggles do not become the default.
 */
export function hasKnownBulkPack(food: PackFood): boolean {
  if (food.homemade) return false;
  if ((food.packSize ?? 0) > 1 || (food.defaultPackSize ?? 0) > 1) return true;
  if (Object.values(food.variantPackSizes ?? {}).some((size) => size > 1)) return true;
  return isKnownBulkPackKey(food.key);
}

/** Whether a lot's quantity sheet should expose the pieces-per-pack editor. */
export function canEditLotPackSize(
  item: Pick<StockItem, "homemade" | "packSize" | "foodKey">,
): boolean {
  return !item.homemade && ((item.packSize ?? 0) > 1 || isKnownBulkPackKey(item.foodKey));
}

/** Pack behavior is independent of food category; category only supplies labels and icons. */
export function tracksWholePacks(item: PackStock): boolean {
  return !item.homemade && !item.counted && (item.packSize ?? 1) > 1;
}

/** Display label for a lot tracking whole packs, e.g. "2 × 6", "1 + 5/6", or "5/6". */
export function wholePackLabel(
  item: Pick<StockItem, "units" | "packSize" | "missingBottles">,
): string {
  const size = item.packSize ?? 1;
  const missing = item.missingBottles ?? 0;
  if (!missing) return `${item.units} × ${size}`;
  const fullPacks = item.units - 1;
  return `${fullPacks > 0 ? `${fullPacks} + ` : ""}${size - missing}/${size}`;
}

/** Icon for the primary consume action (eaten / drunk): pack icons only in whole-pack mode. */
export function consumeIcon(
  item: PackStock & Pick<StockItem, "category">,
): "drink" | "drinkPack" | "utensils" | "pack" {
  const wholePack = tracksWholePacks(item);
  if (isLiquid(item)) return wholePack ? "drinkPack" : "drink";
  return wholePack ? "pack" : "utensils";
}

export function individualUnits(item: PackStock): number {
  return tracksWholePacks(item)
    ? item.units * (item.packSize ?? 1) - (item.missingBottles ?? 0)
    : item.units;
}
