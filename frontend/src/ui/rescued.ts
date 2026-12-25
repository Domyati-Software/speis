import type { TFunction } from "i18next";
import type { ApiImpact } from "../data/speis";
import { formatMonthName } from "./impactFormat";
import { type FoodChoice, type Language, todayIso } from "./model";

/** A food rescued in a period, all its varieties together. */
export type RescuedFood = {
  food: Pick<FoodChoice, "id" | "names" | "short" | "icon" | "tile" | "homemade">;
  /** The variety rescued most often, which picks the illustration. */
  variant: string | null;
  units: number;
};

/** What a household rescued in a period. Every number comes from the impact report. */
export type RescuedPeriod = {
  range: ApiImpact["range"];
  /** The first day of the month the period ends in. */
  month: string;
} & (RescuedBreakdown | RescuedTotal);

type RescuedBreakdown = {
  kind: "breakdown";
  eaten: number;
  frozen: number;
  /** Units nobody bought twice. They are money saved, but no food that was rescued. */
  avoided: number;
  /** The food rescued most often first. Food deleted since still counts in `eaten` and `frozen`. */
  foods: readonly RescuedFood[];
};

/** A report without the breakdown only knows one count for rescued food and skipped purchases. */
type RescuedTotal = { kind: "total"; items: number; foods: readonly [] };

export function rescuedPeriod(
  report: Pick<ApiImpact, "range" | "month" | "rescued_items" | "rescued_foods" | "avoided_items">,
  foods: ReadonlyMap<string, RescuedFood["food"]>,
): RescuedPeriod {
  const { range, month, rescued_foods, avoided_items } = report;
  if (!rescued_foods || avoided_items === undefined) {
    return { kind: "total", range, month, items: report.rescued_items, foods: [] };
  }
  const byFood = new Map<string, RescuedFood>();
  let eaten = 0;
  let frozen = 0;
  // The report lists the variety rescued most often first, so the first one names the drawing.
  for (const row of rescued_foods) {
    eaten += row.eaten;
    frozen += row.frozen;
    const food = row.food_id === null ? undefined : foods.get(row.food_id);
    if (!food) continue;
    const seen = byFood.get(food.id);
    byFood.set(food.id, {
      food,
      variant: seen ? seen.variant : row.variant,
      units: (seen?.units ?? 0) + row.eaten + row.frozen,
    });
  }
  return {
    kind: "breakdown",
    range,
    month,
    eaten,
    frozen,
    avoided: avoided_items,
    foods: [...byFood.values()].sort((a, b) => b.units - a.units),
  };
}

/** Foods the summary names. */
const NAMED = 3;

/** The words beside the mosaic. */
export type RescuedSummary = {
  headline: string;
  /** What became of the food. */
  detail: string | null;
  /** The foods by name, the ones rescued most often first. */
  names: string | null;
  /** What was not bought twice, where the headline does not say it already. */
  avoided: string | null;
};

/** Whether a report ends in the running month. A cached one can be from the month before. */
export function endsThisMonth({ month }: { month: string }, today: string = todayIso()): boolean {
  return month.slice(0, 7) === today.slice(0, 7);
}

/** What the headline counts: rescued food, or what is known when there is none. */
function headlineCount(rescued: RescuedPeriod) {
  if (rescued.kind === "total") return { key: "combined", count: rescued.items } as const;
  const count = rescued.eaten + rescued.frozen;
  return count > 0
    ? ({ key: "headline", count } as const)
    : ({ key: "onlyAvoided", count: rescued.avoided } as const);
}

/** The first foods by name. Food deleted since has no name, so even a short list can leave some
 * of the `count` units out, and then it says so. */
function leadingNames(
  foods: readonly RescuedFood[],
  count: number,
  t: TFunction,
  language: Language,
): string | null {
  const leading = foods.slice(0, NAMED);
  if (leading.length === 0) return null;
  const names = new Intl.ListFormat(language, { type: "conjunction" }).format(
    leading.map(({ food }) => food.names[language] || food.names.de),
  );
  const complete = leading.reduce((sum, { units }) => sum + units, 0) === count;
  return complete ? names : t("flows.impact.rescued.including", { names });
}

export function rescuedSummary(
  rescued: RescuedPeriod,
  t: TFunction,
  language: Language,
  today: string = todayIso(),
): RescuedSummary {
  const current = endsThisMonth(rescued, today);
  const period = current
    ? t(`flows.impact.rescued.period.${rescued.range}`)
    : t(`flows.impact.rescued.pastPeriod.${rescued.range}`, {
        month: formatMonthName(rescued.month, language, "long"),
      });
  const { key, count } = headlineCount(rescued);
  const headline =
    count > 0
      ? t(`flows.impact.rescued.${key}`, { count, period })
      : t(`flows.impact.rescued.${current ? "none" : "nonePast"}`, { period });
  if (rescued.kind === "total" || key !== "headline") {
    return { headline, detail: null, names: null, avoided: null };
  }

  const { eaten, frozen, avoided, foods } = rescued;
  return {
    headline,
    detail: [
      eaten > 0 && t("flows.waste.legend.eaten", { count: eaten }),
      frozen > 0 && t("flows.waste.legend.frozen", { count: frozen }),
    ]
      .filter(Boolean)
      .join(" · "),
    names: leadingNames(foods, count, t, language),
    avoided: avoided > 0 ? t("flows.impact.rescued.avoided", { count: avoided }) : null,
  };
}
