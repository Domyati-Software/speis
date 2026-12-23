import { afterEach, describe, expect, it, vi } from "vitest";
import sharedDriftCases from "../../../shared/drift-cases.json";
import {
  assessStock,
  countQueue,
  expectedCountedLeft,
  skippedLotIds,
  smartQueue,
  snoozeLot,
  unsnoozeLot,
} from "./drift";
import type { FoodChoice, Location, LocationKind, StockItem } from "./model";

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
  const confirmedOn = overrides.confirmedOn ?? "2026-12-10";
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
    confirmedOn,
    confirmedAt: `${confirmedOn}T12:00:00Z`,
    source: null,
    ...overrides,
  };
}

function foodMap(...foods: FoodChoice[]): Map<string, FoodChoice> {
  return new Map(foods.map((food) => [food.id, food]));
}

describe("assessStock", () => {
  it("assesses stock in O(N) element reads", () => {
    const n = 100;
    const lots = Array.from({ length: n }, (_, i) =>
      makeLot(`lot-${i}`, `food-${i}`, {
        addedOn: "2026-12-01",
        confirmedOn: "2026-12-01",
        openedOn: "2026-12-02",
        openedDays: 4,
        expiresOn: null,
      }),
    );
    const foods = foodMap(...lots.map((lot) => makeFood(lot.foodId, { minQuantity: 1 })));
    let reads = 0;
    const proxy = new Proxy(lots, {
      get(target, key) {
        if (typeof key === "string" && /^\d+$/.test(key)) reads += 1;
        return Reflect.get(target, key);
      },
    });

    expect(assessStock(proxy, foods, today)).toHaveLength(n);
    // A few passes over the stock are fine. Indexing it again for each lot would read it N times.
    expect(reads).toBeLessThanOrEqual(5 * n);
  });
});

describe("shared/drift-cases.json parity", () => {
  const byKind: Record<LocationKind, Location> = {
    fridge,
    pantry,
    freezer,
    other: { id: "loc-other", name: "Sonstiges", kind: "other" },
  };

  function toTsReason(reason: Record<string, unknown>): Record<string, unknown> {
    if ("seen_days" in reason) {
      const { seen_days, ...rest } = reason;
      return { ...rest, seenDays: seen_days };
    }
    return reason;
  }

  for (const c of sharedDriftCases.cases) {
    it(c.name, () => {
      const caseToday =
        "today" in c && typeof c.today === "string" ? c.today : sharedDriftCases.today;
      const foods = foodMap(
        ...(c.foods ?? []).map((raw) => {
          const f = raw as {
            id: string;
            cadence_days?: number | null;
            pack_size?: number | null;
            variant_pack_sizes?: Record<string, number>;
            min_quantity?: number;
            kind_days?: Partial<Record<LocationKind, number | null>>;
          };
          return makeFood(f.id, {
            cadenceDays: f.cadence_days ?? null,
            packSize: f.pack_size ?? null,
            variantPackSizes: f.variant_pack_sizes,
            minQuantity: f.min_quantity ?? 0,
            kindDays: f.kind_days ?? {},
          });
        }),
      );
      const stock = c.stock.map((raw) => {
        const l = raw as {
          id: string;
          food_id: string;
          location_kind?: LocationKind;
          level?: "full" | "half" | "low";
          units?: number;
          counted?: boolean;
          expires_on?: string | null;
          estimated?: boolean;
          opened_on?: string | null;
          opened_days?: number | null;
          needs_review?: boolean;
          needs_variant?: boolean;
          variant?: string | null;
          added_on: string;
          confirmed_on: string;
          predicted_days?: number | null;
        };
        const location = byKind[l.location_kind ?? "fridge"];
        return makeLot(l.id, l.food_id, {
          location,
          level: l.level ?? "full",
          units: l.units ?? 1,
          counted: l.counted ?? false,
          expiresOn: l.expires_on ?? null,
          estimated: l.estimated ?? false,
          openedOn: l.opened_on ?? null,
          openedDays: l.opened_days ?? null,
          needsReview: l.needs_review ?? false,
          needsVariant: l.needs_variant ?? false,
          variant: l.variant ?? null,
          addedOn: l.added_on,
          confirmedOn: l.confirmed_on,
          predictions:
            l.predicted_days != null
              ? { [location.id]: { fixed: null, learned: null, built_in: l.predicted_days } }
              : {},
        });
      });

      const targetId =
        "target" in c && typeof c.target === "string" ? c.target : (stock[0]?.id ?? "");
      const entries = new Map(
        assessStock(stock, foods, caseToday).map((entry) => [entry.item.id, entry]),
      );
      const entry = entries.get(targetId);
      if (!entry) throw new Error(`missing target ${targetId}`);

      expect(entry.assessment.horizon).toBeCloseTo(c.expected.horizon, 4);
      expect(entry.assessment.seenDays).toBe(c.expected.seen_days);
      expect(entry.assessment.drift).toBeCloseTo(c.expected.drift, 4);
      expect(entry.assessment.unsure).toBe(c.expected.unsure);
      expect(entry.assessment.eligible).toBe(c.expected.eligible);
      expect(entry.assessment.reason).toEqual(toTsReason(c.expected.reason));

      if ("expected_left" in c.expected) {
        expect(expectedCountedLeft(entry.item, foods.get(entry.item.foodId), caseToday)).toBe(
          c.expected.expected_left,
        );
      }
    });
  }
});

