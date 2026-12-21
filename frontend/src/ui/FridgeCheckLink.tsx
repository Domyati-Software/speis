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
      className="pressable inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-full border border-green-line/15 bg-brand-soft px-3 text-sm font-extrabold text-brand-ink no-underline pointer-hover:border-green-line"
    >
      <Icon name="fridgeCheck" size={18} />
      {t("check.title")}
      {count > 0 && (
        <span className="-mr-1 ml-0.5 inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full bg-brand px-1.5 text-[13px] text-white tabular-nums">
          {count}
        </span>
      )}
    </Link>
  );
}
