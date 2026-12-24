import { useState } from "react";
import { useTranslation } from "react-i18next";
import { SwitchRow } from "../ui/parts";

export const FREEZER_MONTH_PRESETS = [1, 2, 3, 6] as const;
export const FREEZER_DAY_PRESETS = [14, 30, 60] as const;

export function parseBoundedInt(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return parsed >= min && parsed <= max ? parsed : null;
}

function PresetRow({
  label,
  presets,
  value,
  min,
  max,
  disabled,
  formatPreset,
  formatCustom,
  customLabel,
  inputLabel,
  unit,
  saveLabel,
  onSave,
}: {
  label: string;
  presets: readonly number[];
  value: number;
  min: number;
  max: number;
  disabled: boolean;
  formatPreset: (n: number) => string;
  formatCustom: (n: number) => string;
  customLabel: string;
  inputLabel: string;
  unit: string;
  saveLabel: string;
  onSave: (next: number) => Promise<unknown>;
}) {
  const isCustom = !presets.includes(value);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(String(value));
  const parsed = parseBoundedInt(draft, min, max);
  const canSave = parsed !== null && parsed !== value && !disabled;

  function openCustom() {
    setDraft(String(value));
    setEditing((open) => !open);
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (parsed === null || parsed === value) {
      if (parsed === value) setEditing(false);
      return;
    }
    const result = await onSave(parsed);
    if (result !== undefined) setEditing(false);
  }

  return (
    <div className="border-t border-divider px-3.5 py-3">
      <div className="mb-2 text-note font-extrabold text-ink-2">{label}</div>
      <div className="flex flex-wrap gap-2">
        {presets.map((preset) => {
          const active = value === preset && !editing;
          return (
            <button
              key={preset}
              type="button"
              disabled={disabled}
              aria-pressed={active}
              onClick={() => {
                setEditing(false);
                if (value !== preset) void onSave(preset);
              }}
              className={`pressable inline-flex min-h-11 items-center rounded-full border-[1.5px] px-3.5 text-sm font-bold tabular-nums disabled:opacity-50 ${
                active
                  ? "border-brand-ink bg-brand-ink text-canvas"
                  : "border-line bg-card text-ink"
              }`}
            >
              {formatPreset(preset)}
            </button>
          );
        })}
        <button
          type="button"
          disabled={disabled}
          aria-pressed={editing || isCustom}
          aria-expanded={editing}
          onClick={openCustom}
          className={`pressable inline-flex min-h-11 items-center rounded-full border-[1.5px] px-3.5 text-sm font-bold tabular-nums disabled:opacity-50 ${
            editing || isCustom
              ? "border-brand-ink bg-brand-ink text-canvas"
              : "border-line bg-card text-ink"
          }`}
        >
          {isCustom && !editing ? formatCustom(value) : customLabel}
        </button>
      </div>
      {editing && (
        <form onSubmit={submit} className="mt-2.5 flex items-center gap-2">
          <div className="flex min-h-11 flex-1 items-center gap-2 rounded-2xl border border-line bg-canvas px-3 focus-within:border-focus focus-within:outline-2 focus-within:outline-focus">
            <input
              type="number"
              inputMode="numeric"
              min={min}
              max={max}
              step={1}
              value={draft}
              disabled={disabled}
              aria-label={inputLabel}
              onChange={(event) => setDraft(event.target.value)}
              className="w-full min-w-0 bg-transparent text-base font-bold text-ink tabular-nums outline-none"
            />
            <span className="shrink-0 text-note font-semibold text-ink-2">{unit}</span>
          </div>
          <button
            type="submit"
            disabled={!canSave}
            className="pressable action-secondary action-inline shrink-0 px-4 text-sm font-extrabold disabled:opacity-40"
          >
            {saveLabel}
          </button>
        </form>
      )}
    </div>
  );
}

export function FreezerReminderSetting({
  householdName,
  enabled,
  afterMonths,
  everyDays,
  disabled,
  onToggle,
  onChangeMonths,
  onChangeDays,
}: {
  householdName: string;
  enabled: boolean;
  afterMonths: number;
  everyDays: number;
  disabled: boolean;
  onToggle: (on: boolean) => void;
  onChangeMonths: (months: number) => Promise<unknown>;
  onChangeDays: (days: number) => Promise<unknown>;
}) {
  const { t } = useTranslation();
  return (
    <div className="overflow-hidden rounded-3xl border border-line bg-card">
      <SwitchRow
        title={t("flows.reminder.freezer")}
        line={t("flows.reminder.freezerHint", { household: householdName })}
        checked={enabled}
        busy={disabled}
        onChange={onToggle}
      />
      {enabled && (
        <>
          <PresetRow
            label={t("flows.reminder.freezerAfter")}
            presets={FREEZER_MONTH_PRESETS}
            value={afterMonths}
            min={1}
            max={24}
            disabled={disabled}
            formatPreset={(count) => t("flows.reminder.monthsOption", { count })}
            formatCustom={(count) => t("flows.reminder.monthsOption", { count })}
            customLabel={t("flows.reminder.custom")}
            inputLabel={t("flows.reminder.freezerAfterInput")}
            unit={t("flows.reminder.monthsUnit")}
            saveLabel={t("common.save")}
            onSave={onChangeMonths}
          />
          <PresetRow
            label={t("flows.reminder.freezerEvery")}
            presets={FREEZER_DAY_PRESETS}
            value={everyDays}
            min={1}
            max={365}
            disabled={disabled}
            formatPreset={(count) => t("flows.reminder.daysOption", { count })}
            formatCustom={(count) => t("flows.reminder.daysOption", { count })}
            customLabel={t("flows.reminder.custom")}
            inputLabel={t("flows.reminder.freezerEveryInput")}
            unit={t("flows.reminder.daysUnit")}
            saveLabel={t("common.save")}
            onSave={onChangeDays}
          />
        </>
      )}
    </div>
  );
}
