import { afterEach, describe, expect, it } from "vitest";
import { driftOf, horizonOf, skippedLotIds, smartQueue, snoozeLot } from "./drift";
import type { FoodChoice, Location, StockItem } from "./model";

const today = "2026-12-18";

const fridge: Location = { id: "loc-fridge", name: "Kühlschrank", kind: "fridge" };
const pantry: Location = { id: "loc-pantry", name: "Vorrat", kind: "pantry" };
const freezer: Location = { id: "loc-freezer", name: "Gefrierfach", kind: "freezer" };
const locations: readonly Location[] = [fridge, pantry, freezer];

function makeFood(id: string, overrides: Partial<FoodChoice> = {}): FoodChoice {
  return {
    id,
    names: { de: id, en: id },
    aliases: [],
    short: { de: "Xx", en: "Xx" },
    icon: null,
    category: "dairy",
    tile: "cream",
    locationKind: "fridge",
    defaultLocationId: fridge.id,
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
    ...overrides,
  };
}

function makeLot(id: string, foodId: string, overrides: Partial<StockItem> = {}): StockItem {
  const location = overrides.location ?? fridge;
  const expiresOn = overrides.expiresOn === undefined ? "2026-12-28" : overrides.expiresOn;
  const variant = overrides.variant ?? null;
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
    tile: "cream",
    location,
    level: "full",
    units: 1,
    expiresOn,
    dateKind: "best_before",
    openedOn: null,
    needsReview: false,
    estimated: false,
    homemade: false,
    counted: false,
    predictions: {},
    openedDays: null,
    addedOn: "2026-12-10",
    addedBy: null,
    confirmedOn: "2026-12-10",
    source: null,
    ...overrides,
  };
}

function foodMap(...foods: FoodChoice[]): Map<string, FoodChoice> {
  return new Map(foods.map((food) => [food.id, food]));
}

