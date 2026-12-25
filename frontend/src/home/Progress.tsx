import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useImpact } from "../data/queries";
import { Icon } from "../ui/Icon";
import { formatMoney, formatMonthName } from "../ui/impactFormat";
import type { MonthImpact } from "../ui/model";
import { useLanguage } from "../ui/parts";
import { type Progress as Summary, savingsTrend } from "./overview";

const segments = [
  ["eaten", "flows.impact.savedEaten", "bg-chart-eaten"],
  ["frozen", "flows.impact.savedFrozen", "bg-chart-frozen"],
  ["discarded", "flows.waste.title", "bg-chart-discarded"],
] as const;

export function Progress({ householdId, summary }: { householdId: string; summary: Summary }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const { outcomes, saved, recap, rescued, fewer } = summary;
  const money = (impact: MonthImpact) => formatMoney(impact.savedCents, impact.currency, language);
  const shown = segments.filter(([key]) => outcomes && outcomes[key] > 0);
  return (
    <Link
      to="/h/$householdId/waste"
      params={{ householdId }}
      className="pressable surface-report @container flex flex-col gap-3 p-5 no-underline focus-visible:-outline-offset-4"
    >
      <h2 className="flex items-center gap-2 text-base font-extrabold">
        <Icon name="chart" size={18} />
        {outcomes || saved ? t("household.thisMonth") : t("flows.impact.title")}
        <Icon name="chevronRight" size={18} className="ml-auto" />
      </h2>
      {saved && (
        <span className="flex items-center justify-between gap-2">
          <span className="app-display text-display tabular-nums @max-[280px]:text-title">
            {t("home.saved", { money: money(saved) })}
          </span>
          <Trend householdId={householdId} />
        </span>
      )}
      {outcomes && (
        <>
          <span aria-hidden="true" className="flex h-2.5 gap-1">
            {shown.map(([key, , color]) => (
              <span key={key} className={`rounded-full ${color}`} style={{ flex: outcomes[key] }} />
            ))}
          </span>
          <span className="flex flex-wrap justify-between gap-2">
            {shown.map(([key, label, color]) => (
              <span key={key} className="flex flex-col text-note font-bold text-on-forest">
                <span className="flex items-center gap-2 text-xl font-extrabold text-white tabular-nums">
                  <span className={`size-2.5 rounded-full ${color}`} />
                  {outcomes[key]}
                </span>
                {t(label)}
              </span>
            ))}
          </span>
        </>
      )}
      {(fewer || recap || rescued > 0) && (
        <span className="flex flex-col gap-2 border-t border-white/20 pt-3 text-sm font-bold text-on-forest">
          {fewer && (
            <span>
              {t("home.fewer", {
                count: fewer.count,
                month: formatMonthName(fewer.month, language, "long"),
              })}
            </span>
          )}
          {recap && (
            <span>
              {t("home.recap", {
                month: formatMonthName(recap.month, language, "long"),
                money: money(recap.impact),
              })}
            </span>
          )}
          {rescued > 0 && (
            <span className="flex items-center gap-2">
              <Icon name="leaf" size={18} /> {t("home.rescued", { count: rescued })}
            </span>
          )}
        </span>
      )}
    </Link>
  );
}

function Trend({ householdId }: { householdId: string }) {
  const language = useLanguage();
  const report = useImpact(householdId, "month").data;
  const months = savingsTrend(report?.months ?? []);
  if (!months.length) return null;
  return (
    <span aria-hidden="true" className="hidden shrink-0 items-end gap-1 @min-[280px]:flex">
      {months.map(({ month, share }) => (
        <span
          key={month}
          className="flex w-5 flex-col items-center gap-1 opacity-65 last:opacity-100 text-micro font-bold text-on-forest"
        >
          {share > 0 && (
            <span
              className="w-2.5 rounded-t-sm bg-chart-eaten"
              style={{ height: `${share * 30}px` }}
            />
          )}
          {formatMonthName(month, language, "short").slice(0, 3)}
        </span>
      ))}
    </span>
  );
}
