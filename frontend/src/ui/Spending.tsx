import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useCategoryName } from "../data/queries";
import { formatMoney } from "./impactFormat";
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

  const money = (cents: number) => formatMoney(cents, currency, language, false);
  const monthName = (month: string, style: "short" | "long") =>
    new Intl.DateTimeFormat(language, { month: style, timeZone: "UTC" }).format(
      new Date(`${month}T00:00:00Z`),
    );
  const percent = new Intl.NumberFormat(language, { style: "percent" });

  const any = months.some((month) => month.cents > 0);
  const active =
    months.find((month) => month.month === chosen) ?? months[latestSpendingMonth(months)];
  if (!active) return null;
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
                  className="flex flex-col items-center gap-1.5 rounded-xl py-2 hover:bg-chip aria-pressed:bg-brand-soft"
                >
                  <span className="flex items-end" style={{ height: `${BAR_MAX + 2}px` }}>
                    <span
                      className="w-4 rounded-t-md bg-brand transition-opacity"
                      style={{ height: `${height}px`, opacity: pressed ? 1 : 0.45 }}
                    />
                  </span>
                  <span className={`text-xs font-bold ${pressed ? "text-ink" : "text-ink-2"}`}>
                    {monthName(month.month, "short").replace(".", "")}
                  </span>
                </button>
              );
            })}
          </div>
          <div aria-live="polite" className="flex flex-col gap-2.5">
            <p className="m-0 flex items-baseline justify-between gap-2 font-extrabold text-ink">
              <span>{monthName(active.month, "long")}</span>
              <span className="text-lg tabular-nums">{money(active.cents)}</span>
            </p>
            {active.cents === 0 ? (
              <p className="m-0 text-sm font-semibold text-ink-2">
                {t("flows.impact.spendingEmptyMonth")}
              </p>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {shown.map((entry) => (
                  <li key={entry.category ?? ""} className="flex flex-col gap-1">
                    <span className="flex items-baseline justify-between gap-2 text-sm font-bold">
                      <span className="min-w-0 truncate text-ink">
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
                        className="block h-full rounded-full bg-brand"
                        style={{ width: `${Math.max(2, (entry.cents / largest) * 100)}%` }}
                      />
                    </span>
                  </li>
                ))}
                {rest && (
                  <li>
                    <button
                      type="button"
                      onClick={() => setUnfolded(true)}
                      className="pressable flex min-h-10 w-full items-baseline justify-between gap-2 rounded-xl bg-canvas px-3 text-sm font-bold text-ink-2"
                    >
                      <span>{t("flows.impact.spendingMore", { count: rest.count })}</span>
                      <span className="tabular-nums">{money(rest.cents)}</span>
                    </button>
                  </li>
                )}
              </ul>
            )}
          </div>
          <p className="m-0 text-xs font-semibold text-ink-3">{t("flows.impact.spendingNote")}</p>
        </>
      )}
    </section>
  );
}
