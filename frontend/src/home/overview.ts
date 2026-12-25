import {
  addMonths,
  groupByUrgency,
  type Household,
  type IsoDate,
  type Location,
  type MonthImpact,
  type MonthStats,
  type ShoppingItem,
  type StockItem,
} from "../ui/model";

export type EatSoon = {
  pressing: StockItem[];
  headlineCount: number;
  period: "today" | "overdue" | "next3";
};

export type Supplies = {
  total: number;
  places: { place: Location; count: number }[];
  later: StockItem | undefined;
  shopping: number;
};

export type Progress = {
  outcomes: MonthStats | null;
  saved: MonthImpact | null;
  recap: { month: IsoDate; impact: MonthImpact } | null;
};

type Summary = Pick<Household, "thisMonth" | "impactThisMonth" | "impactLastMonth">;

export function progress(household: Summary, today: IsoDate): Progress | null {
  const { thisMonth, impactThisMonth, impactLastMonth } = household;
  const outcomes = thisMonth.eaten + thisMonth.frozen + thisMonth.discarded > 0 ? thisMonth : null;
  const saved = impactThisMonth && impactThisMonth.savedCents > 0 ? impactThisMonth : null;
  const recap =
    Number(today.slice(-2)) <= 3 && impactLastMonth && impactLastMonth.savedCents > 0
      ? { month: addMonths(today, -1), impact: impactLastMonth }
      : null;
  return outcomes || saved || recap ? { outcomes, saved, recap } : null;
}

export function overview(
  items: readonly StockItem[],
  locations: readonly Location[],
  shopping: readonly Pick<ShoppingItem, "checked">[],
  today: IsoDate,
): { eatSoon: EatSoon; supplies: Supplies } {
  const groups = groupByUrgency(items, today);
  const due = groups.today;
  const eatSoon: EatSoon = {
    pressing: [...due, ...groups.next3],
    headlineCount: due.length || groups.next3.length,
    period: !due.length ? "next3" : due[0]?.expiresOn === today ? "today" : "overdue",
  };

  // Inventory counts lots. Ten eggs in one batch still open one row.
  const counts = new Map<string, number>();
  for (const { location } of items) {
    counts.set(location.id, (counts.get(location.id) ?? 0) + 1);
  }
  const places = locations
    .map((place) => ({ place, count: counts.get(place.id) ?? 0 }))
    .filter(({ count }) => count > 0);
  const later = groups.week[0] ?? groups.later[0];
  const supplies = {
    total: items.length,
    places,
    later: later?.expiresOn ? later : undefined,
    shopping: shopping.filter((entry) => !entry.checked).length,
  };
  return { eatSoon, supplies };
}
