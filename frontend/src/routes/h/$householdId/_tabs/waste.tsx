import { createFileRoute, Link, useCanGoBack, useRouter } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { localDate } from "../../../../data/map";
import { useFoods, useHousehold, useImpact } from "../../../../data/queries";
import { ROW } from "../../../../household/parts";
import { Icon } from "../../../../ui/Icon";
import { formatMoney, formatWastedMoney } from "../../../../ui/impactFormat";
import { type FoodChoice, formatDate, type IsoDate, shortNames } from "../../../../ui/model";
import {
  Avatar,
  SectionTitle,
  SkeletonList,
  Tile,
  useLanguage,
  useLotName,
} from "../../../../ui/parts";

export const Route = createFileRoute("/h/$householdId/_tabs/waste")({
  component: ImpactPage,
});

type ImpactRange = "month" | "3m" | "year";

const SAVE_LABELS = {
  use_up: "flows.impact.savedEaten",
  freeze: "flows.impact.savedFrozen",
  avoid_duplicate: "flows.impact.savedAvoided",
} as const;

const COLORS = { eaten: "var(--brand-ink)", frozen: "#8db5d9", thrownAway: "#e0907f" };

/** Months, oldest first, in which fewer things were thrown away than the month before. */
function streakDown(counts: readonly number[]): number {
  let streak = 0;
  for (let i = counts.length - 1; i > 0; i--) {
    if ((counts[i] ?? 0) < (counts[i - 1] ?? 0)) streak++;
    else break;
  }
  return streak;
}

