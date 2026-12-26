import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useCategoryName } from "../data/queries";
import { formatMoney, formatMonthName } from "./impactFormat";
import { useChanged } from "./motion";
import { SectionTitle, useLanguage } from "./parts";
import { latestSpendingMonth, type SpendingMonth, spendingRows } from "./spending";

const BAR_MAX = 64;

/** What the household paid for food, month by month and by category. The prices come from
 * receipts, so the amounts are exact and nobody types anything. */
export function Spending({
  householdId,
  months,
  currency,
}: {
  householdId: string;
  months: readonly SpendingMonth[];
  currency: string;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const categoryName = useCategoryName(householdId);
  const [chosen, setChosen] = useState<string | null>(null);
  const [unfolded, setUnfolded] = useState(false);

  const any = months.some((month) => month.cents > 0);
  const active =
    months.find((month) => month.month === chosen) ?? months[latestSpendingMonth(months)];
  const monthChanged = useChanged(active?.month ?? null);
  if (!active) return null;

  const money = (cents: number) => formatMoney(cents, currency, language, false);
  const monthName = (month: string, style: "short" | "long") =>
    formatMonthName(month, language, style);
  const percent = new Intl.NumberFormat(language, { style: "percent" });
  const highest = Math.max(1, ...months.map((month) => month.cents));
  const { shown, rest } = spendingRows(active.categories, unfolded ? Infinity : undefined);
  const largest = active.categories[0]?.cents ?? 1;

  return (
    <section
      aria-labelledby="spending-title"
      className="flex flex-col gap-3 rounded-3xl border border-line bg-card p-4"
    >
      <SectionTitle>
        <span id="spending-title">{t("flows.impact.spendingTitle")}</span>
      </SectionTitle>
      {!any ? (
        <p className="m-0 text-sm font-semibold text-ink-2">{t("flows.impact.spendingEmpty")}</p>
      ) : (
        <>
          <div className="grid grid-cols-6 items-end gap-1">
            {months.map((month) => {
              const pressed = month.month === active.month;
              const height =
                month.cents > 0 ? Math.max(8, Math.round((month.cents / highest) * BAR_MAX)) : 3;
              return (
                <button
                  key={month.month}
                  type="button"
                  aria-pressed={pressed}
                  aria-label={t("flows.impact.spendingMonth", {
                    month: monthName(month.month, "long"),
                    amount: money(month.cents),
                  })}
                  onClick={() => {
                    setChosen(month.month);
                    setUnfolded(false);
                  }}
                  className="pressable flex flex-col items-center gap-1.5 rounded-xl py-2 pointer-hover:bg-chip aria-pressed:bg-brand-soft"
                >
                  <span className="flex items-end" style={{ height: `${BAR_MAX + 2}px` }}>
                    <span
                      className="w-4 rounded-t-sm bg-bar-on transition-opacity duration-150 motion-reduce:transition-none"
                      style={{ height: `${height}px`, opacity: pressed ? 1 : 0.45 }}
                    />
                  </span>
                  <span
                    className={`text-xs font-bold max-[15rem]:text-note ${pressed ? "text-ink" : "text-ink-2"}`}
                  >
                    {monthName(month.month, "short").replace(".", "")}
                  </span>
                </button>
              );
            })}
          </div>
          <div aria-live="polite" className="flex flex-col gap-2.5">
            <p className="m-0 flex flex-wrap items-baseline justify-between gap-x-2 font-extrabold text-ink">
              <span>{monthName(active.month, "long")}</span>
              <span
                key={active.month}
                className={`inline-block text-lg tabular-nums ${monthChanged ? "tick-in" : ""}`}
              >
                {money(active.cents)}
              </span>
            </p>
            {active.cents === 0 ? (
              <p className="m-0 text-sm font-semibold text-ink-2">
                {t("flows.impact.spendingEmptyMonth")}
              </p>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {shown.map((entry) => (
                  <li key={entry.category ?? ""} data-motion="" className="flex flex-col gap-1">
                    <span className="flex items-baseline justify-between gap-2 text-sm font-bold max-[15rem]:flex-wrap">
                      <span className="min-w-0 truncate max-[15rem]:whitespace-normal text-ink">
                        {entry.category === null
                          ? t("flows.impact.spendingOther")
                          : categoryName(entry.category)}
                      </span>
                      <span className="shrink-0 tabular-nums text-ink-2">
                        {percent.format(entry.cents / active.cents)}
                        <span className="ml-2 text-ink">{money(entry.cents)}</span>
                      </span>
                    </span>
                    <span aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-chip">
                      <span
                        className="block h-full rounded-full bg-bar-on"
                        style={{ width: `${Math.max(2, (entry.cents / largest) * 100)}%` }}
                      />
                    </span>
                  </li>
                ))}
                {rest && (
                  <li data-motion="">
                    <button
                      type="button"
                      onClick={() => setUnfolded(true)}
                      className="pressable action-outline action-inline w-full justify-between"
                    >
                      <span>{t("flows.impact.spendingMore", { count: rest.count })}</span>
                      <span className="tabular-nums">{money(rest.cents)}</span>
                    </button>
                  </li>
                )}
              </ul>
            )}
          </div>
          <p className="m-0 text-note font-semibold text-ink-2">{t("flows.impact.spendingNote")}</p>
        </>
      )}
    </section>
  );
}
