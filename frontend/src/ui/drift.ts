import { countedUnits, shortfall } from "../data/optimistic";
import {
  addDays,
  daysBetween,
  type FoodChoice,
  type IsoDate,
  type Level,
  type Location,
  type LocationKind,
  resolve,
  type StockItem,
  UNSURE_AFTER_DAYS,
} from "./model";

export type DriftReason =
  | { kind: "opened"; days: number }
  | { kind: "rebought"; on: IsoDate }
  | { kind: "list" }
  | { kind: "estimatedExpiry"; on: IsoDate }
  | { kind: "needsReview" }
  | { kind: "stale"; horizon: number; seenDays: number };

export type DriftAssessment = {
  horizon: number;
  drift: number;
  unsure: boolean;
  eligible: boolean;
  reason: DriftReason;
};

export type CheckScope = "smart" | "unsure" | "all";
export type SmartCheckEntry = { item: StockItem; assessment: DriftAssessment };

export const SMART_CHECK_LIMIT = 10;
export const SKIP_SNOOZE_DAYS = 3;

const LEVEL_FACTOR: Record<Level, number> = { full: 1.0, half: 0.7, low: 0.4 };

const HORIZON_BOUNDS: Record<LocationKind, readonly [number, number]> = {
  fridge: [3, 45],
  pantry: [10, 120],
  other: [10, 120],
  freezer: [30, 240],
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeVariantKey(variant: string | null): string {
  return (variant ?? "").trim().toLocaleLowerCase();
}

function horizonDetails(
  item: StockItem,
  food: FoodChoice | undefined,
  _today: IsoDate,
): { horizon: number; openedTerm: number | null; expiryBinding: boolean } {
  const base =
    resolve(item.predictions[item.location.id])?.days ??
    food?.kindDays[item.location.kind] ??
    UNSURE_AFTER_DAYS;
  const openedTerm =
    item.openedOn !== null ? (item.openedDays ?? Math.max(3, Math.round(base / 2))) : null;
  const toExpiry =
    item.estimated && item.expiresOn !== null
      ? Math.max(1, daysBetween(item.confirmedOn, item.expiresOn) + 2)
      : null;

  let raw = base;
  let expiryBinding = false;
  if (openedTerm !== null && openedTerm < raw) {
    raw = openedTerm;
  }
  if (toExpiry !== null && toExpiry <= raw) {
    raw = toExpiry;
    expiryBinding = true;
  }

  const scaled = item.counted ? raw : raw * LEVEL_FACTOR[item.level];
  const [minDays, maxDays] = HORIZON_BOUNDS[item.location.kind];
  return {
    horizon: clamp(scaled, minDays, maxDays),
    openedTerm,
    expiryBinding,
  };
}

/** Days after which this household's record of `item` is expected to have gone stale. */
export function horizonOf(item: StockItem, food: FoodChoice | undefined, today: IsoDate): number {
  return horizonDetails(item, food, today).horizon;
}

function reboughtOn(item: StockItem, stock: readonly StockItem[]): IsoDate | null {
  const vulnerable =
    item.openedOn !== null || item.level !== "full" || (item.counted && item.units <= 2);
  if (!vulnerable) return null;

  const variantKey = item.needsVariant ? normalizeVariantKey(item.variant) : null;
  let latest: IsoDate | null = null;
  for (const other of stock) {
    if (other.id === item.id || other.foodId !== item.foodId) continue;
    if (variantKey !== null && normalizeVariantKey(other.variant) !== variantKey) continue;
    if (daysBetween(item.addedOn, other.addedOn) < 2) continue;
    if (other.addedOn <= item.confirmedOn) continue;
    if (latest === null || other.addedOn > latest) latest = other.addedOn;
  }
  return latest;
}

function hasListImpact(
  item: StockItem,
  stock: readonly StockItem[],
  food: FoodChoice | undefined,
): boolean {
  if (!food || food.minQuantity <= 0) return false;
  let total = 0;
  for (const lot of stock) {
    if (lot.foodId === item.foodId) total += countedUnits(lot.units, lot.level);
  }
  const without = total - countedUnits(item.units, item.level);
  const pack = food.packSize ?? 1;
  return shortfall(food.minQuantity, pack, without) > shortfall(food.minQuantity, pack, total);
}

/**
 * Pure drift assessment for one lot against the household's stock.
 * Replaces the fixed 21-day cutoff with shelf-life, open state, rebuy, review, and list signals.
 */
export function driftOf(
  item: StockItem,
  stock: readonly StockItem[],
  foodsById: ReadonlyMap<string, FoodChoice>,
  today: IsoDate,
): DriftAssessment {
  const food = foodsById.get(item.foodId);
  const { horizon, openedTerm, expiryBinding } = horizonDetails(item, food, today);
  const seenDays = Math.max(0, daysBetween(item.confirmedOn, today));
  const baseDrift = seenDays / horizon;

  const reboughtDate = reboughtOn(item, stock);
  const listImpact = hasListImpact(item, stock, food);

  const drift =
    baseDrift + (reboughtDate ? 0.5 : 0) + (item.needsReview ? 0.3 : 0) + (listImpact ? 0.25 : 0);
  const unsure = drift >= 1 && seenDays >= 3;
  const eligible = drift >= 0.6 || item.needsReview;

  let reason: DriftReason;
  if (reboughtDate !== null) {
    reason = { kind: "rebought", on: reboughtDate };
  } else if (item.openedOn !== null && openedTerm !== null && seenDays >= openedTerm) {
    reason = { kind: "opened", days: Math.max(0, daysBetween(item.openedOn, today)) };
  } else if (expiryBinding && item.expiresOn !== null) {
    reason = { kind: "estimatedExpiry", on: item.expiresOn };
  } else if (item.needsReview) {
    reason = { kind: "needsReview" };
  } else if (listImpact && baseDrift < 1) {
    reason = { kind: "list" };
  } else {
    reason = { kind: "stale", horizon: Math.round(horizon), seenDays };
  }

  return { horizon, drift, unsure, eligible, reason };
}

function byDriftDesc(a: SmartCheckEntry, b: SmartCheckEntry): number {
  if (b.assessment.drift !== a.assessment.drift) return b.assessment.drift - a.assessment.drift;
  if (a.item.confirmedOn !== b.item.confirmedOn) {
    return a.item.confirmedOn < b.item.confirmedOn ? -1 : 1;
  }
  return a.item.id.localeCompare(b.item.id);
}

function groupByLocations(
  entries: readonly SmartCheckEntry[],
  locations: readonly Location[],
): SmartCheckEntry[] {
  const rank = new Map(locations.map((location, index) => [location.id, index]));
  return [...entries].sort((a, b) => {
    const rankA = rank.get(a.item.location.id) ?? Number.MAX_SAFE_INTEGER;
    const rankB = rank.get(b.item.location.id) ?? Number.MAX_SAFE_INTEGER;
    if (rankA !== rankB) return rankA - rankB;
    return byDriftDesc(a, b);
  });
}

function isFoodMap(
  foods: ReadonlyMap<string, FoodChoice> | readonly FoodChoice[],
): foods is ReadonlyMap<string, FoodChoice> {
  return !Array.isArray(foods);
}

/**
 * Selects and orders lots for a check session.
 * - `all`: every fridge lot, oldest confirmation first.
 * - `unsure`: up to 10 unsure lots across all locations, grouped by location order.
 * - `smart`: up to 10 eligible fridge lots (plus unsure non-freezer lots), excluding today's
 *   sightings, past-date lots, and snoozed lots. Never pads with low-drift filler lots.
 */
export function smartQueue(
  stock: readonly StockItem[],
  foods: ReadonlyMap<string, FoodChoice> | readonly FoodChoice[],
  locations: readonly Location[],
  today: IsoDate,
  scope: CheckScope,
  skippedIds?: ReadonlySet<string>,
): SmartCheckEntry[] {
  const foodsById = isFoodMap(foods) ? foods : new Map(foods.map((food) => [food.id, food]));

  if (scope === "all") {
    return stock
      .filter((item) => item.location.kind === "fridge")
      .sort((a, b) =>
        a.confirmedOn < b.confirmedOn
          ? -1
          : a.confirmedOn > b.confirmedOn
            ? 1
            : a.id.localeCompare(b.id),
      )
      .map((item) => ({ item, assessment: driftOf(item, stock, foodsById, today) }));
  }

  const assessed = stock
    .filter((item) => item.confirmedOn !== today && !skippedIds?.has(item.id))
    .map((item) => ({ item, assessment: driftOf(item, stock, foodsById, today) }));

  if (scope === "unsure") {
    const selected = assessed
      .filter(({ assessment }) => assessment.unsure)
      .sort(byDriftDesc)
      .slice(0, SMART_CHECK_LIMIT);
    return groupByLocations(selected, locations);
  }

  const selected = assessed
    .filter(({ item, assessment }) => {
      if (!assessment.eligible) return false;
      if (item.expiresOn !== null && item.expiresOn < today) return false;
      if (item.location.kind === "fridge") return true;
      return item.location.kind !== "freezer" && assessment.unsure;
    })
    .sort(byDriftDesc)
    .slice(0, SMART_CHECK_LIMIT);

  return groupByLocations(selected, locations);
}

function skipStorageKey(householdId: string): string {
  return `speis.check.skip.${householdId}`;
}

function readActiveSkips(householdId: string, today: IsoDate): Record<string, IsoDate> {
  try {
    const raw = globalThis.localStorage?.getItem(skipStorageKey(householdId));
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const active: Record<string, IsoDate> = {};
    let pruned = false;
    for (const [lotId, until] of Object.entries(parsed)) {
      if (typeof until === "string" && until > today) {
        active[lotId] = until;
      } else {
        pruned = true;
      }
    }
    if (pruned) {
      if (Object.keys(active).length === 0) {
        globalThis.localStorage?.removeItem(skipStorageKey(householdId));
      } else {
        globalThis.localStorage?.setItem(skipStorageKey(householdId), JSON.stringify(active));
      }
    }
    return active;
  } catch {
    return {};
  }
}

/** Locally snoozed lot IDs for `householdId` that have not expired yet. */
export function skippedLotIds(householdId: string, today: IsoDate): Set<string> {
  return new Set(Object.keys(readActiveSkips(householdId, today)));
}

/** Snoozes `lotId` locally for 3 days so a skipped card stays out of the queue without confirming. */
export function snoozeLot(householdId: string, lotId: string, today: IsoDate): void {
  try {
    const active = readActiveSkips(householdId, today);
    active[lotId] = addDays(today, SKIP_SNOOZE_DAYS);
    globalThis.localStorage?.setItem(skipStorageKey(householdId), JSON.stringify(active));
  } catch {
    // Storage may be unavailable in private browsing or restricted contexts.
  }
}
