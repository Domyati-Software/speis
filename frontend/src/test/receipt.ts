import { type ReceiptEvent, type ReceiptReview, receipt, receiptReview } from "../add/receipt";
import type { FoodChoice, Location, ReceiptItem } from "../ui/model";
import { foodChoice } from "./fixtures";
export const locations: [Location, Location] = [
  { id: "fridge", name: "Kühlschrank", kind: "fridge" },
  { id: "pantry", name: "Vorrat", kind: "pantry" },
];

export function food(id: string, locationKind: FoodChoice["locationKind"] = "fridge"): FoodChoice {
  return foodChoice(id, {
    locationKind,
    predictions: { fridge: { fixed: null, learned: null, built_in: 7 } },
  });
}

export const milk = food("milk");
export const cream = food("cream");
export const water = food("water", "pantry");

export function context() {
  let counter = 0;
  return {
    locations,
    today: "2026-12-04",
    newId: () => `cmd-${++counter}`,
    now: () => "2026-12-04T18:00:00+01:00",
  };
}

export function review(items: ReceiptItem[], events: ReceiptEvent[] = []): ReceiptReview {
  const ctx = context();
  const start = receiptReview(
    { items, incomplete: null, store: "rewe", captureId: null, waitingId: null },
    ctx,
  );
  return events.reduce((state, event) => receipt(state, event, ctx), start);
}

export const milkLine: ReceiptItem = {
  text: "H-MILCH",
  name: "H-MILCH",
  units: 2,
  offered: { kind: "known", foodId: milk.id, variant: "H-MILCH", units: 2 },
  match: { kind: "known", food: milk, variant: "H-MILCH" },
};
export const creamLine: ReceiptItem = {
  text: "SAHNE",
  name: "SAHNE",
  units: 1,
  offered: { kind: "suggested", foodId: cream.id, variant: null, units: 1 },
  match: { kind: "suggested", food: cream, variant: null },
};
export const waterLine: ReceiptItem = {
  text: "NATURELLE",
  name: "NATURELLE",
  units: 2,
  offered: { kind: "unknown", foodId: null, variant: null, units: 2 },
  match: { kind: "unknown" },
};
export const bagLine: ReceiptItem = {
  text: "TRAGETASCHE",
  name: "TRAGETASCHE",
  units: 1,
  offered: { kind: "not_food", foodId: null, variant: null, units: 1 },
  match: { kind: "not_food" },
};