describe("horizonOf & driftOf", () => {
  it("flags opened milk/mozzarella quickly while keeping sealed mustard/mayo calm", () => {
    const milkFood = makeFood("milk", { openedDays: 4 });
    const milk = makeLot("milk-1", "milk", {
      openedOn: "2026-12-10",
      confirmedOn: "2026-12-10",
      level: "half",
      openedDays: 4,
      predictions: {
        [fridge.id]: { fixed: null, learned: null, built_in: 10 },
      },
    });
    const mustardFood = makeFood("mustard");
    const mustard = makeLot("mustard-1", "mustard", {
      confirmedOn: "2026-11-26",
      addedOn: "2026-11-26",
      predictions: {
        [fridge.id]: { fixed: null, learned: null, built_in: 365 },
      },
    });

    const foods = foodMap(milkFood, mustardFood);
    const milkDrift = driftOf(milk, [milk, mustard], foods, today);
    const mustardDrift = driftOf(mustard, [milk, mustard], foods, today);

    // Opened milk: min(10, 4) * 0.7 = 2.8 -> clamped to 3.0; 8 / 3 = 2.67
    expect(milkDrift.horizon).toBe(3);
    expect(milkDrift.unsure).toBe(true);
    expect(milkDrift.eligible).toBe(true);
    expect(milkDrift.reason).toEqual({ kind: "opened", days: 8 });

    // Sealed mustard: 365 -> clamped to 45; 22 / 45 = 0.49
    expect(mustardDrift.horizon).toBe(45);
    expect(mustardDrift.unsure).toBe(false);
    expect(mustardDrift.eligible).toBe(false);
  });

  it("applies rebought boost with 2-day gap and respects needsVariant vs brand variants", () => {
    // 1. Spices (needsVariant: true): buying Cinnamon does NOT boost Paprika spice
    const spiceFood = makeFood("spices", { needsVariant: true });
    const oldPaprika = makeLot("spice-paprika", "spices", {
      needsVariant: true,
      variant: "Paprika",
      openedOn: "2026-12-01",
      addedOn: "2026-12-01",
      confirmedOn: "2026-12-10",
      location: pantry,
    });
    const newCinnamon = makeLot("spice-cinnamon", "spices", {
      needsVariant: true,
      variant: "Zimt",
      addedOn: "2026-12-16",
      confirmedOn: "2026-12-16",
      location: pantry,
    });
    const spiceAssessment = driftOf(
      oldPaprika,
      [oldPaprika, newCinnamon],
      foodMap(spiceFood),
      today,
    );
    expect(spiceAssessment.reason.kind).not.toBe("rebought");

    // Buying Paprika again (case-insensitive) DOES boost old Paprika
    const newPaprika = makeLot("spice-paprika-2", "spices", {
      needsVariant: true,
      variant: "paprika",
      addedOn: "2026-12-16",
      confirmedOn: "2026-12-16",
      location: pantry,
    });
    const matchedSpice = driftOf(oldPaprika, [oldPaprika, newPaprika], foodMap(spiceFood), today);
    expect(matchedSpice.reason).toEqual({ kind: "rebought", on: "2026-12-16" });

    // 2. Mozzarella (needsVariant: false): receipt brand variants STILL match each other
    const mozzFood = makeFood("mozzarella", { needsVariant: false });
    const oldMozz = makeLot("mozz-1", "mozzarella", {
      variant: "Ja! Mozzarella",
      openedOn: "2026-12-10",
      addedOn: "2026-12-10",
      confirmedOn: "2026-12-12",
    });
    const newMozz = makeLot("mozz-2", "mozzarella", {
      variant: "Galbani",
      addedOn: "2026-12-16",
      confirmedOn: "2026-12-16",
    });
    const mozzAssessment = driftOf(oldMozz, [oldMozz, newMozz], foodMap(mozzFood), today);
    expect(mozzAssessment.reason).toEqual({ kind: "rebought", on: "2026-12-16" });

    // 3. Same-day or 1-day gap (< 2 days) does NOT trigger rebought boost
    const nextDayMozz = makeLot("mozz-3", "mozzarella", {
      addedOn: "2026-12-11",
      confirmedOn: "2026-12-11",
    });
    const tooCloseOld = makeLot("mozz-0", "mozzarella", {
      openedOn: "2026-12-10",
      addedOn: "2026-12-10",
      confirmedOn: "2026-12-10",
    });
    const closeAssessment = driftOf(
      tooCloseOld,
      [tooCloseOld, nextDayMozz],
      foodMap(mozzFood),
      today,
    );
    expect(closeAssessment.reason.kind).not.toBe("rebought");

    // 4. Sealed full container never triggers rebought boost
    const sealedOld = makeLot("mozz-sealed", "mozzarella", {
      openedOn: null,
      level: "full",
      addedOn: "2026-12-10",
      confirmedOn: "2026-12-12",
    });
    const sealedAssessment = driftOf(sealedOld, [sealedOld, newMozz], foodMap(mozzFood), today);
    expect(sealedAssessment.reason.kind).not.toBe("rebought");
  });

  it("applies shopping list shortfall boost when losing a lot triggers restocking", () => {
    const eggsFood = makeFood("eggs", { minQuantity: 6, packSize: 6 });
    const eggs = makeLot("eggs-1", "eggs", {
      counted: true,
      units: 6,
      confirmedOn: "2026-12-08", // 10 days ago
      predictions: { [fridge.id]: { fixed: null, learned: null, built_in: 21 } },
    });
    // Without list boost: 10 / 21 = 0.476 (< 0.6)
    // With list boost: 0.476 + 0.25 = 0.726 (eligible, reason: list)
    const assessment = driftOf(eggs, [eggs], foodMap(eggsFood), today);
    expect(assessment.drift).toBeCloseTo(10 / 21 + 0.25, 4);
    expect(assessment.eligible).toBe(true);
    expect(assessment.reason).toEqual({ kind: "list" });

    // With a second pack of 6 eggs, losing one does NOT increase shortfall
    const extraEggs = makeLot("eggs-2", "eggs", {
      counted: true,
      units: 6,
      confirmedOn: "2026-12-18",
    });
    const spareAssessment = driftOf(eggs, [eggs, extraEggs], foodMap(eggsFood), today);
    expect(spareAssessment.drift).toBeCloseTo(10 / 21, 4);
    expect(spareAssessment.eligible).toBe(false);
  });

  it("uses estimated expiry as horizon bound but ignores typed expiry dates", () => {
    const estimatedLot = makeLot("est-1", "berries", {
      confirmedOn: "2026-12-12",
      expiresOn: "2026-12-19",
      estimated: true,
      predictions: { [fridge.id]: { fixed: null, learned: null, built_in: 14 } },
    });
    const typedLot = makeLot("typed-1", "berries", {
      confirmedOn: "2026-12-12",
      expiresOn: "2026-12-19",
      estimated: false,
      predictions: { [fridge.id]: { fixed: null, learned: null, built_in: 14 } },
    });

    // toExpiry = daysBetween(Dec 12, Dec 19) + 2 = 9 < 14
    expect(horizonOf(estimatedLot, undefined, today)).toBe(9);
    expect(horizonOf(typedLot, undefined, today)).toBe(14);
    expect(driftOf(estimatedLot, [estimatedLot], new Map(), today).reason).toEqual({
      kind: "estimatedExpiry",
      on: "2026-12-19",
    });
  });
});

