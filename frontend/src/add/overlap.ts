import { type LotKey, lotId } from "../data/apply";
import { isVulnerable, lotHorizon, sameVariety } from "../ui/drift";
import {
  daysBetween,
  type FoodChoice,
  type IsoDate,
  type Level,
  type StockItem,
} from "../ui/model";

/** A lot added this recently is the same shop, not the one a new purchase replaces. */
export const REPLACED_AFTER_DAYS = 2;
/** Food that keeps longer than this is stocked up on, so buying more says nothing about it. */
export const PERISHABLE_DAYS = 21;

/** Questions under one unpack or receipt. The fridge check asks about the rest. */
export const MAX_QUESTIONS = 3;

/** A purchase that is in the stock: `id` names its row, `lot` the lot it went into. */
export type Bought = { id: string; lot: LotKey };

/**
 * Whether buying `bought` probably replaced `lot`: an older lot of the same food that was opened,
 * not full or down to its last pieces, keeps a few weeks at most, and that nobody saw today.
 * Never the lot the purchase went into: a merged lot has no line between its old and new units.
 */
export function replaces(
  lot: StockItem,
  bought: LotKey,
  food: FoodChoice | undefined,
  today: IsoDate,
): boolean {
  return (
    lot.foodId === bought.food_id &&
    lotId(lot.key) !== lotId(bought) &&
    sameVariety(lot, bought.variant ?? null) &&
    isVulnerable(lot) &&
    lot.confirmedOn < today &&
    daysBetween(lot.addedOn, today) >= REPLACED_AFTER_DAYS &&
    lotHorizon(lot, food) <= PERISHABLE_DAYS
  );
}

const EMPTIEST_FIRST: Record<Level, number> = { low: 0, half: 1, full: 2 };

/** The opened one first, then the emptiest, then the oldest. */
function likelierGone(a: StockItem, b: StockItem): number {
  if ((a.openedOn === null) !== (b.openedOn === null)) return a.openedOn === null ? 1 : -1;
  if (a.level !== b.level) return EMPTIEST_FIRST[a.level] - EMPTIEST_FIRST[b.level];
  if (a.addedOn !== b.addedOn) return a.addedOn < b.addedOn ? -1 : 1;
  return a.id.localeCompare(b.id);
}

/** The purchases of an unpack that reached the stock, the newest first. */
export function boughtRows(
  entries: readonly { id: string; undone: boolean; staged?: boolean; lot: LotKey }[],
): Bought[] {
  return entries
    .filter((entry) => !entry.undone && !entry.staged)
    .map(({ id, lot }) => ({ id, lot }))
    .reverse();
}

/**
 * The older lot to ask about for each purchase, by the purchase's `id`. A purchase asks about one
 * lot and a lot is asked about once, for the first purchase in `bought` that replaces it. No more
 * than `limit` in all: the fridge check asks about the rest.
 */
export function replacedLots(
  stock: readonly StockItem[],
  bought: readonly Bought[],
  foods: ReadonlyMap<string, FoodChoice>,
  today: IsoDate,
  limit = Number.POSITIVE_INFINITY,
): Map<string, StockItem> {
  const asked = new Set<string>();
  const found = new Map<string, StockItem>();
  for (const { id, lot } of bought) {
    if (found.size >= limit) break;
    const food = foods.get(lot.food_id);
    const [first] = stock
      .filter((old) => !asked.has(old.id) && replaces(old, lot, food, today))
      .sort(likelierGone);
    if (!first) continue;
    asked.add(first.id);
    found.set(id, first);
  }
  return found;
}
