import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { ApiImpact } from "../data/speis";
import { formatMoney } from "./impactFormat";
import { useLanguage } from "./parts";
import { EmptyMosaic, RescuedMosaic } from "./RescuedMosaic";
import { type RescuedFood, rescuedPeriod, rescuedSummary } from "./rescued";

/** What the household saved in a period: the money, the rescued foods and the words for them.
 * `children` are the actions under them. */
export function SavingsCard({
  report,
  foods,
  onExplain,
  children,
}: {
  report: ApiImpact;
  foods: ReadonlyMap<string, RescuedFood["food"]>;
  onExplain: () => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const rescued = rescuedPeriod(report, foods);
  const { headline, detail, names, avoided } = rescuedSummary(rescued, t, language);
  const saved = report.rescued_items > 0;
  return (
    <section className="flex flex-col gap-3 surface-report p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-extrabold uppercase tracking-[0.04em] text-on-forest">
          {t("flows.impact.rescuedKicker")}
        </span>
        <button
          type="button"
          onClick={onExplain}
          className="pressable -my-1 min-h-11 rounded-full bg-white/15 px-3 py-1 text-xs font-bold text-on-forest"
        >
          ~ {t("flows.impact.howCalculated")}
        </button>
      </div>

      <div className="flex flex-col gap-3 sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] sm:grid-rows-[auto_1fr] sm:gap-x-6">
        <div className="flex min-w-0 flex-col gap-3">
          {saved && (
            <div>
              <div className="app-display text-display-lg tabular-nums sm:text-display-xl">
                {formatMoney(
                  report.rescued_cents,
                  report.currency,
                  language,
                  report.estimated_count > 0,
                )}
              </div>
              <div className="mt-1 text-xs font-bold text-on-forest">{t("flows.impact.saved")}</div>
            </div>
          )}
          <div className="flex flex-col gap-0.5 text-sm font-semibold text-on-forest">
            <h2 className="m-0 text-base font-extrabold text-white">{headline}</h2>
            {detail && <span>{detail}</span>}
          </div>
        </div>
        <div className="relative empty:hidden sm:col-start-2 sm:row-span-2 sm:row-start-1">
          {saved ? <RescuedMosaic foods={rescued.foods} /> : <EmptyMosaic />}
        </div>
        <div className="flex min-w-0 flex-col gap-0.5 text-sm font-semibold text-on-forest [overflow-wrap:anywhere] empty:hidden">
          {!saved && <span>{t("flows.impact.emptyHero")}</span>}
          {/* The mosaic lists the foods for a screen reader, with how many of each. */}
          {names && <span aria-hidden="true">{names}</span>}
          {avoided && <span>{avoided}</span>}
        </div>
      </div>
      {children}
    </section>
  );
}
