import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { State } from "../ui/changes";
import { Icon } from "../ui/Icon";
import { Choice } from "../ui/parts";
import { CustomNumber, SettingOption } from "./SettingCard";

export const PRESET_WARNING_DAYS = [7, 3, 2, 1, 0, -1] as const;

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
  onChange: (days: number[]) => Promise<State>;
}) {
  const { t } = useTranslation();
  const [adding, setAdding] = useState(false);

  const labelFor = (day: number) => {
    if (day === 0) return t("flows.reminder.warningDayOnDate");
    if (day === -1) return t("flows.reminder.warningDayAfter");
    return t("flows.reminder.warningDaysBefore", { count: day });
  };
  const toggle = (day: number) => {
    const next = toggleWarningDay(days, day);
    if (next) void onChange(next);
  };
  const label = t("flows.reminder.warningDaysTitle");

  return (
    <SettingOption label={label} hint={t("flows.reminder.warningDaysHint")}>
      <fieldset aria-label={label} className="m-0 flex min-w-0 flex-wrap gap-1.5 border-0 p-0">
        {PRESET_WARNING_DAYS.map((day) => {
          const on = days.includes(day);
          return (
            <Choice
              key={day}
              on={on}
              disabled={disabled || (on && days.length === 1)}
              onClick={() => toggle(day)}
            >
              {labelFor(day)}
            </Choice>
          );
        })}
        {customWarningDays(days).map((day) => (
          <Choice
            key={day}
            on
            label={t("flows.reminder.removeWarningDay", { label: labelFor(day) })}
            disabled={disabled || days.length === 1}
            onClick={() => toggle(day)}
          >
            {labelFor(day)}
            <Icon name="close" size={14} />
          </Choice>
        ))}
        <Choice on={adding} disabled={disabled} onClick={() => setAdding(!adding)}>
          {t("flows.reminder.custom")}
        </Choice>
      </fieldset>
      {adding && (
        <CustomNumber
          min={1}
          max={30}
          initial={5}
          inputLabel={t("flows.reminder.customWarningDayLabel")}
          unit={t("flows.reminder.daysUnit")}
          disabled={disabled}
          problem={(day) => (days.includes(day) ? t("flows.reminder.duplicateWarningDay") : null)}
          onSave={async (day) => {
            const { kind } = await onChange(normalizeWarningDays([...days, day]));
            if (kind === "saved") setAdding(false);
          }}
        />
      )}
    </SettingOption>
  );
}
