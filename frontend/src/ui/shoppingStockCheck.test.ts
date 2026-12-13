import { describe, expect, it } from "vitest";
import type { Lot } from "../data/apply";
import { applyAll } from "../data/optimistic";
import type { ApiShoppingEntry } from "../data/speis";
import type { FoodChoice, StockItem } from "./model";
import { matchingStockLots, planShoppingStockCommands, resizeOutcome } from "./shoppingStockCheck";

const food: FoodChoice = {
  id: "milk",
  names: { de: "Milch", en: "Milk" },
  short: { de: "Mi", en: "Mi" },
  icon: null,
  category: "pantry",
  tile: "cream",
  locationKind: "fridge",
  defaultLocationId: null,
  predictedDays: {},
  kindDays: {},
  openedDays: null,
  dateKind: "best_before",
  addCount: 0,
  minQuantity: 1,
  custom: false,
  homemade: false,
  aliases: [],
  variants: [],
  needsVariant: false,
  packSize: null,
};

function lot(day: string, variant: string | null = null, units = 1): StockItem {
  return {
    ...food,
    id: day,
    key: { food_id: food.id, expires_on: day, location_id: "fridge", variant },
    foodId: food.id,
    location: { id: "fridge", kind: "fridge", name: "Fridge" },
    expiresOn: day,
    variant,
    units,
    level: "full",
    openedOn: null,
    needsReview: false,
    estimated: false,
    counted: false,
    addedOn: "2026-12-01",
    addedBy: null,
    confirmedOn: "2026-12-01",
    source: null,
  };
}

const early = lot("2026-12-02", "Oat");
const late = lot("2026-12-04", "Rice", 3);
const opened = { ...lot("2026-12-06", "oat"), openedOn: "2026-12-01" };

it("matches a variety regardless of case, or all varieties, opened first then soonest expiry", () => {
  const stock = [late, early, opened, { ...early, foodId: "coffee" }];
  expect(matchingStockLots(stock, "milk", null)).toEqual([opened, early, late]);
  expect(matchingStockLots(stock, "milk", "OAT")).toEqual([opened, early]);
});

type Decision = Parameters<typeof planShoppingStockCommands>[0];
const request: Decision = {
  food,
  variant: null,
  quantity: 1,
  lots: [early],
  remainingByLotId: { [early.id]: 0 },
  outcomeByLotId: { [early.id]: "eaten" },
  addToList: true,
  nextMinQuantity: 1,
  otherUnits: 0,
};

function shoppingAfter(change: Partial<Decision> = {}, shopping: ApiShoppingEntry[] = []) {
  const decision = { ...request, ...change };
  const lots: Lot[] = decision.lots.map((item) => ({
    ...item.key,
    units: item.units,
    level: item.level,
    date_kind: item.dateKind,
    opened_on: item.openedOn,
    needs_review: false,
    estimated: false,
    added_by: "me",
    added_at: item.addedOn,
    last_confirmed_at: item.confirmedOn,
    last_confirmed_by: "me",
  }));
  return applyAll({ lots, shopping, trips: [] }, planShoppingStockCommands(decision), {
    actor: "me",
    foods: new Map([[food.id, decision.food]]),
    snapshots: new Map(),
  }).shopping;
}

describe("shopping stock decisions", () => {
  it("keeps each lot's outcome separate and confirms only what remains", () => {
    const change: Decision = {
      ...request,
      lots: [early, late, opened],
      remainingByLotId: { [early.id]: 0, [late.id]: 1, [opened.id]: 0 },
      outcomeByLotId: { [early.id]: "discarded", [late.id]: { eaten: 1 } },
    };
    expect(planShoppingStockCommands(change)).toMatchObject([
      { type: "discard", lot: early.key, units: 1 },
      { type: "use_up", lot: late.key, units: 1 },
      { type: "discard", lot: late.key, units: 1 },
      { type: "gone", lot: opened.key, units: 1 },
      { type: "confirm", lot: late.key },
      { type: "shopping_add", quantity: 1 },
    ]);
  });

  it("keeps split counts valid and clears a reason when the user restores the lot", () => {
    expect(resizeOutcome({ eaten: 2 }, 2)).toEqual({ eaten: 1 });
    expect(resizeOutcome({ eaten: 2 }, 1)).toBe("gone");
    expect(resizeOutcome("discarded", 0)).toBe("gone");
  });

  it("counts the automatic replacement toward the requested packs", () => {
    expect(shoppingAfter()).toMatchObject([{ quantity: 1, auto: true }]);
    expect(shoppingAfter({ quantity: 3 })).toMatchObject([{ quantity: 3 }]);
    expect(shoppingAfter({ variant: "Oat" })).toMatchObject([{ quantity: 1, variant: "Oat" }]);
  });

  it("counts other varieties toward the minimum but still buys the requested variety", () => {
    expect(planShoppingStockCommands({ ...request, otherUnits: 2, variant: "Oat" })).toMatchObject([
      { type: "use_up", units: 1 },
      { type: "shopping_add", quantity: 1, variant: "Oat" },
    ]);
  });

  it("tops up in packs only once when raising a minimum with some pieces left", () => {
    expect(
      shoppingAfter({
        food: { ...food, packSize: 6 },
        lots: [late],
        remainingByLotId: { [late.id]: 2 },
        nextMinQuantity: 10,
      }),
    ).toMatchObject([{ quantity: 2 }]);
  });

  it("drops excess automatic packs when the minimum falls", () => {
    expect(shoppingAfter({ food: { ...food, minQuantity: 4 }, nextMinQuantity: 0 })).toMatchObject([
      { quantity: 1 },
    ]);
  });

  it("reopens a checked item because restocking leaves the basket alone", () => {
    const checked = shoppingAfter().map((entry) => ({
      ...entry,
      checked_at: "2026-12-01T10:00:00Z",
    }));
    expect(shoppingAfter({ alreadyListed: { checked: true, units: 1 } }, checked)).toMatchObject([
      { checked_at: null, quantity: 2 },
    ]);
  });

  it("confirms remaining stock and records skipped packs without leaving an automatic entry", () => {
    const skip: Decision = {
      ...request,
      lots: [early, late],
      remainingByLotId: { [early.id]: 0, [late.id]: 1 },
      outcomeByLotId: { [early.id]: "eaten", [late.id]: "eaten" },
      addToList: false,
      nextMinQuantity: 2,
      quantity: 3,
    };
    expect(planShoppingStockCommands(skip)).toMatchObject([
      { type: "use_up", lot: early.key, units: 1 },
      { type: "use_up", lot: late.key, units: 2 },
      { type: "confirm", lot: late.key },
      { type: "set_min_quantity", min_quantity: 2 },
      { type: "shopping_remove" },
      { type: "avoid_duplicate", food_id: "milk", units: 3 },
    ]);
    expect(shoppingAfter(skip)).toEqual([]);
  });

  it("keeps a shared generic row separate from a requested variety without overbuying", () => {
    const prior = shoppingAfter();
    const buy = {
      ...request,
      variant: "Oat",
      nextMinQuantity: 3,
      alreadyListed: { checked: false, units: 1 },
    };
    expect(shoppingAfter(buy, prior)).toMatchObject([
      { quantity: 2 },
      { variant: "Oat", quantity: 1 },
    ]);
  });

  it("preserves an existing generic item when declining a variety", () => {
    const prior = shoppingAfter();
    const skip = {
      ...request,
      variant: "Oat",
      addToList: false,
      nextMinQuantity: 3,
      alreadyListed: { checked: false, units: 1 },
    };
    expect(shoppingAfter(skip, prior)).toEqual(prior);
  });
});
