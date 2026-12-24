import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useShopping, useTrips } from "../data/queries";
import { waitingInBasket } from "./basketCard";
import { Icon } from "./Icon";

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
      className="pressable flex min-h-[60px] items-center gap-3 rounded-2xl bg-basket px-4 py-2 text-base font-extrabold text-ink no-underline"
    >
      <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-card text-brand-ink">
        <Icon name="basket" />
      </span>
      <span className="min-w-0 flex-1">
        {t("home.basket", { count })}
        <span className="block text-[13px] text-brand-ink">{t("shopping.unpackNow")}</span>
      </span>
      <Icon name="chevronRight" className="shrink-0 text-ink-2" />
    </Link>
  );
}
