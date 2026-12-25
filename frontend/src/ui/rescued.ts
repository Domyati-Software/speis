import type { TFunction } from "i18next";
import type { components } from "../api/schema";
import { formatMonthName } from "./impactFormat";
import { type FoodChoice, type Language, todayIso } from "./model";

type ImpactReport = components["schemas"]["ImpactReport"];

/** A food rescued in a period, all its varieties together. */
export type RescuedFood = {
  food: Pick<FoodChoice, "id" | "names" | "short" | "icon" | "tile" | "homemade">;
  /** The variety rescued most often, which picks the illustration. */
  variant: string | null;
  units: number;
};

/** What a household rescued in a period. Every number comes from the impact report. */
export type RescuedPeriod = {
  range: ImpactReport["range"];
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

/** The breakdown is missing in a report the phone cached before an update, and in one the old
 * server answers while a deploy rolls. */
type RescueReport = Pick<ImpactReport, "range" | "month" | "rescued_items"> &
  Partial<Pick<ImpactReport, "rescued_foods" | "avoided_items">>;

export function rescuedPeriod(
  report: RescueReport,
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

/** A place in the mosaic, in cells from the top left. */
export type MosaicSlot = { x: number; y: number; w: number; h: number };

/** Where each item goes. A renderer only multiplies the cells by its own cell size. */
export type MosaicLayout<Item> = {
  columns: number;
  rows: number;
  tiles: readonly { slot: MosaicSlot; item: Item }[];
  /** The place that says how many more items there are, when they do not all fit. */
  more: { slot: MosaicSlot; count: number } | null;
};

const COLUMNS = 6;
const BAND_ROWS = 2;

const slot = (x: number, y: number, w = 1, h = w): MosaicSlot => ({ x, y, w, h });

const BIG = slot(0, 0, 2);
const SECOND_BIG = slot(2, 0, 2);

/** How one to nine tiles fill a band of six by two cells without a gap, the largest first. */
const BANDS: readonly (readonly MosaicSlot[])[] = [
  [slot(0, 0, 6, 2)],
  [slot(0, 0, 3, 2), slot(3, 0, 3, 2)],
  [BIG, SECOND_BIG, slot(4, 0, 2)],
  [BIG, SECOND_BIG, slot(4, 0, 2, 1), slot(4, 1, 2, 1)],
  [BIG, SECOND_BIG, slot(4, 0, 2, 1), slot(4, 1), slot(5, 1)],
  [BIG, SECOND_BIG, slot(4, 0), slot(5, 0), slot(4, 1), slot(5, 1)],
  [BIG, slot(2, 0, 2, 1), slot(4, 1, 2, 1), slot(4, 0), slot(5, 0), slot(2, 1), slot(3, 1)],
  [BIG, slot(2, 0, 2, 1), ...[4, 5].map((x) => slot(x, 0)), ...[2, 3, 4, 5].map((x) => slot(x, 1))],
  [BIG, ...[2, 3, 4, 5].flatMap((x) => [slot(x, 0), slot(x, 1)])],
];

/** More tiles than this fill two bands. */
const ONE_BAND = 5;
export const MOSAIC_TILES = 2 * BANDS.length;

/** The slots of a mosaic of `count` tiles, the largest first. The second band is mirrored. */
function mosaicSlots(count: number): MosaicSlot[] {
  const counts = count <= ONE_BAND ? [count] : [Math.ceil(count / 2), Math.floor(count / 2)];
  return counts
    .flatMap((size, band) =>
      (BANDS[size - 1] ?? []).map((place) => ({
        ...place,
        x: band === 0 ? place.x : COLUMNS - place.x - place.w,
        y: place.y + band * BAND_ROWS,
      })),
    )
    .sort((a, b) => b.w * b.h - a.w * a.h);
}

/**
 * Lays the items out as one gapless rectangle, the first on the largest tile. It knows nothing
 * about the DOM, so a picture to share can draw the same mosaic.
 */
export function mosaicLayout<Item>(items: readonly Item[]): MosaicLayout<Item> {
  const slots = mosaicSlots(Math.min(items.length, MOSAIC_TILES));
  const rows = Math.max(0, ...slots.map((place) => place.y + place.h));
  const last = items.length > MOSAIC_TILES ? slots.pop() : undefined;
  return {
    columns: COLUMNS,
    rows,
    tiles: items.flatMap((item, index) => {
      const place = slots[index];
      return place ? [{ slot: place, item }] : [];
    }),
    more: last ? { slot: last, count: items.length - slots.length } : null,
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
  const only = (headline: string) => ({ headline, detail: null, names: null, avoided: null });
  const nothing = () =>
    only(t(current ? "flows.impact.rescued.none" : "flows.impact.rescued.nonePast", { period }));

  if (rescued.kind === "total") {
    const { items } = rescued;
    return items > 0
      ? only(t("flows.impact.rescued.combined", { count: items, period }))
      : nothing();
  }

  const { eaten, frozen, avoided, foods } = rescued;
  const count = eaten + frozen;
  if (count === 0) {
    return avoided > 0
      ? only(t("flows.impact.rescued.onlyAvoided", { count: avoided, period }))
      : nothing();
  }
  const named = foods.slice(0, NAMED);
  const names = new Intl.ListFormat(language, { type: "conjunction" }).format(
    named.map(({ food }) => food.names[language] || food.names.de),
  );
  // Food deleted since has no name, so even a short list can leave some of the units out.
  const complete = named.reduce((sum, { units }) => sum + units, 0) === count;
  return {
    headline: t("flows.impact.rescued.headline", { count, period }),
    detail: [
      eaten > 0 && t("flows.waste.legend.eaten", { count: eaten }),
      frozen > 0 && t("flows.waste.legend.frozen", { count: frozen }),
    ]
      .filter(Boolean)
      .join(" · "),
    names:
      complete || named.length === 0
        ? names || null
        : t("flows.impact.rescued.including", { names }),
    avoided: avoided > 0 ? t("flows.impact.rescued.avoided", { count: avoided }) : null,
  };
}
