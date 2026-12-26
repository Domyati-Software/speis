import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { localDate } from "../data/map";
import { useFoodMap, useImpact } from "../data/queries";
import { FoodRow } from "../ui/FoodRow";
import { Icon } from "../ui/Icon";
import {
  formatMoney,
  formatMonthName,
  formatWastedMoney,
  type ImpactRange,
  SAVE_LABELS,
} from "../ui/impactFormat";
import { formatDate } from "../ui/model";
import { useLanguage } from "../ui/parts";
import { type Statistics as Figures, type Overview, statistics, type Trend } from "./overview";

/** The lists cover this period, which is also the one the report opens on from them. */
const RANGE: ImpactRange = "3m";

/**
 * The household's statistics as previews of the report: the week and the month so far, the trend
 * of saved and wasted value, what was saved, what is thrown away most, and what the receipts add
 * up to. The first lines come with the household. The rest waits for the report and never holds
 * the page back.
 */
export function Statistics({ householdId, view }: { householdId: string; view: Overview }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const impact = useImpact(householdId, RANGE);
  const figures = impact.data ? statistics(impact.data) : null;
  const { comparison, rescuedThisWeek, month } = view;
  const shown =
    figures && (figures.trend || figures.saves.length || figures.wasted.length || figures.spending);
  // A household without a result in two months has nothing to wait for, so nothing holds its place.
  const waiting = !figures && month !== null;
  if (!rescuedThisWeek && !comparison && !shown && !waiting) return null;
  return (
    <section className="@container flex min-w-0 flex-col gap-3">
      <div className="mx-0.5 flex flex-col">
        <div className="flex items-center justify-between gap-2 max-[15rem]:flex-wrap">
          <h2 className="section-title">{t("flows.impact.title")}</h2>
          <Link
            to="/h/$householdId/waste"
            params={{ householdId }}
            className="pressable action-text -my-2 -mr-2 shrink-0"
          >
            {t("home.report")} <Icon name="chevronRight" size={16} />
          </Link>
        </div>
        {(rescuedThisWeek > 0 || comparison) && (
          <p className="m-0 text-sm font-semibold text-ink-2">
            {rescuedThisWeek > 0 && t("home.rescued", { count: rescuedThisWeek })}{" "}
            {comparison &&
              t(comparison.kind === "fewer" ? "home.fewer" : "home.moreThrown", {
                count: comparison.count,
                month: formatMonthName(comparison.month, language, "long"),
              })}
          </p>
        )}
      </div>
      {figures ? (
        <Previews householdId={householdId} figures={figures} />
      ) : (
        waiting &&
        (impact.isLoading ? (
          <Placeholder />
        ) : (
          <p className="m-0 flex flex-wrap items-center gap-x-2 rounded-2xl bg-chip px-3.5 py-1 text-sm font-semibold text-ink-2">
            <span className="min-w-0 flex-1 basis-40 py-2">{t("home.stats.failed")}</span>
            <button
              type="button"
              onClick={() => void impact.refetch()}
              className="pressable action-text -mr-2"
            >
              {t("home.stats.retry")}
            </button>
          </p>
        ))
      )}
    </section>
  );
}

/** Bar heights of the chart that is waited for. */
const OUTLINE = ["h-4", "h-7", "h-9", "h-6", "h-12"] as const;

/** The trend's outline, so the place reads as waiting even where nothing pulses. */
function Placeholder() {
  return (
    <div
      aria-busy="true"
      className="flex h-44 animate-skeleton flex-col gap-2 rounded-2xl bg-card px-3.5 py-3"
    >
      <span className="h-3 w-20 rounded-sm bg-chip" />
      <span className="h-3 w-28 rounded-sm bg-chip" />
      <span className="mt-1.5 h-4 w-3/5 rounded-sm bg-chip" />
      <span className="mt-auto flex items-end gap-1 border-divider border-b">
        {OUTLINE.map((height) => (
          <span key={height} className="flex flex-1 items-end justify-center gap-1">
            <span className={`w-3.5 rounded-t-sm bg-chip ${height}`} />
            <span className="h-2 w-3.5 rounded-t-sm bg-chip" />
          </span>
        ))}
      </span>
    </div>
  );
}

