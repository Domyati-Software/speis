import { type FoodChoice, type Location, predictionAt } from "./model";

type Wasted = { tip: "opened" | "days"; days: number; early_location_id?: string | null };

export type ShelfLifeFix = { food: FoodChoice; location: Location; days: number };

/**
 * A shorter shelf life for a food the household keeps throwing away before its date: one day less
 * than it usually lasted, in the place most of it was kept. Null when the food was mostly thrown
 * away on or after its date, when the household fixed the days itself, and when the food's
 * shelf life there is that short already.
 */
export function shorterShelfLife(
  wasted: Wasted,
  food: FoodChoice | undefined,
  locations: readonly Location[],
): ShelfLifeFix | null {
  const location = locations.find((l) => l.id === wasted.early_location_id);
  if (wasted.tip !== "days" || !food || !location) return null;
  const days = wasted.days - 1;
  const now = predictionAt(food, location);
  if (days < 1 || now?.source === "fixed" || (now && now.days <= days)) return null;
  return { food, location, days };
}
