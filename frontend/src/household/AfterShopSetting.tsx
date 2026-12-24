import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { SwitchRow } from "../ui/parts";

const PRESETS = [30, 60, 120, 180] as const;
const MIN_DELAY = 15;
const MAX_DELAY = 1440;

/**
 * Controls whether the "After your shop" card appears after adding a receipt, and the default
 * quick-reminder delay offered on that card (15..1440 minutes).
 */
export function AfterShopSetting({
  showAfterShop,
  delayMinutes,
  busy,
  onToggle,
  onChangeDelay,
}: {
  showAfterShop: boolean;
  delayMinutes: number;
  busy: boolean;
  onToggle: (on: boolean) => void;
  onChangeDelay: (minutes: number) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(String(delayMinutes));
  const [error, setError] = useState(false);

  useEffect(() => {
    setDraft(String(delayMinutes));
    setError(false);
  }, [delayMinutes]);

  const parsed = /^\d+$/.test(draft.trim()) ? Number(draft.trim()) : Number.NaN;
  const valid = Number.isInteger(parsed) && parsed >= MIN_DELAY && parsed <= MAX_DELAY;
  const dirty = draft.trim() !== String(delayMinutes);

  const commit = () => {
    if (!dirty) {
      setError(false);
      return;
    }
    if (!valid) {
      setError(true);
      return;
    }
    setError(false);
    onChangeDelay(parsed);
  };

  return (
    <div className="overflow-hidden rounded-3xl border border-line bg-card">
      <SwitchRow
        title={t("flows.reminder.afterShop")}
        line={t("flows.reminder.afterShopHint")}
        checked={showAfterShop}
        busy={busy}
        onChange={onToggle}
      />
      {showAfterShop && (
        <div className="flex flex-col gap-2.5 border-divider border-t px-3.5 py-3">
          <span className="text-note font-extrabold text-ink-2">
            {t("flows.reminder.afterShopDelay")}
          </span>
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((minutes) => {
              const active = delayMinutes === minutes;
              const label =
                minutes < 60
                  ? t("flows.reminder.afterShopPresetMinutes", { count: minutes })
                  : t("flows.reminder.afterShopPresetHours", { count: minutes / 60 });
              return (
                <button
                  key={minutes}
                  type="button"
                  disabled={busy}
                  aria-pressed={active}
                  onClick={() => {
                    setError(false);
                    if (!active) onChangeDelay(minutes);
                  }}
                  className={`pressable inline-flex min-h-11 items-center rounded-full border-[1.5px] px-3.5 text-sm font-bold tabular-nums disabled:opacity-50 ${active ? "border-brand-ink bg-brand-ink text-canvas" : "border-line bg-card text-ink"}`}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              commit();
            }}
          >
            <label className="field field-compact w-32">
              <input
                type="number"
                inputMode="numeric"
                min={MIN_DELAY}
                max={MAX_DELAY}
                aria-label={t("flows.reminder.afterShopCustomLabel")}
                value={draft}
                disabled={busy}
                onChange={(event) => {
                  setDraft(event.target.value);
                  setError(false);
                }}
                onBlur={commit}
                className="tabular-nums"
              />
              <span className="shrink-0 text-note font-bold text-ink-2">
                {t("flows.reminder.afterShopCustomUnit")}
              </span>
            </label>
            {dirty && (
              <button
                type="submit"
                disabled={busy || !valid}
                className="pressable action-secondary action-inline"
              >
                {t("flows.reminder.afterShopCustomSave")}
              </button>
            )}
          </form>
          {error && (
            <p role="alert" className="m-0 text-note font-semibold text-danger-ink">
              {t("flows.reminder.afterShopCustomRange")}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