function Previews({ householdId, figures }: { householdId: string; figures: Figures }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const foods = useFoodMap(householdId);
  const { currency, trend, saves, wasted, spending } = figures;
  return (
    <>
      {trend && <TrendCard householdId={householdId} trend={trend} currency={currency} />}
      {(saves.length > 0 || wasted.length > 0) && (
        <div
          className={`grid gap-3 ${saves.length > 0 && wasted.length > 0 ? "@min-[36rem]:grid-cols-2" : ""}`}
        >
          {saves.length > 0 && (
            <Preview
              householdId={householdId}
              title={t("home.saves")}
              period={t("home.last3")}
              range={RANGE}
            >
              {saves.map((save) => (
                <FoodRow
                  key={save.id}
                  householdId={householdId}
                  linked={false}
                  food={save.food_id ? foods?.get(save.food_id) : undefined}
                  variant={save.variant}
                  units={save.units}
                  detail={`${formatDate(localDate(save.occurred_at), language, "short")} · ${t(SAVE_LABELS[save.kind])}`}
                  aside={
                    <span className="shrink-0 whitespace-nowrap text-sm font-extrabold tabular-nums text-brand-ink">
                      {formatMoney(save.value_cents, currency, language, !save.exact)}
                    </span>
                  }
                />
              ))}
            </Preview>
          )}
          {wasted.length > 0 && (
            <Preview
              householdId={householdId}
              title={t("home.wasted")}
              period={t("home.last3")}
              range={RANGE}
            >
              {wasted.map((top) => (
                <FoodRow
                  key={top.food_id}
                  householdId={householdId}
                  linked={false}
                  food={foods?.get(top.food_id)}
                  detail={
                    top.tip === "opened"
                      ? t("flows.waste.tipOpened")
                      : t("flows.waste.tipDays", { count: top.days })
                  }
                  aside={
                    <span className="shrink-0 text-right">
                      {top.wasted_cents > 0 && (
                        <span className="block whitespace-nowrap text-sm font-extrabold tabular-nums text-danger-ink">
                          {formatWastedMoney(top.wasted_cents, currency, language, !top.exact)}
                        </span>
                      )}
                      <span className="block whitespace-nowrap text-xs font-extrabold text-ink-3">
                        {t("flows.waste.times", { count: top.times })}
                      </span>
                    </span>
                  }
                />
              ))}
            </Preview>
          )}
        </div>
      )}
      {spending && (
        <Link
          to="/h/$householdId/waste"
          params={{ householdId }}
          className="pressable surface-group flex min-h-14 items-center gap-3 px-3.5 py-2 text-ink no-underline max-[15rem]:flex-wrap max-[15rem]:justify-end pointer-hover:border-green-line"
        >
          <Icon name="receipt" size={20} className="shrink-0 text-brand-ink" />
          <span className="min-w-0 flex-1 max-[15rem]:basis-40">
            <span className="block text-sm font-bold">
              {t("home.receipts", { month: formatMonthName(spending.month, language, "long") })}
            </span>
            <span className="block text-xs font-semibold text-ink-2">{t("home.receiptsNote")}</span>
          </span>
          <span className="shrink-0 whitespace-nowrap text-sm font-extrabold tabular-nums">
            {formatMoney(spending.cents, currency, language, false)}
          </span>
          <Icon name="chevronRight" size={16} className="shrink-0 text-ink-2" />
        </Link>
      )}
    </>
  );
}

/**
 * A card that is one link to the report. Its heading names the link and the period its numbers
 * cover, so the rows stay text.
 */
