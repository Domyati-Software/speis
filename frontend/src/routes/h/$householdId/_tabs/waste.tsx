import { createFileRoute, Link, useCanGoBack, useRouter } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { localDate } from "../../../../data/map";
import { useFoods, useHousehold, useWaste } from "../../../../data/queries";
import { ROW } from "../../../../household/parts";
import { Icon } from "../../../../ui/Icon";
import {
  type FoodChoice,
  formatDate,
  type IsoDate,
  shortNames,
  toIsoDate,
} from "../../../../ui/model";
import {
  Avatar,
  SectionTitle,
  SkeletonList,
  Tile,
  useLanguage,
  useLotName,
  useToday,
} from "../../../../ui/parts";

export const Route = createFileRoute("/h/$householdId/_tabs/waste")({
  component: WasteLog,
});

const COLORS = { eaten: "var(--brand-ink)", frozen: "#8db5d9", thrownAway: "#e0907f" };

function monthStart(day: IsoDate, offset = 0): IsoDate {
  const [year = 2026, month = 1] = day.split("-").map(Number);
  return toIsoDate(new Date(year, month - 1 + offset, 1));
}

/** Months, oldest first, in which fewer things were thrown away than the month before. */
function streakDown(counts: readonly number[]): number {
  let streak = 0;
  for (let i = counts.length - 1; i > 0; i--) {
    if ((counts[i] ?? 0) < (counts[i - 1] ?? 0)) streak++;
    else break;
  }
  return streak;
}

