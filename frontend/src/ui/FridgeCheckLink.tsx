import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useFoodMap, useStock } from "../data/queries";
import { assessStock, countQueue, skippedLotIds } from "./drift";
import { Icon } from "./Icon";
import { useToday } from "./parts";

export function FridgeCheckLink({
  householdId,
  count: precomputedCount,
}: {
  householdId: string;
  /** Optional precomputed smart-queue count from a screen that already assessed household stock. */
  count?: number;
}) {
  const { t } = useTranslation();
  const stock = useStock(householdId).data;
  const foods = useFoodMap(householdId);
  const today = useToday();
  if (!stock?.length) return null;
  const count =
    precomputedCount ??
    countQueue(
      assessStock(stock, foods ?? new Map(), today),
      today,
      "smart",
      skippedLotIds(householdId, today),
    );
  return (
    <Link
      to="/h/$householdId/check"
      params={{ householdId }}
      aria-label={count > 0 ? `${t("check.title")} · ${count}` : t("check.title")}
      className="pressable action-secondary action-inline max-w-full"
    >
      <Icon name="fridgeCheck" size={18} />
      {t("check.title")}
      {count > 0 && (
        <span className="-mr-1 ml-0.5 inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full bg-brand px-1.5 text-note text-white tabular-nums">
          {count}
        </span>
      )}
    </Link>
  );
}
