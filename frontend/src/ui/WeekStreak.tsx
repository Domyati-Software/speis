import { useTranslation } from "react-i18next";
import { Icon } from "./Icon";
import { type Figures, inWeekOf } from "./model";
import { useToday } from "./parts";
import { Replay } from "./Replay";

/**
 * The household's weekly streak. It asks for nothing: any week in which someone unpacks, uses up
 * or checks something counts, and it is lit once the running week does.
 */
export function WeekStreak({ figures }: { figures: Figures | undefined }) {
  const today = useToday();
  if (!figures || figures.weekStreak < 1) return null;
  return (
    <WeekStreakPill
      weeks={figures.weekStreak}
      kept={figures.weekKept && inWeekOf(figures, today)}
    />
  );
}

function WeekStreakPill({ weeks, kept }: { weeks: number; kept: boolean }) {
  const { t } = useTranslation();
  const state = `${weeks}:${kept}`;
  const note = t(kept ? "home.streakKept" : "home.streakOpen");
  return (
    <span
      title={note}
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full py-1 pr-2.5 pl-2 text-note font-extrabold tabular-nums transition-colors duration-200 motion-reduce:duration-0 ${
        kept ? "bg-brand-soft text-brand-ink" : "bg-chip text-ink-2"
      }`}
    >
      <Replay on={state} play="pop-in" className="inline-flex">
        <Icon name="flame" size={16} />
      </Replay>
      {t("home.streak", { count: weeks })}
      <span className="sr-only"> {note}</span>
    </span>
  );
}
