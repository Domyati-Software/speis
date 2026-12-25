import { useSyncExternalStore } from "react";
import { useFoodMap, useMe, useSpeis, useStock } from "../data/queries";
import { skippedLotIds } from "../ui/drift";
import type { IsoDate } from "../ui/model";
import { useOnline } from "../ui/useOnline";
import { type AfterShop, afterShop, answeredLots, type Shop, useShopState } from "./afterShop";

/** Shared deterministic calculation of the active "After your shop" card state for a household. */
export function useAfterShopView(
  householdId: string,
  today: IsoDate,
): {
  me: ReturnType<typeof useMe>["data"];
  household: NonNullable<ReturnType<typeof useMe>["data"]>["households"][number] | undefined;
  activeShop: Shop | null;
  view: AfterShop | null;
  now: Date;
} {
  const online = useOnline();
  const me = useMe().data;
  const household = me?.households.find((h) => h.id === householdId);
  const stock = useStock(householdId).data;
  const foods = useFoodMap(householdId);
  const shop = useShopState(householdId, today);
  const { sync } = useSpeis();
  // Whether an answer stands changes with the outbox, in the same step as the stock.
  useSyncExternalStore(sync.subscribe, sync.entries);
  const activeShop = household?.showAfterShop ? shop : null;
  const now = new Date();
  const view =
    me && household && stock && foods
      ? afterShop({
          shop: activeShop?.bought ?? null,
          answered: answeredLots(activeShop, sync.stands),
          stock,
          foods,
          today,
          now,
          skipped: activeShop ? skippedLotIds(householdId, today) : new Set(),
          remindAt: household.checkRemindAt,
          reachable: online && me.pushDevices > 0 && me.remindersPausedUntil === null,
        })
      : null;
  return { me, household, activeShop, view, now };
}
