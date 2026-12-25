import { useTranslation } from "react-i18next";
import type { State } from "../ui/changes";
import { PresetNumber } from "./SettingCard";

/** After how long in the freezer a food is mentioned, and how often it is mentioned again. */
export function FreezerReminderSetting({
  afterMonths,
  everyDays,
  disabled,
  onChangeMonths,
  onChangeDays,
}: {
  afterMonths: number;
  everyDays: number;
  disabled: boolean;
  onChangeMonths: (months: number) => Promise<State>;
  onChangeDays: (days: number) => Promise<State>;
}) {
  const { t } = useTranslation();
  return (
    <>
      <PresetNumber
        label={t("flows.reminder.freezerAfter")}
        presets={[1, 2, 3, 6]}
        value={afterMonths}
        min={1}
        max={24}
        format={(count) => t("flows.reminder.monthsOption", { count })}
        inputLabel={t("flows.reminder.freezerAfterInput")}
        unit={t("flows.reminder.monthsUnit")}
        disabled={disabled}
        onSave={onChangeMonths}
      />
      <PresetNumber
        label={t("flows.reminder.freezerEvery")}
        presets={[14, 30, 60]}
        value={everyDays}
        min={1}
        max={365}
        format={(count) => t("flows.reminder.daysOption", { count })}
        inputLabel={t("flows.reminder.freezerEveryInput")}
        unit={t("flows.reminder.daysUnit")}
        disabled={disabled}
        onSave={onChangeDays}
      />
    </>
  );
}
