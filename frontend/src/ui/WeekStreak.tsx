import { useTranslation } from "react-i18next";
import { Icon } from "./Icon";
import type { Household } from "./model";
import { useChanged } from "./motion";

/**
 * The household's weekly streak. It asks for nothing: any week in which someone unpacks, uses up
 * or checks something counts, and it is lit once the running week does.
 */
export function WeekStreak({ household }: { household: Household | undefined }) {
  if (!household || household.weekStreak < 1) return null;
  return <WeekStreakPill weeks={household.weekStreak} kept={household.weekKept} />;
}

function WeekStreakPill({ weeks, kept }: { weeks: number; kept: boolean }) {
  const { t } = useTranslation();
  const state = `${weeks}:${kept}`;
  const changed = useChanged(state);
  const note = t(kept ? "home.streakKept" : "home.streakOpen");
  return (
    <span
      title={note}
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full py-1 pr-2.5 pl-2 text-[13px] font-extrabold tabular-nums transition-colors duration-200 motion-reduce:duration-0 ${
        kept ? "bg-brand-soft text-brand-ink" : "bg-chip text-ink-2"
      }`}
    >
      <Icon key={state} name="flame" size={16} className={changed ? "pop-in" : undefined} />
      {t("home.streak", { count: weeks })}
      <span className="sr-only"> {note}</span>
    </span>
  );
}