describe("smartQueue & countQueue", () => {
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

    const stock = [fresh, seenToday, expired, frozenUnsure, eligible, skipped];
    const queue = smartQueue(stock, foodMap(), locations, today, "smart", new Set(["skipped"]));
    expect(queue.map((entry) => entry.item.id)).toEqual(["eligible"]);

    // Unsure scope excludes snoozed and today's items, matching countQueue
    const assessed = assessStock(stock, foodMap(), today);
    expect(countQueue(assessed, today, "smart", new Set(["skipped"]))).toBe(1);
    expect(countQueue(assessed, today, "unsure", new Set(["skipped", "expired", "frozen"]))).toBe(
      1,
    );
    expect(
      countQueue(assessed, today, "unsure", new Set(["skipped", "expired", "frozen", "eligible"])),
    ).toBe(0);
  });

  it("caps smart queue at 10, picks the highest-drift 10, and groups by location order", () => {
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

    const stock = [pantryUnsure, ...fridgeLots];
    const queue = smartQueue(stock, foodMap(), locations, today, "smart");

    expect(queue).toHaveLength(10);
    // Exact 9 oldest fridge lots (0..8) in descending drift order, then pantry-1
    expect(queue.map((entry) => entry.item.id)).toEqual([
      "fridge-0",
      "fridge-1",
      "fridge-2",
      "fridge-3",
      "fridge-4",
      "fridge-5",
      "fridge-6",
      "fridge-7",
      "fridge-8",
      "pantry-1",
    ]);

    // Full scope is uncapped and includes every fridge lot oldest-first
    const allQueue = smartQueue(stock, foodMap(), locations, today, "all");
    expect(allQueue).toHaveLength(12);
    expect(allQueue.map((entry) => entry.item.id)).toEqual(fridgeLots.map((lot) => lot.id));
    expect(countQueue(assessStock(stock, foodMap(), today), today, "all")).toBe(12);
  });
});

