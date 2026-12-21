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
        className="pressable flex min-h-[56px] items-center gap-3 rounded-2xl bg-card px-4 @max-xs:gap-1.5 @max-xs:px-2 text-base font-extrabold text-ink no-underline"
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
      className="pressable flex flex-col gap-2.5 rounded-[20px] bg-[#1f4d36] p-4 text-white no-underline"
    >
      <span className="text-[13px] font-extrabold uppercase tracking-[0.04em] text-[#cfe3d5]">
        {t("household.thisMonth")}
      </span>
      {saved && (
        <span className="text-[22px] font-extrabold leading-[1.2] tabular-nums">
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
                ? "text-sm font-bold text-[#e2ece3]"
                : "text-[22px] font-extrabold leading-[1.2]"
            }
          >
            {t("household.stats", {
              eaten: stats.eaten,
              frozen: stats.frozen,
              discarded: stats.discarded,
            })}
          </span>
          <div aria-hidden="true" className="flex h-2.5 gap-[3px]">
            <span className="rounded-[5px] bg-[#9fd3b4]" style={{ flex: stats.eaten }} />
            <span className="rounded-[5px] bg-[#a9c9e6]" style={{ flex: stats.frozen }} />
            <span className="rounded-[5px] bg-[#e8a99f]" style={{ flex: stats.discarded }} />
          </div>
        </>
      )}
      {household.lastMonthDiscarded > stats.discarded && (
        <span className="text-sm font-semibold text-[#e2ece3]">
          {t("household.fewerThrown", { count: household.lastMonthDiscarded - stats.discarded })}
        </span>
      )}
    </Link>
  );
}
