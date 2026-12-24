import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Segmented } from "../ui/parts";

export const CHECK_PRESET_DAYS = [3, 7, 14] as const;
export const MIN_CHECK_DAYS = 1;
export const MAX_CHECK_DAYS = 60;

export function parseCustomCheckDays(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number.parseInt(trimmed, 10);
  if (value < MIN_CHECK_DAYS || value > MAX_CHECK_DAYS) return null;
  return value;
}

export function isPresetCheckDays(days: number): boolean {
  return (CHECK_PRESET_DAYS as readonly number[]).includes(days);
}

type BundlingMode = "combined" | "separate";

export function CheckReminderSetting({
  checkEveryDays,
  combineCheckWithExpiry,
  disabled,
  onChangeCadence,
  onChangeCombine,
}: {
  checkEveryDays: number;
  combineCheckWithExpiry: boolean;
  disabled: boolean;
  onChangeCadence: (days: number) => void;
  onChangeCombine: (combine: boolean) => void;
}) {
  const { t } = useTranslation();
  const isCustomValue = !isPresetCheckDays(checkEveryDays);
  const [editingCustom, setEditingCustom] = useState(false);
  const [draft, setDraft] = useState(String(checkEveryDays));

  const showCustomInput = editingCustom;
  const parsed = parseCustomCheckDays(draft);
  const mode: BundlingMode = combineCheckWithExpiry ? "combined" : "separate";

  function openCustom() {
    setDraft(String(checkEveryDays));
    setEditingCustom(true);
  }

  function submitCustom() {
    if (parsed === null) return;
    setEditingCustom(false);
    if (parsed !== checkEveryDays) onChangeCadence(parsed);
  }

  return (
    <div className="flex flex-col gap-4 rounded-3xl border border-line bg-card p-3.5">
      <div className="flex flex-col gap-2">
        <span className="text-sm font-extrabold text-ink">
          {t("flows.reminder.checkFrequency")}
        </span>
        <fieldset
          aria-label={t("flows.reminder.checkFrequency")}
          className="m-0 flex flex-wrap gap-2 border-0 p-0"
        >
          {CHECK_PRESET_DAYS.map((days) => {
            const active = !editingCustom && checkEveryDays === days;
            return (
              <button
                key={days}
                type="button"
                disabled={disabled}
                aria-pressed={active}
                onClick={() => {
                  setEditingCustom(false);
                  if (days !== checkEveryDays) onChangeCadence(days);
                }}
                className={`pressable min-h-11 rounded-full border-[1.5px] px-3.5 text-sm font-extrabold tabular-nums transition-colors disabled:opacity-50 ${
                  active
                    ? "border-brand bg-brand-soft text-brand-ink"
                    : "border-line bg-canvas text-ink-2"
                }`}
              >
                {t("flows.reminder.checkDays", { count: days })}
              </button>
            );
          })}
          <button
            type="button"
            disabled={disabled}
            aria-pressed={editingCustom || isCustomValue}
            onClick={openCustom}
            className={`pressable min-h-11 rounded-full border-[1.5px] px-3.5 text-sm font-extrabold tabular-nums transition-colors disabled:opacity-50 ${
              editingCustom || isCustomValue
                ? "border-brand bg-brand-soft text-brand-ink"
                : "border-line bg-canvas text-ink-2"
            }`}
          >
            {isCustomValue && !editingCustom
              ? t("flows.reminder.checkDays", { count: checkEveryDays })
              : t("flows.reminder.checkCustom")}
          </button>
        </fieldset>
        {showCustomInput && (
          <div className="flex items-center gap-2 pt-1">
            <label className="flex min-h-11 flex-1 items-center gap-2 rounded-2xl border border-line bg-canvas px-3 focus-within:border-focus">
              <input
                type="number"
                inputMode="numeric"
                min={MIN_CHECK_DAYS}
                max={MAX_CHECK_DAYS}
                step={1}
                disabled={disabled}
                aria-label={t("flows.reminder.checkCustomLabel")}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    submitCustom();
                  }
                }}
                className="w-full min-w-0 bg-transparent text-base font-bold tabular-nums text-ink outline-none"
              />
              <span className="shrink-0 text-xs font-bold text-ink-2">
                {t("flows.reminder.checkCustomUnit")}
              </span>
            </label>
            <button
              type="button"
              disabled={disabled || parsed === null}
              onClick={submitCustom}
              className="pressable action-secondary action-inline shrink-0 px-4 text-sm font-extrabold disabled:opacity-40"
            >
              {t("flows.reminder.checkCustomSave")}
            </button>
          </div>
        )}
        {showCustomInput && parsed === null && (
          <p className="m-0 text-xs font-semibold text-danger-ink">
            {t("flows.reminder.checkCustomRange")}
          </p>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <span className="text-sm font-extrabold text-ink">
          {t("flows.reminder.checkOnExpiryDays")}
        </span>
        <Segmented<BundlingMode>
          label={t("flows.reminder.checkOnExpiryDays")}
          value={mode}
          onChange={(next) => {
            const combine = next === "combined";
            if (combine !== combineCheckWithExpiry) onChangeCombine(combine);
          }}
          options={[
            { value: "combined", label: t("flows.reminder.checkCombined") },
            { value: "separate", label: t("flows.reminder.checkSeparate") },
          ]}
        />
        <p className="m-0 text-xs font-semibold text-ink-2">
          {t(
            combineCheckWithExpiry
              ? "flows.reminder.checkCombinedHint"
              : "flows.reminder.checkSeparateHint",
          )}
        </p>
      </div>
    </div>
  );
}
