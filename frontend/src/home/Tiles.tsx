import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import { formatMoney, formatMonthName } from "../ui/impactFormat";
import type { Location } from "../ui/model";
import { useLanguage, useToday } from "../ui/parts";
import type { Month, Shopping, Stock } from "./overview";

export type Part = { key: string; value: number; color: string; label: ReactNode };

const PLACE_COLORS: Record<Location["kind"], string> = {
  fridge: "bg-bar-on",
  freezer: "bg-chart-frozen",
  pantry: "bg-amber-fill",
  other: "bg-bar-off",
};

/** One bar split by share, and under it what each colour stands for. */
export function Shares({ parts }: { parts: Part[] }) {
  return (
    <>
      <span aria-hidden="true" className="flex h-2 gap-[3px]">
        {parts
          .filter((part) => part.value > 0)
          .map((part) => (
            <span
              key={part.key}
              className={`min-w-1.5 rounded-full ${part.color}`}
              style={{ flex: part.value }}
            />
          ))}
      </span>
      <span className="flex flex-col gap-0.5 text-note font-bold leading-snug max-[360px]:text-micro">
        {parts.map((part) => (
          <span key={part.key} className="flex min-w-0 items-baseline gap-1.5">
            <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${part.color}`} />
            <span className="min-w-0 [overflow-wrap:anywhere]">{part.label}</span>
          </span>
        ))}
      </span>
    </>
  );
}

/** What a tile is about. The chevron says the tile opens the page that holds the detail. */
export function Title({ children, tone = "text-ink-3" }: { children: ReactNode; tone?: string }) {
  return (
    <h2 className={`section-label flex items-center justify-between gap-1 ${tone}`}>
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
      <Icon name="chevronRight" size={14} className="shrink-0" />
    </h2>
  );
}

/** The one number a tile answers with, and the words that say what it counts. */
export function Figure({ value, unit }: { value: ReactNode; unit: string }) {
  return (
    <span className="flex flex-wrap items-baseline gap-x-1.5">
      <span className="app-display text-display tabular-nums max-[360px]:text-title">{value}</span>{" "}
      <span className="text-note font-bold opacity-80">{unit}</span>
    </span>
  );
}

/** What is at home: how many lots, and how they spread over the places. */
export function StockTile({ householdId, stock }: { householdId: string; stock: Stock }) {
  const { t } = useTranslation();
  const parts: Part[] = stock.places.map(({ place, count }) => ({
    key: place.id,
    value: count,
    color: PLACE_COLORS[place.kind],
    label: (
      <>
        {place.name} <span className="tabular-nums">{count}</span>
      </>
    ),
  }));
  if (stock.elsewhere)
    parts.push({
      key: "elsewhere",
      value: stock.elsewhere,
      color: PLACE_COLORS.other,
      label: (
        <>
          {t("home.otherPlaces")} <span className="tabular-nums">{stock.elsewhere}</span>
        </>
      ),
    });
  return (
    <Link to="/h/$householdId/inventory" params={{ householdId }} className="pressable stat-tile">
      <Title>{t("tabs.inventory")}</Title>
      <Figure value={stock.total} unit={t("home.atHome", { count: stock.total })} />
      <Shares parts={parts} />
    </Link>
  );
}

/**
 * How the household is doing: what the month saved and what became of its food. Last month
 * stands in under its own name until this month has a result, and a household with neither reads
 * what will count here.
 */
export function MonthTile({
  householdId,
  month,
  waiting,
  wide,
}: {
  householdId: string;
  month: Month | null;
  /** The figures are not known yet, so nothing may be said about them. */
  waiting: boolean;
  /** Takes the place of the stock tile too while nothing is in stock. */
  wide: boolean;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const today = useToday();
  const name = (date: string) => formatMonthName(date, language, "long");
  const outcomes = month?.outcomes;
  const used = outcomes ? outcomes.eaten + outcomes.frozen : 0;
  const dot = { eaten: "bg-chart-eaten", frozen: "bg-chart-frozen", thrown: "bg-chart-discarded" };
  const parts: Part[] = outcomes
    ? [
        { key: "eaten", value: outcomes.eaten, color: dot.eaten },
        { key: "frozen", value: outcomes.frozen, color: dot.frozen },
        { key: "thrown", value: outcomes.discarded, color: dot.thrown },
      ]
        .filter((part) => part.value > 0 || part.key === "thrown")
        .map((part) => ({
          ...part,
          label: part.value
            ? t(`flows.waste.legend.${part.key as "eaten" | "frozen" | "thrown"}`, {
                count: part.value,
              })
            : t("home.month.noneThrown"),
        }))
    : [];
  return (
    <Link
      to="/h/$householdId/waste"
      params={{ householdId }}
      search={month && !month.current ? { range: "3m" } : {}}
      data-tone="report"
      className={`pressable stat-tile focus-visible:-outline-offset-4 ${wide ? "col-span-full @min-[30rem]:col-span-2" : ""}`}
    >
      <Title tone="text-on-forest">{name(month?.month ?? today)}</Title>
      {month ? (
        <>
          {month.saved ? (
            <Figure
              value={formatMoney(month.saved.savedCents, month.saved.currency, language)}
              unit={t("home.month.saved")}
            />
          ) : (
            outcomes && (
              <Figure
                value={t("home.month.used", { used, total: used + outcomes.discarded })}
                unit={t("home.month.usedLabel")}
              />
            )
          )}
          {outcomes && <Shares parts={parts} />}
          {!month.current && month.counted && (
            <span className="mt-auto text-micro font-bold text-on-forest">
              {t("home.month.pending", { month: name(today) })}
            </span>
          )}
        </>
      ) : waiting ? (
        <span aria-busy="true" className="h-10 w-3/5 animate-skeleton rounded-sm bg-white/15" />
      ) : (
        <span className="text-note font-semibold text-on-forest">{t("home.month.none")}</span>
      )}
    </Link>
  );
}

/**
 * What is left to buy. A row under the two tiles on a phone, a third tile where they have room.
 */
export function ShoppingTile({
  householdId,
  shopping,
}: {
  householdId: string;
  shopping: Shopping;
}) {
  const { t } = useTranslation();
  const { open, names, shoppers } = shopping;
  const detail = shoppers.length
    ? t("home.shoppers", { names: shoppers.join(", ") })
    : names.length
      ? `${names.join(", ")}${open > names.length ? "\u00a0…" : ""}`
      : null;
  return (
    <Link
      to="/h/$householdId/shopping"
      params={{ householdId }}
      className="pressable stat-tile col-span-full grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 @min-[30rem]:col-span-1 @min-[30rem]:flex @min-[30rem]:flex-col @min-[30rem]:items-stretch @min-[30rem]:gap-2"
    >
      <h2 className="section-label flex items-center justify-between gap-1">
        {t("home.shopping")}
        <Icon name="chevronRight" size={14} className="hidden shrink-0 @min-[30rem]:block" />
      </h2>
      <span className="col-start-2 row-span-2 row-start-1 flex items-center gap-1.5">
        {open ? (
          <Figure value={open} unit={t("home.open", { count: open })} />
        ) : (
          <span className="text-control font-extrabold text-ink-2">{t("home.shoppingEmpty")}</span>
        )}
        <Icon name="chevronRight" size={14} className="shrink-0 text-ink-3 @min-[30rem]:hidden" />
      </span>
      {detail && (
        // Who is at the store is news and wraps. The first entries are a taste and may be cut.
        <span
          className={`text-note font-semibold text-ink-2 @min-[30rem]:mt-auto @min-[30rem]:whitespace-normal ${shoppers.length ? "[overflow-wrap:anywhere]" : "truncate"}`}
        >
          {detail}
        </span>
      )}
    </Link>
  );
}
