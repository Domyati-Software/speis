import { useTranslation } from "react-i18next";
import { Segmented } from "../ui/parts";
import { SettingOption } from "./SettingCard";

/** Whether the push for an eBon added on its own arrives silently or with sound. */
export function ReceiptPushSetting({
  receiptPushSilent,
  onChangeSilent,
}: {
  receiptPushSilent: boolean;
  onChangeSilent: (silent: boolean) => void;
}) {
  const { t } = useTranslation();
  const mode = receiptPushSilent ? "silent" : "sound";
  return (
    <SettingOption
      label={t("flows.reminder.receiptAutoLabel")}
      hint={t("flows.reminder.receiptAutoHint")}
    >
      <Segmented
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
    </SettingOption>
  );
}
