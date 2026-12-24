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
} from "./model";

export type DriftReason =
  | { kind: "opened"; days: number }
  | { kind: "rebought"; on: IsoDate }
  | { kind: "list" }
  | { kind: "estimatedExpiry"; on: IsoDate }
  | { kind: "needsReview" }
  | { kind: "pace"; usual: number; seenDays: number }
  | { kind: "stale"; horizon: number; seenDays: number };

export type DriftAssessment = {
  horizon: number;
  seenDays: number;
  drift: number;
  unsure: boolean;
  eligible: boolean;
  reason: DriftReason;
};

export type CheckScope = "smart" | "unsure" | "all" | { kind: "place"; locationId: string };
export type SmartCheckEntry = { item: StockItem; assessment: DriftAssessment };

/** Precomputed household stock facts so assessing every lot takes O(N) instead of O(N²). */
export type DriftIndex = {
  countedByFood: ReadonlyMap<string, number>;
  newestAddedByFood: ReadonlyMap<string, IsoDate>;
  newestAddedByVariant: ReadonlyMap<string, IsoDate>;
};

export const SMART_CHECK_LIMIT = 10;
export const SKIP_SNOOZE_DAYS = 3;
/** A lot added this recently is the same shop, not an older one a new purchase replaces. */
export const REBUY_MIN_GAP_DAYS = 2;

const DEFAULT_HORIZON_DAYS = 21;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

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

function variantGroupKey(foodId: string, variant: string | null): string {
  return `${foodId}\0${normalizeVariantKey(variant)}`;
}

/** Effective pack size for a counted lot: variant pack, then food pack, then lot units. */
export function countedPackSize(item: StockItem, food: FoodChoice | undefined): number {
  const variantPack = item.variant !== null ? food?.variantPackSizes?.[item.variant] : undefined;
  if (variantPack && variantPack > 0) return variantPack;
  if (food?.packSize && food.packSize > 0) return food.packSize;
  if (item.packSize && item.packSize > 0) return item.packSize;
  return item.units;
}

/** Expected daily consumption rate for a counted lot with learned household cadence. */
export function countedRatePerDay(item: StockItem, food: FoodChoice | undefined): number | null {
  const cadenceDays = food?.cadenceDays ?? null;
  if (!item.counted || cadenceDays === null || cadenceDays <= 0) return null;
  const pack = countedPackSize(item, food);
  return pack > 0 ? pack / cadenceDays : null;
}

/** Expected pieces remaining for a counted lot with learned household cadence. */
export function expectedCountedLeft(
  item: StockItem,
  food: FoodChoice | undefined,
  today: IsoDate,
): number | null {
  const rate = countedRatePerDay(item, food);
  if (rate === null) return null;
  const seenDays = Math.max(0, daysBetween(item.confirmedOn, today));
  return Math.max(0, Math.round(item.units - rate * seenDays));
}

function horizonDetails(
  item: StockItem,
  food: FoodChoice | undefined,
): {
  horizon: number;
  openedTerm: number | null;
  expiryBinding: boolean;
  cadenceBinding: boolean;
} {
  const cadenceDays = food?.cadenceDays ?? null;
  let base: number;
  let cadenceDriven = false;
  if (cadenceDays !== null && cadenceDays > 0) {
    if (item.counted) {
      const rate = countedRatePerDay(item, food) ?? item.units / cadenceDays;
      base = item.units / rate;
    } else {
      base = Math.min(3 * cadenceDays, cadenceDays * (1 + 0.5 * Math.max(0, item.units - 1)));
    }
    cadenceDriven = true;
  } else {
    base =
      resolve(item.predictions[item.location.id])?.days ??
      food?.kindDays[item.location.kind] ??
      DEFAULT_HORIZON_DAYS;
  }

  const openedTerm =
    item.openedOn !== null ? (item.openedDays ?? Math.max(3, Math.round(base / 2))) : null;
  const toExpiry =
    item.estimated && item.expiresOn !== null
      ? Math.max(1, daysBetween(item.confirmedOn, item.expiresOn) + 2)
      : null;

  let raw = base;
  let openedBinding = false;
  let expiryBinding = false;
  if (openedTerm !== null && openedTerm < raw) {
    raw = openedTerm;
    openedBinding = true;
  }
  if (toExpiry !== null && toExpiry <= raw) {
    raw = toExpiry;
    expiryBinding = true;
    openedBinding = false;
  }

  const cadenceBinding = cadenceDriven && !openedBinding && !expiryBinding;
  const scaled = item.counted ? raw : raw * LEVEL_FACTOR[item.level];
  const [minDays, maxDays] = HORIZON_BOUNDS[item.location.kind];
  return {
    horizon: clamp(scaled, minDays, maxDays),
    openedTerm,
    expiryBinding,
    cadenceBinding,
  };
}

