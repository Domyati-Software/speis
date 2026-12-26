import { useTranslation } from "react-i18next";
import { Icon } from "./Icon";
import { Stepper } from "./Stepper";

export function SplitQuantities({
  removed,
  eaten,
  onChange,
  compact = false,
}: {
  removed: number;
  eaten: number;
  onChange: (eaten: number) => void;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className={compact ? "mt-1" : "divide-y divide-divider rounded-2xl bg-card px-3.5"}>
      {(["eaten", "discarded"] as const).map((reason) => (
        <fieldset
          key={reason}
          aria-label={t(`actions.${reason}`)}
          className={`m-0 flex min-w-0 items-center justify-between gap-2 border-0 px-0 max-[20rem]:flex-wrap ${compact ? "py-0.5" : "py-2.5"}`}
        >
          <span className={`flex items-center gap-2 font-bold ${compact ? "text-xs" : "text-sm"}`}>
            <Icon name={reason === "eaten" ? "utensils" : "bin"} size={18} />
            {t(`actions.${reason}`)}
          </span>
          <Stepper
            size={compact ? "pill" : "default"}
            value={reason === "eaten" ? eaten : removed - eaten}
            onChange={(value) => onChange(reason === "eaten" ? value : removed - value)}
            max={removed - 1}
            fewer={t("add.fewer")}
            more={t("add.more")}
          />
        </fieldset>
      ))}
    </div>
  );
}
