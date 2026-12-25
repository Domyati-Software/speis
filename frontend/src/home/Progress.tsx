import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import { formatMoney, formatMonthName } from "../ui/impactFormat";
import type { MonthImpact } from "../ui/model";
import { useLanguage } from "../ui/parts";
import type { Progress as Summary } from "./overview";

const segments = [
  ["eaten", "flows.impact.savedEaten", "bg-chart-eaten"],
  ["frozen", "flows.impact.savedFrozen", "bg-chart-frozen"],
  ["discarded", "flows.waste.title", "bg-chart-discarded"],
] as const;

export function Progress({
  householdId,
  summary,
  rescued,
}: {
  householdId: string;
  summary: Summary;
  rescued: number;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const { outcomes, saved, recap } = summary;
  const money = (impact: MonthImpact) => formatMoney(impact.savedCents, impact.currency, language);
  return (
    <Link
      to="/h/$householdId/waste"
      params={{ householdId }}
      className="pressable surface-report flex flex-col gap-3 p-5 no-underline focus-visible:-outline-offset-4"
    >
      <h2 className="flex items-center gap-2 text-base font-extrabold">
        <Icon name="chart" size={18} />
        {outcomes || saved ? t("household.thisMonth") : t("flows.impact.title")}
        <Icon name="chevronRight" size={18} className="ml-auto" />
      </h2>
      {saved && (
        <span className="app-display text-display tabular-nums">
          {t("home.saved", { money: money(saved) })}
        </span>
      )}
      {outcomes && (
        <>
          <span aria-hidden="true" className="flex h-2.5 gap-1">
            {segments.map(
              ([key, , color]) =>
                outcomes[key] > 0 && (
                  <span
                    key={key}
                    className={`rounded-full ${color}`}
                    style={{ flex: outcomes[key] }}
                  />
                ),
            )}
          </span>
          <span className="flex flex-wrap justify-between gap-2">
            {segments.map(([key, label, color]) => (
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
      {recap ? (
        <span className="border-t border-white/20 pt-3 text-sm font-bold text-on-forest">
          {t("home.recap", {
            month: formatMonthName(recap.month, language, "long"),
            money: money(recap.impact),
          })}
        </span>
      ) : (
        rescued > 0 && (
          <span className="flex items-center gap-2 border-t border-white/20 pt-3 text-sm font-bold text-on-forest">
            <Icon name="leaf" size={18} /> {t("home.rescued", { count: rescued })}
          </span>
        )
      )}
    </Link>
  );
}