/** Precomputes per-food counted unit totals and newest addition dates in a single O(N) pass. */
export function buildDriftIndex(stock: readonly StockItem[]): DriftIndex {
  const countedByFood = new Map<string, number>();
  const newestAddedByFood = new Map<string, IsoDate>();
  const newestAddedByVariant = new Map<string, IsoDate>();

  for (const lot of stock) {
    countedByFood.set(
      lot.foodId,
      (countedByFood.get(lot.foodId) ?? 0) + countedUnits(lot.units, lot.level),
    );
    const prevFood = newestAddedByFood.get(lot.foodId);
    if (!prevFood || lot.addedOn > prevFood) {
      newestAddedByFood.set(lot.foodId, lot.addedOn);
    }
    const vKey = variantGroupKey(lot.foodId, lot.variant);
    const prevVariant = newestAddedByVariant.get(vKey);
    if (!prevVariant || lot.addedOn > prevVariant) {
      newestAddedByVariant.set(vKey, lot.addedOn);
    }
  }

  return { countedByFood, newestAddedByFood, newestAddedByVariant };
}

/** A newer purchase puts this lot in doubt: it is opened, not full, or down to its last pieces. */
export function isVulnerable(item: StockItem): boolean {
  return item.openedOn !== null || item.level !== "full" || (item.counted && item.units <= 2);
}

/** A purchase of `variant` is more of this lot: only a food that goes by its variety tells them apart. */
export function sameVariety(item: StockItem, variant: string | null): boolean {
  return !item.needsVariant || normalizeVariantKey(item.variant) === normalizeVariantKey(variant);
}

/** Days this lot is expected to stay as it was last seen. */
export function lotHorizon(item: StockItem, food: FoodChoice | undefined): number {
  return horizonDetails(item, food).horizon;
}

function reboughtOn(item: StockItem, index: DriftIndex): IsoDate | null {
  if (!isVulnerable(item)) return null;

  const latest = item.needsVariant
    ? index.newestAddedByVariant.get(variantGroupKey(item.foodId, item.variant))
    : index.newestAddedByFood.get(item.foodId);
  if (!latest) return null;
  if (latest <= item.confirmedOn) return null;
  if (daysBetween(item.addedOn, latest) < REBUY_MIN_GAP_DAYS) return null;
  return latest;
}

function hasListImpact(item: StockItem, index: DriftIndex, food: FoodChoice | undefined): boolean {
  if (!food || food.minQuantity <= 0) return false;
  const total = index.countedByFood.get(item.foodId) ?? 0;
  const without = total - countedUnits(item.units, item.level);
  const pack = food.packSize ?? 1;
  return shortfall(food.minQuantity, pack, without) > shortfall(food.minQuantity, pack, total);
}

/** O(1) drift assessment for one lot against a precomputed household `DriftIndex`. */
export function assessLot(
  item: StockItem,
  index: DriftIndex,
  food: FoodChoice | undefined,
  today: IsoDate,
): DriftAssessment {
  const { horizon, openedTerm, expiryBinding, cadenceBinding } = horizonDetails(item, food);
  const seenDays = Math.max(0, daysBetween(item.confirmedOn, today));
  const baseDrift = seenDays / horizon;

  const reboughtDate = reboughtOn(item, index);
  const listImpact = hasListImpact(item, index, food);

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
  } else if (cadenceBinding) {
    reason = { kind: "pace", usual: Math.round(horizon), seenDays };
  } else {
    reason = { kind: "stale", horizon: Math.round(horizon), seenDays };
  }

  return { horizon, seenDays, drift, unsure, eligible, reason };
}

