import { Link } from "@tanstack/react-router";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { ShareLastMonth } from "../share/ShareSavings";
import { Icon } from "../ui/Icon";
import { formatMoney, formatMonthName } from "../ui/impactFormat";
import type { IsoDate, LastMonthImpact } from "../ui/model";
import { useLanguage } from "../ui/parts";

/**
 * What last month saved, with the picture of it to send on. It is Home's offer in the first days
 * of a month (`recapMonth`), so it stands where the offers stand and never above the food.
 */
export function MonthRecap({
  householdId,
  month,
  impact,
  onDismiss,
}: {
  householdId: string;
  month: IsoDate;
  impact: LastMonthImpact;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const heading = useId();
  return (
    <section aria-labelledby={heading} className="flex flex-col gap-1.5 surface-report p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 id={heading} className="section-label min-w-0 text-on-forest [overflow-wrap:anywhere]">
          {t("flows.impact.recapKicker", { month: formatMonthName(month, language, "long") })}
        </h2>
        <button
          type="button"
          aria-label={t("flows.impact.recapDismiss")}
          onClick={onDismiss}
          className="pressable -m-2 flex size-11 shrink-0 items-center justify-center rounded-full text-on-forest"
        >
          <Icon name="close" size={16} />
        </button>
      </div>
      {/* Last month is not the report's own month, so the link opens the range that holds it. */}
      <Link
        to="/h/$householdId/waste"
        params={{ householdId }}
        search={{ range: "3m" }}
        className="flex min-h-11 items-center text-lead font-extrabold leading-snug text-white no-underline"
      >
        {t("flows.impact.recapTitle", {
          money: formatMoney(impact.savedCents, impact.currency, language),
        })}
      </Link>
      {/* A total from before the server named its month cannot ask for that month's report. */}
      {impact.month && <ShareLastMonth householdId={householdId} month={impact.month} />}
    </section>
  );
}
