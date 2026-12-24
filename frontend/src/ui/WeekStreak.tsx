import { useTranslation } from "react-i18next";
import { Icon } from "./Icon";
import type { Household } from "./model";

/**
 * The household's weekly streak. It asks for nothing: any week in which someone unpacks, uses up
 * or checks something counts, and it is lit once the running week does.
 */
export function WeekStreak({ household }: { household: Household | undefined }) {
  const { t } = useTranslation();
  if (!household || household.weekStreak < 1) return null;
  const note = t(household.weekKept ? "home.streakKept" : "home.streakOpen");
  return (
    <span
      title={note}
      className={`flex items-center gap-1 rounded-full py-1 pr-2.5 pl-2 text-sm font-extrabold tabular-nums ${
        household.weekKept ? "bg-brand-soft text-brand-ink" : "bg-chip text-ink-2"
      }`}
    >
      <Icon name="flame" size={16} />
      {t("home.streak", { count: household.weekStreak })}
      <span className="sr-only"> {note}</span>
    </span>
  );
}