function WasteLog() {
  const { t } = useTranslation();
  const { householdId } = Route.useParams();
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const language = useLanguage();
  const today = useToday();
  const current = monthStart(today);
  const [month, setMonth] = useState(current);
  const waste = useWaste(householdId, month).data;
  const foods = useFoods(householdId).data ?? [];
  const members = useHousehold(householdId).data?.members ?? [];
  const monthName = (date: IsoDate, style: "short" | "long") =>
    new Intl.DateTimeFormat(language, { month: style, timeZone: "UTC" }).format(
      new Date(`${date}T00:00:00Z`),
    );
  const food = (id: string | null) => foods.find((f) => f.id === id);
  const tally = waste?.months.at(-1)?.tally;
  const before = waste?.months.at(-2);
  const thrown = waste?.months.map((m) => m.tally.thrown_away) ?? [];
  const months = [monthStart(today, -1), current];
  const segments = tally
    ? ([
        ["eaten", tally.eaten, COLORS.eaten],
        ["frozen", tally.frozen, COLORS.frozen],
        ["thrown", tally.thrown_away, COLORS.thrownAway],
      ] as const)
    : [];

  return (
    <div className="flex flex-col gap-3 px-4 pt-[max(16px,env(safe-area-inset-top))]">
      <div className="flex items-center gap-2.5">
        <button
          type="button"
          aria-label={t("flows.waste.back")}
          onClick={() =>
            canGoBack
              ? router.history.back()
              : void router.navigate({ to: "/h/$householdId/settings", params: { householdId } })
          }
          className="pressable flex size-11 shrink-0 items-center justify-center rounded-full bg-track text-ink-3"
        >
          <Icon name="back" size={22} />
        </button>
        <h1 className="m-0 flex-1 text-2xl font-extrabold">{t("flows.waste.title")}</h1>
        <fieldset
          aria-label={t("flows.waste.month")}
          className="m-0 flex gap-[3px] rounded-xl border-0 bg-track p-[3px]"
        >
          {months.map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={month === m}
              onClick={() => setMonth(m)}
              className={`min-h-9 rounded-[9px] px-3 text-sm font-extrabold ${month === m ? "bg-thumb text-brand-ink shadow-[0_1px_3px_rgba(30,38,33,.14)]" : "text-ink-3"}`}
            >
              {monthName(m, "short").replace(".", "")}
            </button>
          ))}
        </fieldset>
      </div>

      {!waste || !tally ? (
        <SkeletonList count={4} />
      ) : (
        <>
          <section className="flex flex-col gap-2.5 rounded-[20px] bg-card p-4">
            <SectionTitle>
              {month === current ? t("flows.waste.soFar") : monthName(month, "long")}
            </SectionTitle>
            <span className="text-[22px] font-extrabold leading-tight">
              {t("flows.waste.headline", {
                eaten: tally.eaten,
                thrown: tally.thrown_away,
              })}
            </span>
            <div
              role="img"
              aria-label={t("flows.waste.bar", {
                eaten: tally.eaten,
                frozen: tally.frozen,
                thrown: tally.thrown_away,
              })}
              className="flex h-3.5 gap-[3px]"
            >
              {tally.eaten + tally.frozen + tally.thrown_away === 0 ? (
                <span className="flex-1 rounded-[7px] bg-track" />
              ) : (
                segments.map(([key, count, color]) => (
                  <span
                    key={key}
                    className="rounded-[7px]"
                    style={{ flex: count, background: color }}
                  />
                ))
              )}
            </div>
            <div className="flex flex-wrap gap-x-3.5 gap-y-1 text-[13px] font-bold text-ink-3">
              {segments.map(([key, count, color]) => (
                <span key={key} className="inline-flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="size-2.5 rounded-[3px] dark:outline dark:outline-1 dark:outline-white/20"
                    style={{ background: color }}
                  />
                  {t(`flows.waste.legend.${key}`, { count })}
                </span>
              ))}
            </div>
          </section>

          {before && (tally.thrown_away > 0 || before.tally.thrown_away > 0) && (
            <Trend
              thrown={tally.thrown_away}
              before={before.tally.thrown_away}
              beforeName={monthName(before.month, "long")}
              streak={streakDown(thrown)}
            />
          )}

          {waste.top.length > 0 && (
            <section className="flex flex-col gap-1.5">
              <SectionTitle>{t("flows.waste.top")}</SectionTitle>
              <div className="overflow-hidden rounded-2xl bg-card">
                {waste.top.map((top) => (
                  <FoodRow
                    key={top.food_id}
                    householdId={householdId}
                    food={food(top.food_id)}
                    detail={
                      top.tip === "opened"
                        ? t("flows.waste.tipOpened")
                        : t("flows.waste.tipDays", { count: top.days })
                    }
                    aside={
                      <span className="whitespace-nowrap text-sm font-extrabold text-ink-3">
                        {t("flows.waste.times", { count: top.times })}
                      </span>
                    }
                  />
                ))}
              </div>
            </section>
          )}

          <section className="flex flex-col gap-1.5">
            <SectionTitle>
              {month === current ? t("flows.waste.thisMonth") : monthName(month, "long")}
            </SectionTitle>
            {waste.entries.length === 0 ? (
              <p className="mx-1 my-0 text-sm font-semibold text-ink-2">
                {t("flows.waste.nothing")}
              </p>
            ) : (
              <div className="overflow-hidden rounded-2xl bg-card">
                {waste.entries.map((entry) => {
                  const member = members.find((m) => m.id === entry.user_id);
                  return (
                    <FoodRow
                      key={entry.id}
                      householdId={householdId}
                      food={food(entry.food_id)}
                      variant={entry.variant}
                      units={entry.units}
                      detail={`${formatDate(localDate(entry.occurred_at), language, "short")} · ${t("flows.waste.thrownAway")}`}
                      aside={member && <Avatar member={member} />}
                    />
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function FoodRow({
  householdId,
  food,
  variant = null,
  units = 1,
  detail,
  aside,
}: {
  householdId: string;
  food: FoodChoice | undefined;
  variant?: string | null;
  units?: number;
  detail: string;
  aside: ReactNode;
}) {
  const lotName = useLotName();
  const label = food ? lotName(food, variant) : "?";
  const content = (
    <>
      <Tile
        short={food?.short ?? shortNames("?")}
        icon={food?.icon ?? null}
        tile={food?.tile ?? "grey"}
        size="md"
        homemade={food?.homemade}
        count={units}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-bold">{label}</span>
        <span className="block truncate text-xs font-semibold text-ink-2">{detail}</span>
      </span>
      {aside}
    </>
  );
  if (!food) return <div className={`${ROW} py-2`}>{content}</div>;
  return (
    <Link
      to="/h/$householdId/food/$foodId"
      params={{ householdId, foodId: food.id }}
      className={`pressable ${ROW} py-2 text-ink no-underline`}
    >
      {content}
    </Link>
  );
}

function Trend({
  thrown,
  before,
  beforeName,
  streak,
}: {
  thrown: number;
  before: number;
  beforeName: string;
  streak: number;
}) {
  const { t } = useTranslation();
  const fewer = thrown < before;
  const text = fewer
    ? [
        t("flows.waste.fewer", { count: before - thrown, month: beforeName }),
        streak >= 2 ? t("flows.waste.streak", { count: streak }) : "",
        t("flows.waste.niceWork"),
      ]
        .filter(Boolean)
        .join(" ")
    : thrown === before
      ? t("flows.waste.same", { month: beforeName })
      : t("flows.waste.more", { count: thrown - before, month: beforeName });
  return (
    <div
      className={`flex items-center gap-2.5 rounded-2xl px-3.5 py-3 text-sm font-bold ${fewer ? "bg-brand-soft text-brand-ink" : "bg-track text-ink-3"}`}
    >
      <Icon name="chart" size={20} className="shrink-0" />
      <span>{text}</span>
    </div>
  );
}
