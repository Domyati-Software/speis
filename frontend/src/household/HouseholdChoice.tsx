import { useTranslation } from "react-i18next";
import { Checkbox } from "../ui/parts";
import { HINT_TEXT } from "./parts";

/** Which of the member's households an assistant may use: any number, but at least one. */
export function HouseholdChoice({
  legend,
  households,
  chosen,
  onChange,
}: {
  legend: string;
  households: readonly { id: string; name: string }[];
  chosen: readonly string[];
  onChange: (chosen: string[]) => void;
}) {
  const { t } = useTranslation();
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0">
      <legend className="mb-1.5 p-0 text-sm font-bold">{legend}</legend>
      {households.map(({ id, name }) => {
        const checked = chosen.includes(id);
        return (
          <Checkbox
            key={id}
            checked={checked}
            onChange={() => onChange(checked ? chosen.filter((c) => c !== id) : [...chosen, id])}
            className={`flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-2 text-sm font-bold text-ink ${
              checked ? "border-green-line bg-brand-soft/40" : "border-line bg-canvas"
            }`}
          >
            <span className="min-w-0 flex-1 break-words">{name}</span>
          </Checkbox>
        );
      })}
      {chosen.length === 0 && <p className={HINT_TEXT}>{t("household.mcp.chooseOne")}</p>}
    </fieldset>
  );
}
