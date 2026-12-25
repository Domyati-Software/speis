import {
  addMonths,
  groupByUrgency,
  type Household,
  type IsoDate,
  type Location,
  type MonthImpact,
  type MonthStats,
  type ShoppingItem,
  type ShoppingTrip,
  type StockItem,
} from "../ui/model";

export type EatSoon = {
  pressing: StockItem[];
  headlineCount: number;
  period: "today" | "overdue" | "next3";
};

export type Supplies = {
  total: number;
  places: { place: Location; count: number; soon: number }[];
  later: StockItem | undefined;
  shopping: number;
  shoppers: string[];
};

export type Progress = {
  rescued: number;
  fewer: { count: number; month: IsoDate } | null;
  outcomes: MonthStats | null;
  saved: MonthImpact | null;
  recap: { month: IsoDate; impact: MonthImpact } | null;
};

type Summary = Pick<
  Household,
  "thisMonth" | "impactThisMonth" | "impactLastMonth" | "lastMonthDiscarded" | "rescuedThisWeek"
>;

export function progress(household: Summary, today: IsoDate): Progress | null {
  const { thisMonth, impactThisMonth, impactLastMonth } = household;
  const outcomes = thisMonth.eaten + thisMonth.frozen + thisMonth.discarded > 0 ? thisMonth : null;
  const saved = impactThisMonth && impactThisMonth.savedCents > 0 ? impactThisMonth : null;
  const previousMonth = addMonths(today, -1);
  const recap =
    Number(today.slice(-2)) <= 3 && impactLastMonth && impactLastMonth.savedCents > 0
      ? { month: previousMonth, impact: impactLastMonth }
      : null;
  const rescued = household.rescuedThisWeek;
  if (!outcomes && !saved && !recap && !rescued) return null;
  // A month in which nothing has happened yet has not beaten the one before.
  const difference = outcomes ? household.lastMonthDiscarded - thisMonth.discarded : 0;
  const fewer = difference > 0 ? { count: difference, month: previousMonth } : null;
  return { outcomes, saved, recap, rescued, fewer };
}

export function savingsTrend(months: readonly { month: IsoDate; saved_cents: number }[]) {
  const first = months.findIndex((month) => month.saved_cents > 0);
  if (first === -1 || first === months.findLastIndex((month) => month.saved_cents > 0)) return [];
  const peak = Math.max(...months.map((month) => month.saved_cents));
  return months
    .slice(first)
    .map(({ month, saved_cents }) => ({ month, share: saved_cents / peak }));
}

export function overview(
  items: readonly StockItem[],
  locations: readonly Location[],
  shopping: readonly Pick<ShoppingItem, "checked">[],
  today: IsoDate,
  trips: readonly Pick<ShoppingTrip, "member">[] = [],
): { eatSoon: EatSoon; supplies: Supplies } {
  const groups = groupByUrgency(items, today);
  const due = groups.today;
  const eatSoon: EatSoon = {
    pressing: [...due, ...groups.next3],
    headlineCount: due.length || groups.next3.length,
    period: !due.length ? "next3" : due[0]?.expiresOn === today ? "today" : "overdue",
  };

  // Inventory counts lots. Ten eggs in one batch still open one row.
  const pressing = new Set(eatSoon.pressing);
  const counts = new Map(locations.map((place) => [place.id, { place, count: 0, soon: 0 }]));
  for (const item of items) {
    const shelf = counts.get(item.location.id);
    if (!shelf) continue;
    shelf.count++;
    if (pressing.has(item)) shelf.soon++;
  }
  const places = [...counts.values()].filter(({ count }) => count > 0);
  const later = groups.week[0] ?? groups.later[0];
  const supplies = {
    total: items.length,
    places,
    later: later?.expiresOn ? later : undefined,
    shoppers: trips.map(({ member }) => member.name),
    shopping: shopping.filter((entry) => !entry.checked).length,
  };
  return { eatSoon, supplies };
}
