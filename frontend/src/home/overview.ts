import type { ApiImpact } from "../data/speis";
import {
  addMonths,
  type Figures,
  groupByUrgency,
  type Household,
  type IsoDate,
  inWeekOf,
  type Location,
  type MonthImpact,
  type MonthStats,
  type ShoppingItem,
  type ShoppingTrip,
  type StockItem,
} from "../ui/model";
import { latestSpendingMonth } from "../ui/spending";

/** Entries a preview of the report shows. */
const PREVIEW = 3;
/** Pressing lots shown before the rest folds away: on a phone, and where Home has two columns. */
export const ROWS = { narrow: 3, wide: 6 } as const;
/** Places the stock figure names. A household with more has the last ones counted together. */
const PLACES = 4;

export type EatSoon = {
  /** Lots that are overdue, due today or due in the next three days, most pressing first. */
  pressing: StockItem[];
  /** How many lots the card names first, and for which period. Null when nothing presses. */
  due: { count: number; period: "today" | "overdue" | "next3" } | null;
  /** The first dated lot after the pressing ones. */
  next: StockItem | undefined;
};

export type Stock = {
  /** Inventory counts lots: ten eggs in one batch are one row there and one here. */
  total: number;
  /** The occupied places in household order, as many as the figure has room to name. */
  places: { place: Location; count: number }[];
  /** Lots in the places that are not named. */
  elsewhere: number;
};

export type Shopping = {
  open: number;
  /** The first open entries by name. */
  names: string[];
  shoppers: string[];
};

/** One month's result. Only months with a recorded outcome or a saving have one. */
export type Month = {
  month: IsoDate;
  /** False where last month stands in for this one. */
  current: boolean;
  /** The server counted this month too. False when the figures are from before it began. */
  counted: boolean;
  saved: MonthImpact | null;
  outcomes: MonthStats | null;
};

/** How this month's discards compare with all of last month. */
export type Comparison = { kind: "fewer" | "more"; count: number; month: IsoDate };

/** What Home shows without the impact report. */
export type Overview = {
  eatSoon: EatSoon;
  /** Null when nothing is in stock. */
  stock: Stock | null;
  shopping: Shopping;
  /** Null when neither this month nor the last has a result. */
  month: Month | null;
  comparison: Comparison | null;
  rescuedThisWeek: number;
};

export type Trend = {
  /** Oldest first, from the first month the household recorded anything. At least two. */
  months: { month: IsoDate; saved: number; wasted: number }[];
  /** The largest amount of any month, which the tallest bar stands for. */
  peak: number;
  saved: number;
  wasted: number;
};

/** What Home previews from the impact report. */
export type Statistics = {
  currency: string;
  /** Null when no month has a value, and in the household's first month. */
  trend: Trend | null;
  saves: ApiImpact["biggest_saves"];
  wasted: ApiImpact["top_wasted"];
  /** The newest month with a receipt. Null when no receipt has a price. */
  spending: { month: IsoDate; cents: number } | null;
};

const count = (tally: MonthStats) => tally.eaten + tally.frozen + tally.discarded;

const monthStart = (today: IsoDate) => `${today.slice(0, 7)}-01`;

/** What was counted for a month, whatever month the phone is in by now. */
function counted(figures: Figures | undefined, month: IsoDate) {
  if (figures?.month === month)
    return { outcomes: figures.thisMonth, saved: figures.impactThisMonth };
  if (figures && addMonths(figures.month, -1) === month)
    return { outcomes: figures.lastMonth, saved: figures.impactLastMonth };
  return null;
}

/** This month's result, or last month's while this month has none. */
export function month(figures: Figures | undefined, today: IsoDate): Month | null {
  const start = monthStart(today);
  for (const month of [start, addMonths(start, -1)]) {
    const result = counted(figures, month);
    if (!result) continue;
    const outcomes = count(result.outcomes) > 0 ? result.outcomes : null;
    const saved = result.saved.savedCents > 0 ? result.saved : null;
    if (outcomes || saved)
      return {
        month,
        current: month === start,
        counted: counted(figures, start) !== null,
        saved,
        outcomes,
      };
  }
  return null;
}