describe("smartQueue", () => {
  it("never pads with low-drift filler lots and excludes today, past-date, freezer, and skipped", () => {
    const fresh = makeLot("fresh", "milk", { confirmedOn: "2026-12-17" });
    const seenToday = makeLot("today", "milk", { confirmedOn: today, needsReview: true });
    const expired = makeLot("expired", "milk", {
      confirmedOn: "2026-12-01",
      expiresOn: "2026-12-15",
    });
    const frozenUnsure = makeLot("frozen", "peas", {
      location: freezer,
      confirmedOn: "2025-01-01",
    });
    const eligible = makeLot("eligible", "yogurt", {
      confirmedOn: "2026-12-01",
      predictions: { [fridge.id]: { fixed: null, learned: null, built_in: 14 } },
    });
    const skipped = makeLot("skipped", "cheese", {
      confirmedOn: "2026-12-01",
      predictions: { [fridge.id]: { fixed: null, learned: null, built_in: 14 } },
    });

    const queue = smartQueue(
      [fresh, seenToday, expired, frozenUnsure, eligible, skipped],
      [],
      locations,
      today,
      "smart",
      new Set(["skipped"]),
    );

    expect(queue.map((entry) => entry.item.id)).toEqual(["eligible"]);
  });

  it("caps smart queue at 10 and groups selected items by location order, drift desc within each", () => {
    const pantryUnsure = makeLot("pantry-1", "oats", {
      location: pantry,
      confirmedOn: "2026-08-01",
      predictions: { [pantry.id]: { fixed: null, learned: null, built_in: 30 } },
    });
    const fridgeLots = Array.from({ length: 12 }, (_, index) =>
      makeLot(`fridge-${index}`, `food-${index}`, {
        location: fridge,
        confirmedOn: `2026-11-${String(10 + index).padStart(2, "0")}`,
        predictions: { [fridge.id]: { fixed: null, learned: null, built_in: 10 } },
      }),
    );

    const queue = smartQueue([pantryUnsure, ...fridgeLots], [], locations, today, "smart");

    expect(queue).toHaveLength(10);
    // Fridge comes before Pantry in `locations` even though pantryUnsure has highest drift
    expect(queue.at(-1)?.item.id).toBe("pantry-1");
    expect(queue.slice(0, 9).every((e) => e.item.location.id === fridge.id)).toBe(true);
    // Within fridge, drift is descending
    for (let i = 1; i < 9; i++) {
      expect(queue[i - 1]?.assessment.drift).toBeGreaterThanOrEqual(
        queue[i]?.assessment.drift ?? 0,
      );
    }
  });
});

describe("3-day skip snooze", () => {
  afterEach(() => {
    globalThis.localStorage?.clear();
  });

  it("snoozes a lot for 3 days per household and prunes expired entries", () => {
    const storage = new Map<string, string>();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
        clear: () => storage.clear(),
      },
    });

    snoozeLot("hh-1", "lot-a", "2026-12-18");

    expect(skippedLotIds("hh-1", "2026-12-18").has("lot-a")).toBe(true);
    expect(skippedLotIds("hh-1", "2026-12-20").has("lot-a")).toBe(true);
    expect(skippedLotIds("hh-2", "2026-12-18").has("lot-a")).toBe(false);
    // On day 3 (Dec 21), snooze expires and gets pruned
    expect(skippedLotIds("hh-1", "2026-12-21").has("lot-a")).toBe(false);
    expect(storage.has("speis.check.skip.hh-1")).toBe(false);
  });
});
