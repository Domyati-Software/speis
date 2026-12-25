import { createFileRoute, Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { setShelfLifeCommand } from "../../../../data/commands";
import { localDate } from "../../../../data/map";
import { useFoodMap, useHousehold, useImpact } from "../../../../data/queries";
import { ShareSavings } from "../../../../share/ShareSavings";
import { Icon } from "../../../../ui/Icon";
import {
  formatMoney,
  formatMonthName,
  formatWastedMoney,
  usagePercent,
} from "../../../../ui/impactFormat";
import { type FoodChoice, formatDate, type IsoDate, shortNames } from "../../../../ui/model";
import { Back, TabPage } from "../../../../ui/Page";
import {
  Avatar,
  SectionTitle,
  Segmented,
  SkeletonList,
  Tile,
  useLanguage,
  useLotName,
  useName,
} from "../../../../ui/parts";
import { EmptyMosaic, RescuedMosaic } from "../../../../ui/RescuedMosaic";
import { endsThisMonth, rescuedPeriod, rescuedSummary } from "../../../../ui/rescued";
import { Sheet } from "../../../../ui/Sheet";
import { Spending } from "../../../../ui/Spending";
import { useUndoable } from "../../../../ui/toast";
import { type ShelfLifeFix, shorterShelfLife } from "../../../../ui/wasteFix";

export const Route = createFileRoute("/h/$householdId/_tabs/waste")({
  component: ImpactPage,
});

type ImpactRange = "month" | "3m" | "year";

const SAVE_LABELS = {
  use_up: "flows.impact.savedEaten",
  freeze: "flows.impact.savedFrozen",
  avoid_duplicate: "flows.impact.savedAvoided",
} as const;

const COLORS = {
  eaten: "var(--brand-ink)",
  frozen: "var(--chart-frozen)",
  thrownAway: "var(--chart-discarded)",
};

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
  const language = useLanguage();

  const [range, setRange] = useState<ImpactRange>("month");
  const [selectedMonthIdx, setSelectedMonthIdx] = useState<number>(5);
  const [showMethod, setShowMethod] = useState(false);
  const impact = useImpact(householdId, range).data;
  const foods = useFoodMap(householdId);
  const household = useHousehold(householdId).data;
  const members = household?.members ?? [];
  const locations = household?.locations ?? [];

  const monthName = (date: IsoDate, style: "short" | "long") =>
    formatMonthName(date, language, style);
  const food = (id: string | null) => (id ? foods?.get(id) : undefined);

  const tally = impact?.tally;
  const totalOutcomes = tally ? tally.eaten + tally.frozen + tally.thrown_away : 0;
  const usagePct = tally ? usagePercent(tally) : null;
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
  const rescued = impact && rescuedPeriod(impact, foods ?? new Map());
  const summary = rescued && rescuedSummary(rescued, t, language);
  const activeMonth = impact?.months[selectedMonthIdx] ?? impact?.months.at(-1);
  return (
    <TabPage width="narrow">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Back
            householdId={householdId}
            to="/h/$householdId/settings"
            label={t("flows.waste.back")}
          />
          <h1 className="detail-title">{t("flows.impact.title")}</h1>
        </div>
        <div className="w-full sm:w-auto sm:min-w-72">
          <Segmented
            label={t("flows.impact.rangeLabel")}
            value={range}
            options={[
              { value: "month", label: t("flows.impact.rangeMonth") },
              { value: "3m", label: t("flows.impact.range3m") },
              { value: "year", label: t("flows.impact.rangeYear") },
            ]}
            onChange={setRange}
          />
        </div>
      </div>

      {!impact || !tally || !rescued || !summary ? (
        <SkeletonList count={4} />
      ) : (
        <>
          <section className="flex flex-col gap-3 surface-report p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-extrabold uppercase tracking-[0.04em] text-on-forest">
                {t("flows.impact.rescuedKicker")}
              </span>
              <button
                type="button"
                onClick={() => setShowMethod(true)}
                className="pressable -my-1 min-h-11 rounded-full bg-white/15 px-3 py-1 text-xs font-bold text-on-forest"
              >
                ~ {t("flows.impact.howCalculated")}
              </button>
            </div>

            <div className="flex flex-col gap-3 sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] sm:grid-rows-[auto_1fr] sm:gap-x-6">
              <div className="flex min-w-0 flex-col gap-3">
                {impact.rescued_items > 0 && (
                  <div>
                    <div className="app-display text-display-lg tabular-nums sm:text-display-xl">
                      {formatMoney(impact.rescued_cents, impact.currency, language, hasEstimates)}
                    </div>
                    <div className="mt-1 text-xs font-bold text-on-forest">
                      {t("flows.impact.saved")}
                    </div>
                  </div>
                )}
                <div className="flex flex-col gap-0.5 text-sm font-semibold text-on-forest">
                  <h2 className="m-0 text-base font-extrabold text-white">{summary.headline}</h2>
                  {summary.detail && <span>{summary.detail}</span>}
                </div>
              </div>
              <div className="relative empty:hidden sm:col-start-2 sm:row-span-2 sm:row-start-1">
                {impact.rescued_items > 0 ? (
                  <RescuedMosaic foods={rescued.foods} />
                ) : (
                  <EmptyMosaic />
                )}
              </div>
              <div className="flex min-w-0 flex-col gap-0.5 text-sm font-semibold text-on-forest [overflow-wrap:anywhere] empty:hidden">
                {impact.rescued_items === 0 && <span>{t("flows.impact.emptyHero")}</span>}
                {/* The mosaic lists the foods for a screen reader, with how many of each. */}
                {summary.names && <span aria-hidden="true">{summary.names}</span>}
                {summary.avoided && <span>{summary.avoided}</span>}
              </div>
            </div>
            {impact.rescued_items > 0 && <ShareSavings report={impact} foods={foods} />}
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

          <section className="flex flex-col gap-2.5 rounded-3xl border border-line bg-card p-4">
            <SectionTitle>{t("flows.impact.usageTitle")}</SectionTitle>
            <span className="text-xl font-extrabold leading-tight">
              {usagePct !== null
                ? t("flows.impact.usageHeadline", { pct: usagePct })
                : t("flows.waste.headline", {
                    eaten: tally.eaten,
                    thrown: tally.thrown_away,
                  })}
            </span>
            <div className="flex items-center gap-5">
              <div
                role="img"
                aria-label={t("flows.waste.bar", {
                  eaten: tally.eaten,
                  frozen: tally.frozen,
                  thrown: tally.thrown_away,
                })}
                className="grid size-24 shrink-0 place-items-center rounded-full sm:size-28"
                style={{
                  background: totalOutcomes
                    ? `conic-gradient(${COLORS.eaten} 0 ${(100 * tally.eaten) / totalOutcomes}%, ${COLORS.frozen} 0 ${(100 * (tally.eaten + tally.frozen)) / totalOutcomes}%, ${COLORS.thrownAway} 0)`
                    : "var(--chip)",
                }}
              >
                <span className="grid size-[72%] place-items-center rounded-full bg-card text-brand-ink">
                  <Icon name="leaf" size={30} />
                </span>
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-2 text-sm font-bold text-ink-3 tabular-nums">
                {segments.map(([key, count, color]) => (
                  <span
                    key={key}
                    className="inline-flex items-center gap-2 [overflow-wrap:anywhere]"
                  >
                    <span
                      aria-hidden="true"
                      className="size-3 shrink-0 rounded-full"
                      style={{ background: color }}
                    />
                    {t(`flows.waste.legend.${key}`, { count })}
                  </span>
                ))}
              </div>
            </div>
          </section>

          {impact.months.some((m) => m.saved_cents > 0 || m.wasted_cents > 0) && (
            <section className="flex flex-col gap-3 rounded-3xl border border-line bg-card p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <SectionTitle>{t("flows.impact.trendTitle")}</SectionTitle>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-bold text-ink-2">
                  <span className="inline-flex items-center gap-1">
                    <span className="size-2 rounded-full bg-brand" />
                    {t("flows.impact.trendSaved")}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="size-2 rounded-full bg-chart-discarded" />
                    {t("flows.impact.trendWasted")}
                  </span>
                </div>
              </div>
              <div className="grid grid-cols-6 items-end gap-1">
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
                      aria-pressed={active}
                      className="pressable flex flex-col items-center gap-1.5 rounded-xl py-2 hover:bg-chip aria-pressed:bg-brand-soft"
                    >
                      <span className="flex h-[82px] items-end gap-1">
                        <span
                          className="w-3 rounded-t-sm bg-brand transition-opacity"
                          style={{ height: `${savedH}px`, opacity: active ? 1 : 0.45 }}
                        />
                        <span
                          className="w-2.5 rounded-t-sm bg-chart-discarded transition-opacity"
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
                <div
                  aria-live="polite"
                  className="flex flex-col gap-1 rounded-xl bg-canvas px-3 py-2 text-sm font-bold"
                >
                  <span className="font-extrabold text-ink">
                    {monthName(activeMonth.month as IsoDate, "long")}
                  </span>
                  <div className="flex flex-wrap items-center justify-between gap-2 tabular-nums">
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

          {/* A report cached before the spending section existed has none. */}
          <Spending
            householdId={householdId}
            months={impact.spending ?? []}
            currency={impact.currency}
          />

          {impact.biggest_saves.length > 0 && (
            <section className="flex flex-col gap-1.5">
              <SectionTitle count={impact.biggest_saves.length}>
                {t("flows.impact.biggestSaves")}
              </SectionTitle>
              <div className="surface-group overflow-hidden">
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
                        <span className="block whitespace-nowrap text-micro font-bold text-ink-2">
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
              <SectionTitle count={impact.top_wasted.length}>{t("flows.waste.top")}</SectionTitle>
              <div className="surface-group overflow-hidden">
                {impact.top_wasted.map((top) => {
                  const item = food(top.food_id);
                  const fix = shorterShelfLife(top, item, locations);
                  return (
                    <FoodRow
                      key={top.food_id}
                      householdId={householdId}
                      food={item}
                      below={fix && <ShortenButton householdId={householdId} fix={fix} />}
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
                  );
                })}
              </div>
            </section>
          )}

          <section className="flex flex-col gap-1.5">
            <SectionTitle count={impact.entries.length}>
              {range !== "month"
                ? t("flows.waste.title")
                : endsThisMonth(impact)
                  ? t("flows.waste.thisMonth")
                  : monthName(impact.month as IsoDate, "long")}
            </SectionTitle>
            {impact.entries.length === 0 ? (
              <p className="mx-1 my-0 text-sm font-semibold text-ink-2">
                {t("flows.waste.nothing")}
              </p>
            ) : (
              <div className="surface-group overflow-hidden">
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
        <Sheet
          title={t("flows.impact.sheetTitle")}
          subtitle={t("flows.impact.sheetIntro")}
          surface="card"
          onClose={() => setShowMethod(false)}
        >
          <div className="flex flex-col gap-2.5 overflow-y-auto">
            {(
              [
                ["rule1Title", "rule1Body"],
                ["duplicateTitle", "duplicateBody"],
                ["rule2Title", "rule2Body"],
              ] as const
            ).map(([titleKey, bodyKey]) => (
              <div key={titleKey} className="rounded-2xl bg-canvas p-3">
                <div className="text-note font-extrabold text-brand-ink">
                  {t(`flows.impact.${titleKey}`)}
                </div>
                <p className="mt-1 mb-0 text-note font-semibold text-ink-2">
                  {t(`flows.impact.${bodyKey}`)}
                </p>
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setShowMethod(false)}
            className="pressable action-primary action-compact w-full"
          >
            {t("flows.impact.sheetClose")}
          </button>
        </Sheet>
      )}
    </TabPage>
  );
}

function FoodRow({
  householdId,
  food,
  variant = null,
  units = 1,
  detail,
  aside,
  below,
}: {
  householdId: string;
  food: FoodChoice | undefined;
  variant?: string | null;
  units?: number;
  detail: string;
  aside: ReactNode;
  /** An action for this food, under the row and outside its link. */
  below?: ReactNode;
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
  const rowClass = "flex min-h-14 items-center gap-3 px-3.5 py-2";
  return (
    <div data-motion className="border-divider border-t first:border-t-0">
      {food ? (
        <Link
          to="/h/$householdId/food/$foodId"
          params={{ householdId, foodId: food.id }}
          className={`pressable ${rowClass} text-ink no-underline`}
        >
          {content}
        </Link>
      ) : (
        <div className={rowClass}>{content}</div>
      )}
      {below}
    </div>
  );
}

/**
 * One tap takes a day off the shelf life of a food the household keeps throwing away before its
 * date, so the next pack is due before it spoils. The toast offers undo.
 */
function ShortenButton({ householdId, fix }: { householdId: string; fix: ShelfLifeFix }) {
  const { t } = useTranslation();
  const name = useName();
  const undoable = useUndoable(householdId);
  return (
    <div data-motion className="px-3.5 pb-2.5 pl-[62px]">
      <button
        type="button"
        className="pressable action-secondary action-inline"
        onClick={() =>
          undoable(
            setShelfLifeCommand(fix, fix.days),
            t("shelfLife.fixed", {
              name: `${name(fix.food.names)} · ${fix.location.name}`,
              duration: t("badge.days", { count: fix.days }),
            }),
          )
        }
      >
        <Icon name="clock" size={16} />
        {t("flows.waste.shorten", { count: fix.days })}
      </button>
    </div>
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
