import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import { formatMoney } from "../ui/impactFormat";
import type { Household } from "../ui/model";
import { useLanguage } from "../ui/parts";

/** The way to "Waste and savings": this month's numbers once there are any, a plain row before. */
export function ThisMonth({ household }: { household: Household }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const stats = household.thisMonth;
  const impact = household.impactThisMonth;
  const saved = impact && impact.savedCents > 0 ? impact : null;
  const total = stats.eaten + stats.frozen + stats.discarded;
  const params = { householdId: household.id };

  if (total === 0 && !saved) {
    return (
      <Link
        to="/h/$householdId/waste"
        params={params}
        className="pressable flex min-h-[56px] items-center gap-3 rounded-2xl border border-green-line/30 bg-panel px-4 @max-xs:gap-1.5 @max-xs:px-2 text-base font-extrabold text-ink no-underline"
      >
        <span className="flex size-10 shrink-0 items-center @max-[15rem]:hidden justify-center rounded-xl bg-brand-soft text-brand-ink">
          <Icon name="chart" />
        </span>
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          {t("flows.impact.settingsLink")}
        </span>
        <Icon name="chevronRight" className="text-ink-2" />
      </Link>
    );
  }

  return (
    <Link
      to="/h/$householdId/waste"
      params={params}
      className="pressable flex flex-col gap-2.5 surface-report p-5 no-underline"
    >
      <span className="flex items-center gap-2 text-[13px] font-extrabold uppercase tracking-[0.04em] text-on-forest">
        <Icon name="chart" size={18} /> {t("household.thisMonth")}
        <Icon name="chevronRight" size={18} className="ml-auto" />
      </span>
      {saved && (
        <span className="app-display text-[26px] tabular-nums">
          {t("flows.impact.settingsSummary", {
            money: formatMoney(saved.savedCents, saved.currency, language, true),
          })}
        </span>
      )}
      {total > 0 && (
        <>
          <span
            className={
              saved
                ? "text-sm font-bold text-on-forest"
                : "text-[22px] font-extrabold leading-[1.2]"
            }
          >
            {t("household.stats", {
              eaten: stats.eaten,
              frozen: stats.frozen,
              discarded: stats.discarded,
            })}
          </span>
          <div aria-hidden="true" className="mt-1 flex h-2.5 gap-[3px]">
            <span className="rounded-[5px] bg-chart-eaten" style={{ flex: stats.eaten }} />
            <span className="rounded-[5px] bg-chart-frozen" style={{ flex: stats.frozen }} />
            <span className="rounded-[5px] bg-chart-discarded" style={{ flex: stats.discarded }} />
          </div>
        </>
      )}
      {household.weekStreak > 1 && (
        <span className="text-sm font-semibold text-on-forest">
          {t("home.streak", { count: household.weekStreak })}. {t("household.streakNote")}
        </span>
      )}
      {household.lastMonthDiscarded > stats.discarded && (
        <span className="text-sm font-semibold text-on-forest">
          {t("household.fewerThrown", { count: household.lastMonthDiscarded - stats.discarded })}
        </span>
      )}
    </Link>
  );
}