function ImpactPage() {
  const { t } = useTranslation();
  const { householdId } = Route.useParams();
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const language = useLanguage();

  const [range, setRange] = useState<ImpactRange>("month");
  const [selectedMonthIdx, setSelectedMonthIdx] = useState<number>(5);
  const [showMethod, setShowMethod] = useState(false);
  const impact = useImpact(householdId, range).data;
  const foods = useFoods(householdId).data ?? [];
  const members = useHousehold(householdId).data?.members ?? [];

  const monthName = (date: IsoDate, style: "short" | "long") =>
    new Intl.DateTimeFormat(language, { month: style, timeZone: "UTC" }).format(
      new Date(`${date}T00:00:00Z`),
    );
  const food = (id: string | null) => foods.find((f) => f.id === id);

  const tally = impact?.tally;
  const totalOutcomes = tally ? tally.eaten + tally.frozen + tally.thrown_away : 0;
  const usagePct =
    tally && totalOutcomes > 0
      ? Math.round(((tally.eaten + tally.frozen) / totalOutcomes) * 100)
      : 0;
  const currentMonthTally = impact?.months.at(-1)?.tally;
  const before = impact?.months.at(-2);
  const thrown = impact?.months.map((m) => m.tally.thrown_away) ?? [];
  const segments = tally
    ? ([
        ["eaten", tally.eaten, COLORS.eaten],
        ["frozen", tally.frozen, COLORS.frozen],
        ["thrown", tally.thrown_away, COLORS.thrownAway],
      ] as const)
    : [];

  const hasEstimates = (impact?.estimated_count ?? 0) > 0;
  const maxTrendCents = impact
    ? Math.max(100, ...impact.months.map((m) => Math.max(m.saved_cents, m.wasted_cents)))
    : 100;
  const activeMonth = impact?.months[selectedMonthIdx] ?? impact?.months.at(-1);
  return (
    <div className="tab-page mx-auto max-w-2xl">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            aria-label={t("flows.waste.back")}
            onClick={() =>
              canGoBack
                ? router.history.back()
                : void router.navigate({ to: "/h/$householdId/settings", params: { householdId } })
            }
            className="pressable flex size-10 shrink-0 items-center justify-center rounded-full bg-track text-ink-3"
          >
            <Icon name="back" size={20} />
          </button>
          <h1 className="m-0 min-w-0 text-[20px] font-extrabold leading-tight">
            {t("flows.impact.title")}
          </h1>
        </div>
        <fieldset
          aria-label={t("flows.impact.rangeLabel")}
          className="m-0 flex shrink-0 gap-[2px] rounded-xl border-0 bg-track p-[3px]"
        >
          {(
            [
              ["month", t("flows.impact.rangeMonth")],
              ["3m", t("flows.impact.range3m")],
              ["year", t("flows.impact.rangeYear")],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={range === key}
              onClick={() => setRange(key)}
              className={`min-h-10 rounded-[9px] px-2.5 text-xs font-extrabold ${range === key ? "bg-thumb text-brand-ink shadow-[0_1px_3px_rgba(30,38,33,.14)]" : "text-ink-3"}`}
            >
              {label}
            </button>
          ))}
        </fieldset>
      </div>

      {!impact || !tally ? (
        <SkeletonList count={4} />
      ) : (
        <>
          <section className="flex flex-col gap-3 rounded-[22px] bg-[#1f4d36] p-4 text-white">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-extrabold uppercase tracking-[0.04em] text-[#cfe3d5]">
                {t("flows.impact.rescuedKicker")}
              </span>
              <button
                type="button"
                onClick={() => setShowMethod(true)}
                className="pressable rounded-full bg-white/15 px-2.5 py-1 text-xs font-bold text-[#e2ece3]"
              >
                ~ {t("flows.impact.howCalculated")}
              </button>
            </div>

            {impact.rescued_items > 0 ? (
              <>
                <div>
                  <div className="text-[28px] font-extrabold leading-tight tabular-nums">
                    {formatMoney(impact.rescued_cents, impact.currency, language, hasEstimates)}
                  </div>
                  <div className="mt-1 text-xs font-bold text-[#cfe3d5]">
                    {t("flows.impact.saved")}
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-[#e2ece3]">
                  <span>{t("flows.impact.rescuedItems", { count: impact.rescued_items })}</span>
                </div>
              </>
            ) : (
              <p className="m-0 text-sm font-semibold text-[#e2ece3]">
                {t("flows.impact.emptyHero")}
              </p>
            )}
          </section>
          {before &&
            currentMonthTally &&
            (currentMonthTally.thrown_away > 0 || before.tally.thrown_away > 0) && (
              <Trend
                thrown={currentMonthTally.thrown_away}
                before={before.tally.thrown_away}
                beforeName={monthName(before.month as IsoDate, "long")}
                streak={streakDown(thrown)}
              />
            )}

          <section className="flex flex-col gap-2.5 rounded-[20px] bg-card p-4">
            <SectionTitle>{t("flows.impact.usageTitle")}</SectionTitle>
            <span className="text-[20px] font-extrabold leading-tight">
              {totalOutcomes > 0
                ? t("flows.impact.usageHeadline", { pct: usagePct })
                : t("flows.waste.headline", {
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
              {totalOutcomes === 0 ? (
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

          {impact.months.some((m) => m.saved_cents > 0 || m.wasted_cents > 0) && (
            <section className="flex flex-col gap-3 rounded-[20px] bg-card p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <SectionTitle>{t("flows.impact.trendTitle")}</SectionTitle>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-bold text-ink-2">
                  <span className="inline-flex items-center gap-1">
                    <span className="size-2 rounded-full bg-brand" />
                    {t("flows.impact.trendSaved")}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="size-2 rounded-full bg-[#e0907f]" />
                    {t("flows.impact.trendWasted")}
                  </span>
                </div>
              </div>
              <div className="grid h-28 grid-cols-6 items-end gap-2 pt-2">
                {impact.months.map((m, idx) => {
                  const savedH =
                    m.saved_cents > 0
                      ? Math.max(10, Math.round((m.saved_cents / maxTrendCents) * 80))
                      : 4;
                  const wastedH =
                    m.wasted_cents > 0
                      ? Math.max(8, Math.round((m.wasted_cents / maxTrendCents) * 80))
                      : 4;
                  const active = idx === selectedMonthIdx;
                  return (
                    <button
                      key={m.month}
                      type="button"
                      onClick={() => setSelectedMonthIdx(idx)}
                      className="flex flex-col items-center gap-1.5"
                    >
                      <span className="flex h-[82px] items-end gap-1">
                        <span
                          className="w-3 rounded-t-md bg-brand transition-opacity"
                          style={{ height: `${savedH}px`, opacity: active ? 1 : 0.45 }}
                        />
                        <span
                          className="w-2.5 rounded-t-md bg-[#e0907f] transition-opacity"
                          style={{ height: `${wastedH}px`, opacity: active ? 1 : 0.45 }}
                        />
                      </span>
                      <span className={`text-xs font-bold ${active ? "text-ink" : "text-ink-2"}`}>
                        {monthName(m.month as IsoDate, "short").replace(".", "")}
                      </span>
                    </button>
                  );
                })}
              </div>
              {activeMonth && (
                <div className="flex flex-col gap-1 rounded-xl bg-canvas px-3 py-2 text-xs font-bold">
                  <span className="font-extrabold text-ink">
                    {monthName(activeMonth.month as IsoDate, "long")}
                  </span>
                  <div className="flex items-center justify-between gap-2 tabular-nums">
                    <span className="text-brand-ink">
                      {t("flows.impact.trendSaved")}:{" "}
                      {formatMoney(activeMonth.saved_cents, impact.currency, language, true)}
                    </span>
                    <span className="text-danger-ink">
                      {t("flows.impact.trendWasted")}:{" "}
                      {formatMoney(activeMonth.wasted_cents, impact.currency, language, true)}
                    </span>
                  </div>
                </div>
              )}
            </section>
          )}

          {impact.biggest_saves.length > 0 && (
            <section className="flex flex-col gap-1.5">
              <SectionTitle>{t("flows.impact.biggestSaves")}</SectionTitle>
              <div className="overflow-hidden rounded-2xl bg-card">
                {impact.biggest_saves.map((save) => (
                  <FoodRow
                    key={save.id}
                    householdId={householdId}
                    food={food(save.food_id)}
                    variant={save.variant}
                    units={save.units}
                    detail={`${formatDate(localDate(save.occurred_at), language, "short")} · ${t(SAVE_LABELS[save.kind])}`}
                    aside={
                      <span className="shrink-0 text-right">
                        <span className="block whitespace-nowrap text-sm font-extrabold tabular-nums text-brand-ink">
                          {formatMoney(save.value_cents, impact.currency, language, !save.exact)}
                        </span>
                        <span className="block whitespace-nowrap text-[11px] font-bold text-ink-2">
                          {save.exact ? t("flows.impact.exactTag") : t("flows.impact.estTag")}
                        </span>
                      </span>
                    }
                  />
                ))}
              </div>
            </section>
          )}

          {impact.top_wasted.length > 0 && (
            <section className="flex flex-col gap-1.5">
              <SectionTitle>{t("flows.waste.top")}</SectionTitle>
              <div className="overflow-hidden rounded-2xl bg-card">
                {impact.top_wasted.map((top) => (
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
                      <span className="shrink-0 text-right">
                        {top.wasted_cents > 0 && (
                          <span className="block whitespace-nowrap text-sm font-extrabold tabular-nums text-danger-ink">
                            {formatWastedMoney(
                              top.wasted_cents,
                              impact.currency,
                              language,
                              !top.exact,
                            )}
                          </span>
                        )}
                        <span className="block whitespace-nowrap text-xs font-extrabold text-ink-3">
                          {t("flows.waste.times", { count: top.times })}
                        </span>
                      </span>
                    }
                  />
                ))}
              </div>
            </section>
          )}

          <section className="flex flex-col gap-1.5">
            <SectionTitle>
              {range === "month" ? t("flows.waste.thisMonth") : t("flows.waste.title")}
            </SectionTitle>
            {impact.entries.length === 0 ? (
              <p className="mx-1 my-0 text-sm font-semibold text-ink-2">
                {t("flows.waste.nothing")}
              </p>
            ) : (
              <div className="overflow-hidden rounded-2xl bg-card">
                {impact.entries.map((entry) => {
                  const member = members.find((m) => m.id === entry.user_id);
                  return (
                    <FoodRow
                      key={entry.id}
                      householdId={householdId}
                      food={food(entry.food_id)}
                      variant={entry.variant}
                      units={entry.units}
                      detail={`${formatDate(localDate(entry.occurred_at), language, "short")} · ${t("flows.waste.thrownAway")}`}
                      aside={
                        <span className="inline-flex shrink-0 items-center gap-2">
                          {entry.wasted_cents > 0 && (
                            <span className="whitespace-nowrap text-xs font-extrabold tabular-nums text-danger-ink">
                              {formatWastedMoney(
                                entry.wasted_cents,
                                impact.currency,
                                language,
                                !entry.exact,
                              )}
                            </span>
                          )}
                          {member && <Avatar member={member} />}
                        </span>
                      }
                    />
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}

      {showMethod && (
        <div className="fixed inset-0 z-50 flex items-end justify-center p-3">
          <button
            type="button"
            aria-label={t("flows.impact.sheetClose")}
            onClick={() => setShowMethod(false)}
            className="fixed inset-0 border-0 bg-black/45 p-0"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="impact-method-title"
            className="relative z-10 flex max-h-full w-full max-w-md flex-col gap-3.5 overflow-y-auto rounded-[26px] bg-card p-5 shadow-xl"
          >
            <div>
              <h2 id="impact-method-title" className="m-0 text-lg font-extrabold">
                {t("flows.impact.sheetTitle")}
              </h2>
              <p className="mt-1 mb-0 text-xs font-semibold text-ink-2">
                {t("flows.impact.sheetIntro")}
              </p>
            </div>
            <div className="flex flex-col gap-2.5">
              {(
                [
                  ["rule1Title", "rule1Body"],
                  ["duplicateTitle", "duplicateBody"],
                  ["rule2Title", "rule2Body"],
                ] as const
              ).map(([titleKey, bodyKey]) => (
                <div key={titleKey} className="rounded-2xl bg-canvas p-3">
                  <div className="text-xs font-extrabold text-brand-ink">
                    {t(`flows.impact.${titleKey}`)}
                  </div>
                  <p className="mt-1 mb-0 text-xs font-semibold text-ink-2">
                    {t(`flows.impact.${bodyKey}`)}
                  </p>
                </div>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setShowMethod(false)}
              className="pressable min-h-12 w-full rounded-2xl bg-brand text-sm font-extrabold text-white"
            >
              {t("flows.impact.sheetClose")}
            </button>
          </div>
        </div>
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
        variant={variant}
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
