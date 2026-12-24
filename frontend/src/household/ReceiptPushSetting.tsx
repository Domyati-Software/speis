import { useTranslation } from "react-i18next";
import { Segmented, SwitchRow } from "../ui/parts";

type Mode = "silent" | "sound";

/**
 * Controls whether receipt arrival and automatic eBon push notifications are sent, and whether
 * automatic eBon pushes arrive silently or with sound.
 */
export function ReceiptPushSetting({
  notifyReceipts,
  receiptPushSilent,
  busy,
  onToggle,
  onChangeSilent,
}: {
  notifyReceipts: boolean;
  receiptPushSilent: boolean;
  busy: boolean;
  onToggle: (on: boolean) => void;
  onChangeSilent: (silent: boolean) => void;
}) {
  const { t } = useTranslation();
  const mode: Mode = receiptPushSilent ? "silent" : "sound";

  return (
    <div className="overflow-hidden rounded-3xl border border-line bg-card">
      <SwitchRow
        title={t("flows.reminder.receipts")}
        line={t("flows.reminder.receiptsHint")}
        checked={notifyReceipts}
        busy={busy}
        onChange={onToggle}
      />
      {notifyReceipts && (
        <div className="flex flex-col gap-2 border-divider border-t px-3.5 py-3">
          <span className="text-note font-extrabold text-ink-2">
            {t("flows.reminder.receiptAutoLabel")}
          </span>
          <Segmented<Mode>
            label={t("flows.reminder.receiptAutoLabel")}
            value={mode}
            options={[
              { value: "silent", label: t("flows.reminder.receiptAutoSilent") },
              { value: "sound", label: t("flows.reminder.receiptAutoSound") },
            ]}
            onChange={(next) => {
              if (next !== mode) onChangeSilent(next === "silent");
            }}
          />
          <p className="m-0 text-xs font-semibold text-ink-2">
            {t("flows.reminder.receiptAutoHint")}
          </p>
        </div>
      )}
    </div>
  );
}
