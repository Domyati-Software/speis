import { useTranslation } from "react-i18next";
import { HomeIconBadge } from "../ui/HomeIcon";
import type { HouseholdRef } from "../ui/model";
import { Checkbox } from "../ui/parts";
import { HINT_TEXT } from "./parts";

/** Which of the member's households an assistant may use: any number, but at least one. */
export function HouseholdChoice({
  households,
  chosen,
  onChange,
}: {
  households: readonly HouseholdRef[];
  chosen: readonly string[];
  onChange: (chosen: string[]) => void;
}) {
  const { t } = useTranslation();
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0">
      <legend className="mb-1.5 p-0 text-sm font-bold">{t("household.mcp.choose")}</legend>
      {households.map(({ id, name, icon, members }) => {
        const checked = chosen.includes(id);
        return (
          <Checkbox
            key={id}
            checked={checked}
            onChange={() => onChange(checked ? chosen.filter((c) => c !== id) : [...chosen, id])}
            className={`flex min-h-14 cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-2 text-sm font-bold text-ink ${
              checked ? "border-green-line bg-brand-soft/40" : "border-line bg-canvas"
            }`}
          >
            <span className="min-w-0 flex-1">
              <span className="block break-words">{name}</span>
              <span className="block text-xs font-semibold text-ink-2">
                {t("household.mcp.memberCount", { count: members })}
              </span>
            </span>
            <HomeIconBadge icon={icon} size="sm" />
          </Checkbox>
        );
      })}
      {chosen.length === 0 && <p className={HINT_TEXT}>{t("household.mcp.chooseOne")}</p>}
    </fieldset>
  );
}