/**
 * A month in which nothing has happened yet has not beaten the one before, and a month without
 * any outcome is nothing to be measured against.
 */
export function comparison(figures: Figures | undefined, today: IsoDate): Comparison | null {
  const start = monthStart(today);
  const before = addMonths(start, -1);
  const now = counted(figures, start)?.outcomes;
  const then = counted(figures, before)?.outcomes;
  if (!now || !then || !count(now) || !count(then)) return null;
  const difference = then.discarded - now.discarded;
  if (!difference) return null;
  return {
    kind: difference > 0 ? "fewer" : "more",
    count: Math.abs(difference),
    month: before,
  };
}

/** How many pressing lots show before the reveal control. It never hides a single lot. */
export function previewCount(pressing: number, rows: number): number {
  return pressing <= rows + 1 ? pressing : rows;
}

export function overview(
  items: readonly StockItem[],
  household: Pick<Household, "locations">,
  figures: Figures | undefined,
  shopping: readonly Pick<ShoppingItem, "checked" | "name">[],
  trips: readonly { member: Pick<ShoppingTrip["member"], "name"> }[],
  today: IsoDate,
): Overview {
  const groups = groupByUrgency(items, today);
  const due = groups.today;
  const pressing = [...due, ...groups.next3];
  const next = groups.week[0] ?? groups.later[0];

  const counts = new Map(household.locations.map((place) => [place.id, { place, count: 0 }]));
  for (const item of items) {
    const shelf = counts.get(item.location.id);
    if (shelf) shelf.count++;
  }
  const occupied = [...counts.values()].filter((shelf) => shelf.count > 0);
  const places = occupied.slice(0, occupied.length > PLACES ? PLACES - 1 : PLACES);
  const named = places.reduce((sum, shelf) => sum + shelf.count, 0);
  const open = shopping.filter((entry) => !entry.checked);

  return {
    eatSoon: {
      pressing,
      due: pressing.length
        ? {
            count: due.length || pressing.length,
            period: !due.length ? "next3" : due[0]?.expiresOn === today ? "today" : "overdue",
          }
        : null,
      next: next?.expiresOn ? next : undefined,
    },
    stock: items.length ? { total: items.length, places, elsewhere: items.length - named } : null,
    shopping: {
      open: open.length,
      names: open.slice(0, 3).map((entry) => entry.name),
      shoppers: trips.map(({ member }) => member.name),
    },
    month: month(figures, today),
    comparison: comparison(figures, today),
    rescuedThisWeek: figures && inWeekOf(figures, today) ? figures.rescuedThisWeek : 0,
  };
}

export function statistics(report: ApiImpact): Statistics {
  const first = report.months.findIndex(
    ({ tally, saved_cents, wasted_cents }) =>
      tally.eaten + tally.frozen + tally.thrown_away + saved_cents + wasted_cents > 0,
  );
  const months = (first === -1 ? [] : report.months.slice(first)).map((entry) => ({
    month: entry.month,
    saved: entry.saved_cents,
    wasted: entry.wasted_cents,
  }));
  const peak = Math.max(0, ...months.flatMap(({ saved, wasted }) => [saved, wasted]));
  // A report the phone cached before an update has no spending.
  const spending = report.spending ?? [];
  const receipts = spending[latestSpendingMonth(spending)];
  return {
    currency: report.currency,
    trend:
      peak && months.length > 1
        ? {
            months,
            peak,
            saved: months.reduce((sum, entry) => sum + entry.saved, 0),
            wasted: months.reduce((sum, entry) => sum + entry.wasted, 0),
          }
        : null,
    saves: report.biggest_saves.slice(0, PREVIEW),
    wasted: report.top_wasted.slice(0, PREVIEW),
    spending:
      receipts && receipts.cents > 0 ? { month: receipts.month, cents: receipts.cents } : null,
  };
}
