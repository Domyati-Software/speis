import { useTranslation } from "react-i18next";
import type { State } from "../ui/changes";
import { PresetNumber } from "./SettingCard";

/** The delay the quick reminder on the "After your shop" card offers. */
export function AfterShopSetting({
  delayMinutes,
  disabled,
  onChangeDelay,
}: {
  delayMinutes: number;
  disabled: boolean;
  onChangeDelay: (minutes: number) => Promise<State>;
}) {
  const { t } = useTranslation();
  return (
    <PresetNumber
      label={t("flows.reminder.afterShopDelay")}
      presets={[30, 60, 120, 180]}
      value={delayMinutes}
      min={15}
      max={1440}
      format={(minutes) =>
        minutes % 60 === 0
          ? t("flows.reminder.afterShopPresetHours", { count: minutes / 60 })
          : t("flows.reminder.afterShopPresetMinutes", { count: minutes })
      }
      inputLabel={t("flows.reminder.afterShopCustomLabel")}
      unit={t("flows.reminder.minutesUnit")}
      disabled={disabled}
      onSave={onChangeDelay}
    />
  );
}
