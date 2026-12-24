import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import { PrimaryButton } from "../ui/parts";
import { Sheet } from "../ui/Sheet";

export const PRESET_WARNING_DAYS = [7, 3, 2, 1, 0, -1] as const;
export const MIN_CUSTOM_WARNING_DAY = 1;
export const MAX_CUSTOM_WARNING_DAY = 30;

const PRESET_SET = new Set<number>(PRESET_WARNING_DAYS);

export function normalizeWarningDays(days: readonly number[]): number[] {
  return [...new Set(days)].sort((a, b) => b - a);
}

/** Toggles a warning day, returning null if removing it would leave no active days. */
export function toggleWarningDay(days: readonly number[], day: number): number[] | null {
  if (days.includes(day)) {
    const next = days.filter((value) => value !== day);
    return next.length > 0 ? normalizeWarningDays(next) : null;
  }
  return normalizeWarningDays([...days, day]);
}

export function parseCustomWarningDay(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  if (value < MIN_CUSTOM_WARNING_DAY || value > MAX_CUSTOM_WARNING_DAY) return null;
  return value;
}

export function customWarningDays(days: readonly number[]): number[] {
  return normalizeWarningDays(days.filter((day) => !PRESET_SET.has(day)));
}

export function ExpiryWarningDays({
  days,
  disabled,
  onChange,
}: {
  days: number[];
  disabled: boolean;
  onChange: (days: number[]) => boolean | Promise<boolean>;
}) {
  const { t } = useTranslation();
  const [adding, setAdding] = useState(false);
  const [customInput, setCustomInput] = useState("5");

  const parsedCustom = parseCustomWarningDay(customInput);
  const duplicate = parsedCustom !== null && days.includes(parsedCustom);
  const customDays = customWarningDays(days);

  const labelFor = (day: number) => {
    if (day === 0) return t("flows.reminder.warningDayOnDate");
    if (day === -1) return t("flows.reminder.warningDayAfter");
    return t("flows.reminder.warningDaysBefore", { count: day });
  };

  const toggle = (day: number) => {
    const next = toggleWarningDay(days, day);
    if (next) void onChange(next);
  };

  return (
    <fieldset
      disabled={disabled}
      aria-label={t("flows.reminder.warningDaysTitle")}
      className="m-0 flex min-w-0 flex-col gap-2 border-0 bg-card p-3 pt-1 disabled:opacity-50"
    >
      <div className="flex flex-wrap gap-1.5">
        {PRESET_WARNING_DAYS.map((day) => {
          const active = days.includes(day);
          const locked = active && days.length === 1;
          return (
            <button
              type="button"
              key={day}
              aria-pressed={active}
              disabled={locked}
              onClick={() => toggle(day)}
              className={`pressable inline-flex min-h-11 items-center gap-1.5 rounded-xl border-[1.5px] px-3 py-2 text-sm font-bold tabular-nums disabled:opacity-60 ${
                active ? "border-brand bg-brand-soft text-brand-ink" : "border-line text-ink-2"
              }`}
            >
              {active && <Icon name="check" size={14} />}
              {labelFor(day)}
            </button>
          );
        })}
        {customDays.map((day) => {
          const locked = days.length === 1;
          return (
            <button
              type="button"
              key={day}
              aria-pressed={true}
              aria-label={t("flows.reminder.removeWarningDay", { label: labelFor(day) })}
              disabled={locked}
              onClick={() => toggle(day)}
              className="pressable inline-flex min-h-11 items-center gap-1.5 rounded-xl border-[1.5px] border-brand bg-brand-soft px-3 py-2 text-sm font-bold tabular-nums text-brand-ink disabled:opacity-60"
            >
              <Icon name="check" size={14} />
              {labelFor(day)}
              {!locked && <Icon name="close" size={14} />}
            </button>
          );
        })}
      </div>
      <button
        type="button"
        className="pressable action-text gap-2 -mx-2"
        onClick={() => {
          setCustomInput("5");
          setAdding(true);
        }}
      >
        <Icon name="plus" size={18} />
        {t("flows.reminder.addCustomWarningDay")}
      </button>
      {adding && (
        <Sheet title={t("flows.reminder.addCustomWarningDay")} onClose={() => setAdding(false)}>
          <div className="flex flex-col gap-4 p-4">
            <label className="flex flex-col gap-1.5 text-sm font-bold text-ink">
              {t("flows.reminder.customWarningDayLabel")}
              <input
                type="number"
                inputMode="numeric"
                min={MIN_CUSTOM_WARNING_DAY}
                max={MAX_CUSTOM_WARNING_DAY}
                value={customInput}
                onChange={(event) => setCustomInput(event.target.value)}
                className="min-h-12 rounded-xl border-[1.5px] border-brand bg-card px-3 py-2 text-xl font-extrabold tabular-nums text-ink"
              />
            </label>
            <p className="m-0 text-xs font-semibold text-ink-2">
              {t("flows.reminder.customWarningDayHint")}
            </p>
            {duplicate && (
              <p role="alert" className="m-0 text-center text-sm font-bold text-ink">
                {t("flows.reminder.duplicateWarningDay")}
              </p>
            )}
            <PrimaryButton
              disabled={parsedCustom === null || duplicate}
              onClick={async () => {
                if (parsedCustom === null) return;
                const next = normalizeWarningDays([...days, parsedCustom]);
                if (await onChange(next)) setAdding(false);
              }}
            >
              {t("common.save")}
            </PrimaryButton>
          </div>
        </Sheet>
      )}
    </fieldset>
  );
}
