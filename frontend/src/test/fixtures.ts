import type { FoodChoice, Location, StockItem } from "../ui/model";

export const fridge: Location = { id: "fridge", name: "Kühlschrank", kind: "fridge" };

/** A plain catalog food. Pass whatever the test is about. */
export function foodChoice(id: string, more: Partial<FoodChoice> = {}): FoodChoice {
  return {
    id,
    names: { de: id, en: id },
    aliases: [],
    short: { de: "Xx", en: "Xx" },
    icon: null,
    category: "dairy",
    tile: "blue",
    locationKind: "fridge",
    defaultLocationId: null,
    predictions: {},
    kindDays: {},
    openedDays: null,
    dateKind: "best_before",
    addCount: 0,
    minQuantity: 0,
    custom: false,
    homemade: false,
    variants: [],
    needsVariant: false,
    packSize: null,
    ...more,
  };
}

/** One full, unopened lot. Its key and `confirmedAt` follow from the other fields. */
export function stockItem(id: string, foodId: string, more: Partial<StockItem> = {}): StockItem {
  const {
    location = fridge,
    expiresOn = "2026-12-28",
    variant = null,
    confirmedOn = "2026-12-10",
  } = more;
  return {
    id,
    key: { food_id: foodId, location_id: location.id, expires_on: expiresOn, variant },
    foodId,
    names: { de: foodId, en: foodId },
    short: { de: "Xx", en: "Xx" },
    icon: null,
    variant,
    needsVariant: false,
    category: "dairy",
    tile: "blue",
    location,
    level: "full",
    units: 1,
    expiresOn,
    dateKind: "best_before",
    openedOn: null,
    frozenOn: null,
    needsReview: false,
    estimated: false,
    homemade: false,
    counted: false,
    predictions: {},
    openedDays: null,
    addedOn: "2026-12-10",
    addedBy: null,
    confirmedOn,
    confirmedAt: `${confirmedOn}T12:00:00Z`,
    source: null,
    ...more,
  };
}
