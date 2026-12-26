import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import type { State } from "../ui/changes";
import { Choice } from "../ui/parts";
import { roomFor, withoutSpareZeros } from "../ui/roomFor";

/** One topic of a settings page: its switch first and, while that is on, its options below. */
export function SettingCard({ children }: { children: ReactNode }) {
  return (
    <div className="overflow-hidden rounded-3xl border border-line bg-card [&>label]:-outline-offset-3">
      {children}
    </div>
  );
}

/** One option of a topic: what it decides, the controls, and a line on what the choice does. */
export function SettingOption({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2 border-divider border-t px-3.5 py-3">
      <span className="text-note font-extrabold text-ink-2">{label}</span>
      {children}
      {hint && <p className="m-0 text-xs font-semibold text-ink-2">{hint}</p>}
    </div>
  );
}

export function parseBoundedInt(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return parsed >= min && parsed <= max ? parsed : null;
}

type NumberRange = {
  min: number;
  max: number;
  /** The accessible name of the input. */
  inputLabel: string;
  unit: string;
};

/** Types a number the presets do not offer. It stays open when it was not saved. */
export function CustomNumber({
  min,
  max,
  inputLabel,
  unit,
  initial,
  disabled,
  problem,
  onSave,
}: NumberRange & {
  initial: number;
  disabled: boolean;
  /** Why a number within the range still cannot be saved. */
  problem?: (value: number) => string | null;
  onSave: (value: number) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(String(initial));
  const value = parseBoundedInt(draft, min, max);
  const error =
    value === null ? t("flows.reminder.customRange", { min, max }) : (problem?.(value) ?? null);
  return (
    <form
      noValidate
      className="flex flex-col gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (value !== null && !error) onSave(value);
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <label className="field field-compact min-w-min flex-1">
          <input
            type="number"
            inputMode="numeric"
            min={min}
            max={max}
            aria-label={inputLabel}
            value={draft}
            disabled={disabled}
            onChange={(event) => setDraft(withoutSpareZeros(event.target.value))}
            style={{ minWidth: `calc(${roomFor("00000")} + 1rem)` }}
            className="w-0 tabular-nums"
          />
          <span className="shrink-0 whitespace-nowrap text-note font-bold text-ink-2">{unit}</span>
        </label>
        <button
          type="submit"
          disabled={disabled || error !== null}
          className="pressable action-secondary action-inline"
        >
          {t("common.save")}
        </button>
      </div>
      {error && (
        <p role="alert" className="m-0 text-note font-semibold text-danger-ink">
          {error}
        </p>
      )}
    </form>
  );
}

/** One number out of a few presets, or any other within the range. */
export function PresetNumber({
  label,
  presets,
  value,
  format,
  disabled,
  onSave,
  ...range
}: NumberRange & {
  label: string;
  presets: readonly number[];
  value: number;
  format: (value: number) => string;
  disabled: boolean;
  onSave: (value: number) => Promise<State>;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const custom = !presets.includes(value);
  const save = async (next: number) => {
    if (next === value || (await onSave(next)).kind === "saved") setEditing(false);
  };
  return (
    <SettingOption label={label}>
      <fieldset aria-label={label} className="m-0 flex min-w-0 flex-wrap gap-1.5 border-0 p-0">
        {presets.map((preset) => (
          <Choice
            key={preset}
            on={!editing && preset === value}
            disabled={disabled}
            onClick={() => void save(preset)}
          >
            {format(preset)}
          </Choice>
        ))}
        <Choice on={editing || custom} disabled={disabled} onClick={() => setEditing(!editing)}>
          {custom && !editing ? format(value) : t("flows.reminder.custom")}
        </Choice>
      </fieldset>
      {editing && (
        <CustomNumber {...range} initial={value} disabled={disabled} onSave={(n) => void save(n)} />
      )}
    </SettingOption>
  );
}
