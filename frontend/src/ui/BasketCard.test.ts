import { describe, expect, it } from "vitest";
import { waitingInBasket } from "./BasketCard";

const trip = (isYou: boolean) => ({ member: { isYou } });

describe("waitingInBasket", () => {
  const shopping = [{ checked: true }, { checked: true }, { checked: false }];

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
