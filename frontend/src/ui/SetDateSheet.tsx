import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Sheet } from "../add/FoodSearch";
import { Icon } from "./Icon";
import {
  addDays,
  addMonths,
  type DateKind,
  daysBetween,
  type Estimate,
  formatDate,
  type IsoDate,
  monthGrid,
  relativeDay,
  shelfLifeLabel,
} from "./model";
import { Choice, PrimaryButton, Segmented, useLanguage, useToday } from "./parts";
import { Stepper } from "./Stepper";
import { SheetToast } from "./toast";

type Step = "plus2" | "week" | "month";
const NO_TAPS: Record<Step, number> = { plus2: 0, week: 0, month: 0 };

export type DateChoice = { expiresOn: IsoDate; dateKind: DateKind; units?: number };

/**
 * "What does the package say?": a typed date for one item. Opening it is always optional; an
 * estimate stays until someone saves a real date here. With `units` above one it also asks how
 * many carry this date, so two jars bought apart can keep their own dates.
 */
export function SetDateSheet({
  name,
  current,
  estimate,
  units: total = 1,
  onSave,
  onClose,
}: {
  name: string;
  current: { expiresOn: IsoDate | null; dateKind: DateKind };
  /** Why the current date is an estimate, or null for a typed date. */
  estimate: Estimate | null;
  units?: number;
  onSave: (choice: DateChoice) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const today = useToday();
  const correctingUseBy =
    !estimate &&
    current.dateKind === "use_by" &&
    current.expiresOn !== null &&
    current.expiresOn < today;
  const initialDate =
    current.expiresOn && (correctingUseBy || current.expiresOn >= today)
      ? current.expiresOn
      : today;
  const [picked, setPicked] = useState<IsoDate>(initialDate);
  const [dateKind, setDateKind] = useState<DateKind>(current.dateKind);
  const [units, setUnits] = useState(total);
  const [month, setMonth] = useState<IsoDate>(`${picked.slice(0, 7)}-01`);
  const grid = monthGrid(month);
  const monthName = new Intl.DateTimeFormat(language, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${month}T00:00:00Z`));
  const weekday = new Intl.DateTimeFormat(language, { weekday: "short", timeZone: "UTC" });
  const shift = (months: number) => setMonth(addMonths(month, months));
  // Taps on +2 days, +1 week and +1 month since the last reset. They stack: +1 week twice is
  // two weeks.
  const [taps, setTaps] = useState<Record<Step, number>>(NO_TAPS);
  const show = (date: IsoDate) => {
    setPicked(date);
    setMonth(`${date.slice(0, 7)}-01`);
  };
  const pick = (date: IsoDate) => {
    setTaps(NO_TAPS);
    show(date);
  };
  const step = (key: Step) => {
    const next = { ...taps, [key]: taps[key] + 1 };
    setTaps(next);
    show(addDays(addMonths(today, next.month), next.plus2 * 2 + next.week * 7));
  };
  const steps: { key: Step; label: string }[] = [
    { key: "plus2", label: t("flows.setDate.plus2") },
    { key: "week", label: t("flows.setDate.week") },
    { key: "month", label: t("flows.setDate.month") },
  ];
  const estimateDays = current.expiresOn ? daysBetween(today, current.expiresOn) : 0;
  const line =
    estimate && current.expiresOn
      ? t(`flows.setDate.estimate.${estimate.source}`, {
          name,
          when:
            estimateDays < 0
              ? relativeDay(current.expiresOn, today, t, language)
              : shelfLifeLabel(estimateDays, estimate, t),
          date: formatDate(current.expiresOn, language, "short"),
          count: estimate.learnedFrom,
        })
      : current.expiresOn
        ? t("flows.setDate.now", { name, date: formatDate(current.expiresOn, language, "short") })
        : name;

  return (
    <Sheet label={t("flows.setDate.title")} onClose={onClose} above={<SheetToast />}>
      <div className="flex flex-col gap-[13px] overflow-y-auto">
        <div>
          <h2 className="m-0 text-[21px] font-extrabold leading-tight">
            {t("flows.setDate.title")}
          </h2>
          <p className="mt-1 mb-0 text-sm font-semibold text-ink-2">{line}</p>
        </div>
        {total > 1 && (
          <div className="flex items-center justify-between gap-3 rounded-2xl bg-card px-3.5 py-2.5">
            <span className="text-base font-extrabold">{t("flows.setDate.howMany")}</span>
            <Stepper
              value={units}
              onChange={setUnits}
              max={total}
              fewer={t("flows.setDate.fewer")}
              more={t("flows.setDate.more")}
            />
          </div>
        )}
        {!correctingUseBy && (
          <div className="flex flex-wrap gap-1.5">
            <Choice on={picked === today} onClick={() => pick(today)}>
              {t("flows.setDate.today")}
            </Choice>
            {steps.map(({ key, label }) => (
              <Choice key={key} on={taps[key] > 0} onClick={() => step(key)}>
                {label}
                {taps[key] > 1 && <span aria-hidden="true">×{taps[key]}</span>}
              </Choice>
            ))}
          </div>
        )}
        <div className="rounded-2xl bg-card px-2.5 pt-2.5 pb-2">
          <div className="flex items-center justify-between px-0.5 pb-1">
            <button
              type="button"
              aria-label={t("flows.setDate.prevMonth")}
              onClick={() => shift(-1)}
              className="pressable flex h-9 w-11 items-center justify-center rounded-xl text-ink-3"
            >
              <Icon name="back" size={18} />
            </button>
            <span className="text-[15px] font-extrabold" aria-live="polite">
              {monthName}
            </span>
            <button
              type="button"
              aria-label={t("flows.setDate.nextMonth")}
              onClick={() => shift(1)}
              className="pressable flex h-9 w-11 items-center justify-center rounded-xl text-ink-3"
            >
              <Icon name="chevronRight" size={18} />
            </button>
          </div>
          <div className="grid grid-cols-7 justify-items-center gap-0.5">
            {grid.slice(0, 7).map((day) => (
              <span
                key={`wd-${day}`}
                aria-hidden="true"
                className="flex h-5 items-center text-[11px] font-extrabold uppercase text-ink-2"
              >
                {weekday
                  .format(new Date(`${day}T00:00:00Z`))
                  .replace(".", "")
                  .slice(0, 2)}
              </span>
            ))}
            {grid.map((day) => {
              const inMonth = day.slice(0, 7) === month.slice(0, 7);
              const on = day === picked;
              const past = day < today;
              return (
                <button
                  key={day}
                  type="button"
                  aria-pressed={on}
                  aria-label={formatDate(day, language, "long")}
                  onClick={() => pick(day)}
                  className={`flex size-10 items-center justify-center rounded-full text-[15px] font-bold ${on ? "bg-brand-ink text-canvas" : day === today ? "text-brand-ink shadow-[inset_0_0_0_1.5px_var(--color-brand)]" : past || !inMonth ? "text-ink-2 opacity-70" : "text-ink"} ${inMonth ? "" : "invisible"}`}
                >
                  {Number(day.slice(8))}
                </button>
              );
            })}
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          <Segmented
            label={t("expiry.kindLabel")}
            size="lg"
            value={dateKind}
            onChange={setDateKind}
            options={[
              {
                value: "best_before",
                label: (
                  <>
                    <Icon name="eye" size={16} />
                    {t("expiry.bestBefore")}
                  </>
                ),
              },
              {
                value: "use_by",
                className: "!text-danger-ink",
                label: (
                  <>
                    <Icon name="warn" size={16} />
                    {t("expiry.useBy")}
                  </>
                ),
              },
            ]}
          />
          <p
            className={`m-0 px-1 text-[12.5px] font-semibold leading-snug ${
              dateKind === "use_by" ? "text-danger-ink" : "text-ink-2"
            }`}
          >
            {t(dateKind === "use_by" ? "flows.setDate.useByInfo" : "flows.setDate.bestBeforeInfo")}
          </p>
        </div>
        <PrimaryButton
          disabled={
            correctingUseBy && picked === current.expiresOn && dateKind === current.dateKind
          }
          onClick={() => onSave({ expiresOn: picked, dateKind, units })}
        >
          {t("flows.setDate.save", { date: formatDate(picked, language, "short") })}
        </PrimaryButton>
        <button
          type="button"
          onClick={onClose}
          className="-mt-2 -mb-1 min-h-11 self-center rounded-xl px-2 text-sm font-extrabold text-brand-ink"
        >
          {estimate ? t("flows.setDate.keep") : t("common.cancel")}
        </button>
      </div>
    </Sheet>
  );
}
