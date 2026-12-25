import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import { type Figures, formatDate, type Household } from "../ui/model";
import { AvatarStack, useLanguage, useToday } from "../ui/parts";
import { WeekStreak } from "../ui/WeekStreak";

/** Faces shown before the rest are counted. */
const FACES = 4;

/**
 * Whose page this is: the household's name and its people, with today's date and the weekly
 * streak. A brand-new household reads its first heading in `FirstRun` and gets the date alone.
 */
export function Masthead({
  household,
  figures,
  named,
}: {
  household: Household;
  figures: Figures | undefined;
  named: boolean;
}) {
  const { t } = useTranslation();
  const today = useToday();
  const language = useLanguage();
  const { members } = household;
  const names = new Intl.ListFormat(language, { type: "conjunction" }).format(
    members.map((member) => member.name),
  );
  const hidden = members.length > FACES ? members.length - (FACES - 1) : 0;
  return (
    <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      {named && (
        <div className="flex min-w-0 items-center justify-between gap-2 max-md:w-full md:justify-start md:gap-3">
          <h1 className="page-title">{household.name}</h1>
          <Link
            to="/h/$householdId/settings/$section"
            params={{ householdId: household.id, section: "members" }}
            aria-label={t("home.members", { names })}
            className="pressable -my-1.5 -mr-1.5 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full px-1.5 text-note font-extrabold text-ink-2 no-underline pointer-hover:bg-chip"
          >
            <AvatarStack members={hidden ? members.slice(0, FACES - 1) : members} />
            {hidden > 0 && <span className="ml-1">+{hidden}</span>}
          </Link>
        </div>
      )}
      <div className="flex items-center justify-between gap-3 max-md:order-first max-md:w-full">
        <time dateTime={today} className="flex items-center gap-2 text-sm font-bold text-ink-2">
          <Icon name="calendar" size={18} />
          <span className="sm:hidden">{formatDate(today, language, "short")}</span>
          <span className="hidden sm:inline">{formatDate(today, language, "long")}</span>
        </time>
        <WeekStreak figures={figures} />
      </div>
    </header>
  );
}
