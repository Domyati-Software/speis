import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useShopping, useTrips } from "../data/queries";
import { Icon } from "./Icon";
import type { ShoppingItem, ShoppingTrip } from "./model";

/**
 * How many entries wait in the basket to be unpacked, as Home offers it. 0 while someone else is
 * at the store: the basket is still filling, and unpacking it now would put food into the stock
 * that is not home yet. Your own trip does not hide it, as you may be home with it still running.
 */
export function waitingInBasket(
  shopping: readonly Pick<ShoppingItem, "checked">[],
  trips: readonly { readonly member: Pick<ShoppingTrip["member"], "isYou"> }[],
): number {
  if (trips.some((trip) => !trip.member.isYou)) return 0;
  return shopping.filter((item) => item.checked).length;
}

/**
 * Home's way to unpack what was ticked off at the store. People open Speis on Home when they
 * are back, and nobody looks for the basket at the end of the shopping tab.
 */
export function BasketCard({ householdId }: { householdId: string }) {
  const { t } = useTranslation();
  const shopping = useShopping(householdId).data;
  const { trips } = useTrips(householdId);
  const count = waitingInBasket(shopping ?? [], trips);
  if (count === 0) return null;
  return (
    <Link
      to="/h/$householdId/add"
      params={{ householdId }}
      search={{ basket: true }}
      className="pressable flex min-h-[60px] items-center gap-3 rounded-2xl border border-line bg-basket px-4 py-2 text-base font-extrabold text-ink no-underline pointer-hover:border-green-line"
    >
      <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-card text-brand-ink">
        <Icon name="basket" />
      </span>
      <span className="min-w-0 flex-1 tabular-nums">
        {t("home.basket", { count })}
        <span className="block text-[13px] text-brand-ink">{t("shopping.unpackNow")}</span>
      </span>
      <Icon name="chevronRight" className="shrink-0 text-ink-2" />
    </Link>
  );
}
