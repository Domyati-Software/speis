import { Link } from "@tanstack/react-router";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useFoodMap, useStock } from "../data/queries";
import { assessStock, countQueue, skippedLotIds } from "./drift";
import { Icon } from "./Icon";
import { useToday } from "./parts";
import { Replay } from "./Replay";

function CheckCount({ count }: { count: number }) {
  return (
    <Replay
      on={count}
      play="pop-in"
      className="-mr-1 ml-0.5 inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full bg-brand px-1.5 text-note text-white tabular-nums"
    >
      {count}
    </Replay>
  );
}

/** How many lots today's check would ask about. 0 while the stock loads or is empty. */
export function useCheckCount(householdId: string): number {
  const stock = useStock(householdId).data;
  const foods = useFoodMap(householdId);
  const today = useToday();
  return useMemo(
    () =>
      stock?.length
        ? countQueue(
            assessStock(stock, foods ?? new Map(), today),
            today,
            "smart",
            skippedLotIds(householdId, today),
          )
        : 0,
    [stock, foods, today, householdId],
  );
}

/**
 * Home's notice that a check is due. It stands above the food, because stock nobody has
 * confirmed makes everything under it less true.
 */
export function FridgeCheckNotice({ householdId, count }: { householdId: string; count: number }) {
  const { t } = useTranslation();
  return (
    <Link
      to="/h/$householdId/check"
      params={{ householdId }}
      aria-label={`${t("check.title")} · ${count}`}
      className="pressable flex min-h-[60px] items-center gap-3 rounded-2xl border border-green-line/20 bg-brand-soft px-4 py-2 text-base font-extrabold text-ink no-underline pointer-hover:border-green-line"
    >
      <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-card text-brand-ink">
        <Icon name="fridgeCheck" />
      </span>
      <span className="min-w-0 flex-1 tabular-nums">
        {t("check.title")}
        <span className="block text-note text-brand-ink">{t("home.checkDue", { count })}</span>
      </span>
      <Icon name="chevronRight" className="shrink-0 text-ink-2" />
    </Link>
  );
}

export function FridgeCheckLink({
  householdId,
  count: precomputedCount,
  place,
}: {
  householdId: string;
  /** Optional precomputed smart-queue count from a screen that already assessed household stock. */
  count?: number;
  /** Check this one place instead: its name, and how many of its lots nobody saw today. */
  place?: { id: string; name: string; count: number };
}) {
  const { t } = useTranslation();
  const stock = useStock(householdId).data;
  const foods = useFoodMap(householdId);
  const today = useToday();
  if (!stock?.length) return null;
  const count =
    place?.count ??
    precomputedCount ??
    countQueue(
      assessStock(stock, foods ?? new Map(), today),
      today,
      "smart",
      skippedLotIds(householdId, today),
    );
  const title = place ? t("check.placeTitle", { place: place.name }) : t("check.title");
  return (
    <Link
      to="/h/$householdId/check"
      params={{ householdId }}
      search={place ? { location: place.id } : {}}
      aria-label={count > 0 ? `${title} · ${count}` : title}
      className="pressable action-secondary action-inline max-w-full"
    >
      <Icon name="fridgeCheck" size={18} className="shrink-0" />
      <span className="truncate max-[15rem]:whitespace-normal">{title}</span>
      {count > 0 && <CheckCount count={count} />}
    </Link>
  );
}
