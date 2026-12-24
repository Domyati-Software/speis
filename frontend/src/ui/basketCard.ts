import type { ShoppingItem, ShoppingTrip } from "./model";

/**
 * How many entries wait in the basket to be unpacked, as Home offers it. 0 while someone else is
 * at the store: the basket is still filling, and unpacking it now would put food into the stock
 * that is not home yet. Your own trip does not hide it, as you may be home with it still running.
 */
export function waitingInBasket(
  shopping: readonly ShoppingItem[],
  trips: readonly ShoppingTrip[],
): number {
  if (trips.some((trip) => !trip.member.isYou)) return 0;
  return shopping.filter((item) => item.checked).length;
}