function Preview({
  householdId,
  title,
  period,
  range,
  aside,
  className = "",
  children,
}: {
  householdId: string;
  title: string;
  period: string;
  range?: ImpactRange;
  aside?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <article
      className={`surface-group relative flex min-w-0 flex-col overflow-hidden transition-colors pointer-hover:border-green-line ${className}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 px-3.5 pt-3 pb-2">
        <h3 className="m-0 min-w-0">
          <Link
            to="/h/$householdId/waste"
            params={{ householdId }}
            search={range ? { range } : {}}
            className="section-label no-underline outline-none after:absolute after:inset-0 after:rounded-2xl focus-visible:after:outline-3 focus-visible:after:-outline-offset-3 focus-visible:after:outline-focus"
          >
            {title}
            <span className="sr-only"> · </span>
            <span className="block text-xs font-semibold normal-case tracking-normal text-ink-2">
              {period}
            </span>
          </Link>
        </h3>
        {aside}
      </div>
      {children}
    </article>
  );
}

function TrendCard({
  householdId,
  trend,
  currency,
}: {
  householdId: string;
  trend: Trend;
  currency: string;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const list = new Intl.ListFormat(language, { type: "conjunction" });
  const name = (month: string, style: "short" | "long") =>
    formatMonthName(month, language, style).replace(".", "");
  const amounts = (saved: number, wasted: number) =>
    [
      saved > 0 && t("home.trend.saved", { money: formatMoney(saved, currency, language) }),
      wasted > 0 && t("home.trend.wasted", { money: formatMoney(wasted, currency, language) }),
    ].filter((amount) => amount !== false);
  const { months } = trend;
  const first = months[0];
  const last = months.at(-1);
  if (!first || !last) return null;
  const height = (cents: number) =>
    cents ? `max(4px, ${((cents / trend.peak) * 100).toFixed(1)}%)` : "2px";
  return (
    <Preview
      householdId={householdId}
      title={t("home.trend.title")}
      period={`${name(first.month, "long")} – ${name(last.month, "long")}`}
      aside={
        <span className="flex flex-wrap items-center gap-x-3 pt-px text-xs font-bold text-ink-2">
          <span className="inline-flex items-center gap-1">
            <span className="size-2 rounded-full bg-bar-on" />
            {t("flows.impact.trendSaved")}
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="size-2 rounded-full bg-chart-discarded" />
            {t("flows.impact.trendWasted")}
          </span>
        </span>
      }
      className="pb-3"
    >
      <p className="m-0 px-3.5 text-lead font-extrabold leading-snug">
        {t("home.trend.total", {
          count: months.length,
          parts: list.format(amounts(trend.saved, trend.wasted)),
        })}
      </p>
      <ul className="m-0 mt-3 flex list-none gap-1 px-3.5">
        {months.map(({ month, saved, wasted }) => {
          const parts = amounts(saved, wasted);
          return (
            <li key={month} className="flex min-w-0 flex-1 flex-col items-center gap-1.5">
              <span
                aria-hidden="true"
                className="flex h-14 w-full items-end justify-center gap-1 border-divider border-b @min-[36rem]:h-20"
              >
                <span
                  className={`w-3.5 rounded-t-sm ${saved ? "bg-bar-on" : "bg-divider"}`}
                  style={{ height: height(saved) }}
                />
                <span
                  className={`w-3.5 rounded-t-sm ${wasted ? "bg-chart-discarded" : "bg-divider"}`}
                  style={{ height: height(wasted) }}
                />
              </span>
              <span
                aria-hidden="true"
                className={`text-xs max-[15rem]:text-note ${month === last.month ? "font-extrabold text-ink" : "font-bold text-ink-2"}`}
              >
                {name(month, "short")}
              </span>
              <span className="sr-only">
                {t("home.trend.month", {
                  month: name(month, "long"),
                  parts: parts.length ? list.format(parts) : t("home.trend.noValue"),
                })}
              </span>
            </li>
          );
        })}
      </ul>
    </Preview>
  );
}