/** Assesses every lot in `stock` in O(N) time by indexing stock facts once. */
export function assessStock(
  stock: readonly StockItem[],
  foodsById: ReadonlyMap<string, FoodChoice>,
  today: IsoDate,
): SmartCheckEntry[] {
  const index = buildDriftIndex(stock);
  return stock.map((item) => ({
    item,
    assessment: assessLot(item, index, foodsById.get(item.foodId), today),
  }));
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

function byLongestUnseen(a: SmartCheckEntry, b: SmartCheckEntry): number {
  if (a.item.confirmedOn !== b.item.confirmedOn) {
    return a.item.confirmedOn < b.item.confirmedOn ? -1 : 1;
  }
  return a.item.id.localeCompare(b.item.id);
}

function isActionableForScope(
  entry: SmartCheckEntry,
  today: IsoDate,
  scope: CheckScope,
  skippedIds?: ReadonlySet<string>,
): boolean {
  const { item, assessment } = entry;
  if (scope === "all") return item.location.kind === "fridge";
  if (item.confirmedOn === today || skippedIds?.has(item.id)) return false;
  if (typeof scope === "object") return item.location.id === scope.locationId;
  if (scope === "unsure") return assessment.unsure;
  if (!assessment.eligible) return false;
  if (item.expiresOn !== null && item.expiresOn < today) return false;
  if (item.location.kind === "fridge") return true;
  return item.location.kind !== "freezer" && assessment.unsure;
}

/** Counts actionable entries for `scope` from already-assessed stock without sorting. */
export function countQueue(
  entries: readonly SmartCheckEntry[],
  today: IsoDate,
  scope: CheckScope,
  skippedIds?: ReadonlySet<string>,
): number {
  const capped = scope === "smart" || scope === "unsure";
  let count = 0;
  for (const entry of entries) {
    if (!isActionableForScope(entry, today, scope, skippedIds)) continue;
    count += 1;
    if (capped && count >= SMART_CHECK_LIMIT) return SMART_CHECK_LIMIT;
  }
  return count;
}

/** Selects and orders check entries from already-assessed stock. */
export function selectQueue(
  entries: readonly SmartCheckEntry[],
  locations: readonly Location[],
  today: IsoDate,
  scope: CheckScope,
  skippedIds?: ReadonlySet<string>,
): SmartCheckEntry[] {
  if (scope === "all" || typeof scope === "object") {
    return entries
      .filter((entry) => isActionableForScope(entry, today, scope, skippedIds))
      .sort(byLongestUnseen);
  }

  const selected = entries
    .filter((entry) => isActionableForScope(entry, today, scope, skippedIds))
    .sort(byDriftDesc)
    .slice(0, SMART_CHECK_LIMIT);

  return groupByLocations(selected, locations);
}

/**
 * Selects and orders lots for a check session.
 * - `all`: every fridge lot, oldest confirmation first.
 * - `unsure`: up to 10 unsure lots across all locations, grouped by location order.
 * - `smart`: up to 10 eligible fridge lots (plus unsure non-freezer lots), excluding today's
 *   sightings, past-date lots, and snoozed lots. Never pads with low-drift filler lots.
 * - `{ kind: "place", locationId }`: every lot in that place that nobody saw today and nobody
 *   snoozed, the longest unseen first. Stopping halfway loses nothing: the next run starts with
 *   the rest.
 */
export function smartQueue(
  stock: readonly StockItem[],
  foodsById: ReadonlyMap<string, FoodChoice>,
  locations: readonly Location[],
  today: IsoDate,
  scope: CheckScope,
  skippedIds?: ReadonlySet<string>,
): SmartCheckEntry[] {
  return selectQueue(assessStock(stock, foodsById, today), locations, today, scope, skippedIds);
}

function skipStorageKey(householdId: string): string {
  return `speis.check.skip.${householdId}`;
}

/** Strictly read-only: filters expired or malformed entries without writing to storage. */
function readActiveSkips(householdId: string, today: IsoDate): Record<string, IsoDate> {
  try {
    const raw = globalThis.localStorage?.getItem(skipStorageKey(householdId));
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const active: Record<string, IsoDate> = {};
    for (const [lotId, until] of Object.entries(parsed)) {
      if (typeof until === "string" && ISO_DATE_RE.test(until) && until > today) {
        active[lotId] = until;
      }
    }
    return active;
  } catch {
    return {};
  }
}

/** Locally snoozed lot IDs for `householdId` that have not expired yet. Read-only. */
export function skippedLotIds(householdId: string, today: IsoDate): Set<string> {
  return new Set(Object.keys(readActiveSkips(householdId, today)));
}

export type SnoozeChange = {
  lotId: string;
  previous: IsoDate | null;
  written: IsoDate;
};

/**
 * Snoozes `lotId` locally for 3 days, prunes expired entries on write, and returns a reversible
 * change record only when the write actually succeeds and changes the lot's stored date.
 */
export function snoozeLot(householdId: string, lotId: string, today: IsoDate): SnoozeChange | null {
  try {
    const storage = globalThis.localStorage;
    if (!storage) return null;
    const active = readActiveSkips(householdId, today);
    const previous = active[lotId] ?? null;
    const written = addDays(today, SKIP_SNOOZE_DAYS);
    active[lotId] = written;
    storage.setItem(skipStorageKey(householdId), JSON.stringify(active));
    if (previous === written) return null;
    return { lotId, previous, written };
  } catch {
    // Storage may be unavailable in private browsing or restricted contexts.
    return null;
  }
}

/**
 * Reverses a specific skip snooze write only while the stored date still matches `change.written`,
 * restoring an unexpired `change.previous` or removing the entry without clobbering newer writes.
 */
export function unsnoozeLot(
  householdId: string,
  change: SnoozeChange | null,
  today: IsoDate,
): void {
  if (!change) return;
  try {
    const storage = globalThis.localStorage;
    if (!storage) return;
    const active = readActiveSkips(householdId, today);
    if (active[change.lotId] !== change.written) return;
    if (change.previous && ISO_DATE_RE.test(change.previous) && change.previous > today) {
      active[change.lotId] = change.previous;
    } else {
      delete active[change.lotId];
    }
    if (Object.keys(active).length === 0) {
      storage.removeItem(skipStorageKey(householdId));
    } else {
      storage.setItem(skipStorageKey(householdId), JSON.stringify(active));
    }
  } catch {
    // Storage may be unavailable in private browsing or restricted contexts.
  }
}
