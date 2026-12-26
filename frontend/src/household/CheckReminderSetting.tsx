import { useTranslation } from "react-i18next";
import type { State } from "../ui/changes";
import { Segmented } from "../ui/parts";
import { PresetNumber, SettingOption } from "./SettingCard";

/** How often the fridge check comes, and whether it joins an expiry reminder on the same day. */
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
  onChangeCadence: (days: number) => Promise<State>;
  onChangeCombine: (combine: boolean) => void;
}) {
  const { t } = useTranslation();
  const mode = combineCheckWithExpiry ? "combined" : "separate";
  return (
    <>
      <PresetNumber
        label={t("flows.reminder.checkFrequency")}
        presets={[3, 7, 14]}
        value={checkEveryDays}
        min={1}
        max={60}
        format={(count) => t("flows.reminder.daysOption", { count })}
        inputLabel={t("flows.reminder.checkCustomLabel")}
        unit={t("flows.reminder.daysUnit")}
        disabled={disabled}
        onSave={onChangeCadence}
      />
      <SettingOption
        label={t("flows.reminder.checkOnExpiryDays")}
        hint={t(
          combineCheckWithExpiry
            ? "flows.reminder.checkCombinedHint"
            : "flows.reminder.checkSeparateHint",
        )}
      >
        <Segmented
          label={t("flows.reminder.checkOnExpiryDays")}
          value={mode}
          onChange={(next) => {
            if (next !== mode) onChangeCombine(next === "combined");
          }}
          options={[
            { value: "combined", label: t("flows.reminder.checkCombined") },
            { value: "separate", label: t("flows.reminder.checkSeparate") },
          ]}
        />
      </SettingOption>
    </>
  );
}
