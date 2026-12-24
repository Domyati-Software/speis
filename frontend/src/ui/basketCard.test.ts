import { describe, expect, it } from "vitest";
import { waitingInBasket } from "./basketCard";
import type { Member, ShoppingItem, ShoppingTrip } from "./model";

function entry(id: string, checked: boolean): ShoppingItem {
  return {
    id,
    name: id,
    foodId: null,
    variant: null,
    text: id,
    units: 1,
    source: "manual",
    addedBy: null,
    checked,
    claimedBy: null,
  };
}

const trip = (isYou: boolean): ShoppingTrip => ({
  member: { isYou } as Member,
  startedAt: "2026-12-24T10:00:00Z",
});

describe("waitingInBasket", () => {
  const shopping = [entry("Milch", true), entry("Brot", true), entry("Salz", false)];

  it("counts what was ticked off, not what is still to buy", () => {
    expect(waitingInBasket(shopping, [])).toBe(2);
  });

  it("stays on while your own trip is still running, as you may be home by now", () => {
    expect(waitingInBasket(shopping, [trip(true)])).toBe(2);
  });

  it("waits while someone else is at the store and the basket is still filling", () => {
    expect(waitingInBasket(shopping, [trip(true), trip(false)])).toBe(0);
  });
});