describe("3-day skip snooze", () => {
  const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

  afterEach(() => {
    if (originalDescriptor) {
      Object.defineProperty(globalThis, "localStorage", originalDescriptor);
    } else {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    }
  });

  it("keeps skippedLotIds strictly read-only and prunes expired/malformed entries inside snoozeLot", () => {
    const storage = new Map<string, string>();
    const setItem = vi.fn((key: string, value: string) => storage.set(key, value));
    const removeItem = vi.fn((key: string) => storage.delete(key));
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem,
        removeItem,
        clear: () => storage.clear(),
      },
    });

    snoozeLot("hh-1", "lot-a", "2026-12-18");
    expect(setItem).toHaveBeenCalledTimes(1);

    // Inject a malformed date string alongside the valid snooze
    storage.set(
      "speis.check.skip.hh-1",
      JSON.stringify({ "lot-a": "2026-12-21", "lot-bad": "zzz" }),
    );
    setItem.mockClear();
    removeItem.mockClear();

    expect(skippedLotIds("hh-1", "2026-12-18")).toEqual(new Set(["lot-a"]));
    expect(skippedLotIds("hh-1", "2026-12-20")).toEqual(new Set(["lot-a"]));
    expect(skippedLotIds("hh-2", "2026-12-18")).toEqual(new Set());
    // On day 3 (Dec 21), snooze expires — reading must NOT mutate localStorage
    expect(skippedLotIds("hh-1", "2026-12-21")).toEqual(new Set());
    expect(setItem).not.toHaveBeenCalled();
    expect(removeItem).not.toHaveBeenCalled();

    // Next snoozeLot prunes the expired and malformed entries on write
    const changeB = snoozeLot("hh-1", "lot-b", "2026-12-21");
    expect(changeB).toEqual({ lotId: "lot-b", previous: null, written: "2026-12-24" });
    expect(JSON.parse(storage.get("speis.check.skip.hh-1") ?? "{}")).toEqual({
      "lot-b": "2026-12-24",
    });
  });

  it("reverses snooze writes safely across fresh, active prior, expired prior, newer write, and failed write", () => {
    const storage = new Map<string, string>();
    let failWrite = false;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          if (failWrite) throw new Error("quota");
          storage.set(key, value);
        },
        removeItem: (key: string) => storage.delete(key),
        clear: () => storage.clear(),
      },
    });
    const key = "speis.check.skip.hh-1";

    // 1. Fresh write & reversal deletes the storage key cleanly.
    const fresh = snoozeLot("hh-1", "lot-a", "2026-12-20");
    expect(fresh).toEqual({ lotId: "lot-a", previous: null, written: "2026-12-23" });
    unsnoozeLot("hh-1", fresh, "2026-12-20");
    expect(storage.has(key)).toBe(false);

    // 2. Same-day unchanged write returns null and unsnoozeLot(null) is a no-op.
    const first = snoozeLot("hh-1", "lot-a", "2026-12-20");
    expect(snoozeLot("hh-1", "lot-a", "2026-12-20")).toBeNull();
    unsnoozeLot("hh-1", null, "2026-12-20");
    expect(JSON.parse(storage.get(key) ?? "{}")).toEqual({ "lot-a": "2026-12-23" });

    // 3. Active prior snooze is restored on reversal while keeping other lots intact.
    const second = snoozeLot("hh-1", "lot-a", "2026-12-21");
    expect(second).toEqual({ lotId: "lot-a", previous: "2026-12-23", written: "2026-12-24" });
    snoozeLot("hh-1", "lot-b", "2026-12-21");
    unsnoozeLot("hh-1", second, "2026-12-21");
    expect(JSON.parse(storage.get(key) ?? "{}")).toEqual({
      "lot-a": "2026-12-23",
      "lot-b": "2026-12-24",
    });

    // 4. Reversing when the prior snooze has expired deletes lot-a instead of restoring an expired date.
    const third = snoozeLot("hh-1", "lot-a", "2026-12-21");
    unsnoozeLot("hh-1", third, "2026-12-23");
    expect(JSON.parse(storage.get(key) ?? "{}")).toEqual({ "lot-b": "2026-12-24" });

    // 5. Reversing an older change must NOT clobber a newer write for the same lot.
    const older = snoozeLot("hh-1", "lot-a", "2026-12-20");
    const newer = snoozeLot("hh-1", "lot-a", "2026-12-21");
    expect(newer?.written).toBe("2026-12-24");
    unsnoozeLot("hh-1", older, "2026-12-21");
    expect(JSON.parse(storage.get(key) ?? "{}")).toEqual({
      "lot-a": "2026-12-24",
      "lot-b": "2026-12-24",
    });
    expect(first).toEqual({ lotId: "lot-a", previous: null, written: "2026-12-23" });

    // 6. A failed write returns null and reversing it never deletes an existing prior snooze.
    failWrite = true;
    const failed = snoozeLot("hh-1", "lot-a", "2026-12-22");
    failWrite = false;
    expect(failed).toBeNull();
    unsnoozeLot("hh-1", failed, "2026-12-22");
    expect(JSON.parse(storage.get(key) ?? "{}")).toEqual({
      "lot-a": "2026-12-24",
      "lot-b": "2026-12-24",
    });
  });
});
