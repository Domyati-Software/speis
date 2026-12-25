import { describe, expect, it } from "vitest";
import type { ApiImpact } from "../data/speis";
import { fridge, stockItem } from "../test/fixtures";
import { addDays, type Figures, type Location, type MonthStats } from "../ui/model";
import { comparison, month, overview, previewCount, ROWS, statistics } from "./overview";

const today = "2026-01-03";
const pantry: Location = { id: "p", name: "Shelf", kind: "pantry" };
const dated = (days: number) =>
  stockItem(String(days), "milk", { expiresOn: addDays(today, days) });

const nothing: MonthStats = { eaten: 0, frozen: 0, discarded: 0 };
const quiet: Figures = {
  countedOn: today,
  month: "2026-01-01",
  thisMonth: nothing,
  lastMonth: nothing,
  impactThisMonth: { savedCents: 0, currency: "EUR" },
  impactLastMonth: { savedCents: 0, currency: "EUR" },
  rescuedThisWeek: 0,
  weekStreak: 0,
  weekKept: false,
  totalAdded: 0,
};
const home = (items: Parameters<typeof overview>[0], locations: Location[] = [fridge]) =>
  overview(items, { locations }, quiet, [], [], today);

describe("what to eat soon", () => {
  it("lists overdue, today and the next three days oldest first, and names overdue food first", () => {
    const items = [dated(8), dated(3), dated(0), dated(4), dated(-2), dated(1)];
    expect(home(items).eatSoon).toEqual({
      pressing: [dated(-2), dated(0), dated(1), dated(3)],
      due: { count: 2, period: "overdue" },
      next: dated(4),
    });
  });

  it("counts today alone even when tomorrow is in the list", () => {
    expect(home([dated(1), dated(0)]).eatSoon.due).toEqual({ count: 1, period: "today" });
  });

  it("counts the next three days once today is clear", () => {
    expect(home([dated(3), dated(1)]).eatSoon.due).toEqual({ count: 2, period: "next3" });
  });

  it("names the next dated lot on a calm day and none when no lot has a date", () => {
    const undated = stockItem("salt", "salt", { expiresOn: null });
    expect(home([dated(9), undated, dated(5)]).eatSoon).toEqual({
      pressing: [],
      due: null,
      next: dated(5),
    });
    expect(home([undated]).eatSoon.next).toBeUndefined();
  });

  it("shows three rows on a phone and six beside the statistics, and never hides one alone", () => {
    const shown = (rows: number) => [0, 3, 4, 5, 7, 8].map((lots) => previewCount(lots, rows));
    expect(shown(ROWS.narrow)).toEqual([0, 3, 4, 3, 3, 3]);
    expect(shown(ROWS.wide)).toEqual([0, 3, 4, 5, 7, 6]);
  });
});

describe("what is at home", () => {
  it("counts lots per occupied place in household order", () => {
    const eggs = stockItem("eggs", "eggs", { location: pantry, units: 10, counted: true });
    const spare = { ...pantry, id: "spare" };
    expect(home([dated(8), eggs, dated(9)], [pantry, spare, fridge]).stock).toEqual({
      total: 3,
      places: [
        { place: pantry, count: 1 },
        { place: fridge, count: 2 },
      ],
      elsewhere: 0,
    });
  });

  it("names four places, or three and the rest together", () => {
    const shelves = ["a", "b", "c", "d", "e"].map((id) => ({ ...pantry, id, name: id }));
    const lots = shelves.map((location) => stockItem(location.id, "salt", { location }));
    const named = (count: number) => {
      const stock = home(lots.slice(0, count), shelves).stock;
      return [stock?.places.map(({ place }) => place.id).join(""), stock?.elsewhere];
    };
    expect(named(4)).toEqual(["abcd", 0]);
    expect(named(5)).toEqual(["abc", 2]);
  });

  it("has no stock summary for an empty kitchen", () => {
    expect(home([]).stock).toBeNull();
  });

  it("counts open shopping entries, names the first three and the members at the store", () => {
    const entry = (name: string, checked = false) => ({ name, checked });
    const list = [entry("Brot"), entry("Milch", true), entry("Eier"), entry("Salz"), entry("Tee")];
    expect(
      overview([], { locations: [] }, quiet, list, [{ member: { name: "Mia" } }], today).shopping,
    ).toEqual({
      open: 4,
      names: ["Brot", "Eier", "Salz"],
      shoppers: ["Mia"],
    });
  });
});

describe("how the household is doing", () => {
  const eaten = { ...nothing, eaten: 2 };
  const saved = { savedCents: 320, currency: "EUR" };

  it("reports this month once it has an outcome, and savings only above zero", () => {
    expect(month({ ...quiet, thisMonth: eaten }, today)).toEqual({
      month: "2026-01-01",
      current: true,
      counted: true,
      saved: null,
      outcomes: eaten,
    });
  });

  it("reports a saving that needed no outcome, such as a purchase that was skipped", () => {
    expect(month({ ...quiet, impactThisMonth: saved }, today)).toEqual({
      month: "2026-01-01",
      current: true,
      counted: true,
      saved,
      outcomes: null,
    });
  });

  it("lets last month stand in, under its own name, while this month has no result", () => {
    const before = { ...quiet, lastMonth: eaten, impactLastMonth: saved };
    expect(month(before, today)).toEqual({
      month: "2025-12-01",
      current: false,
      counted: true,
      saved,
      outcomes: eaten,
    });
    expect(month({ ...before, thisMonth: { ...nothing, discarded: 1 } }, today)?.current).toBe(
      true,
    );
  });

  it("has no month to report before the first result", () => {
    expect(month(quiet, today)).toBeNull();
    expect(home([dated(1)]).month).toBeNull();
  });

  it("compares discards with all of last month only when both months have an outcome", () => {
    const last = { ...nothing, eaten: 1, discarded: 3 };
    const one = { ...nothing, discarded: 1 };
    expect(comparison({ ...quiet, lastMonth: last, thisMonth: one }, today)).toEqual({
      kind: "fewer",
      count: 2,
      month: "2025-12-01",
    });
    expect(comparison({ ...quiet, lastMonth: one, thisMonth: last }, today)).toEqual({
      kind: "more",
      count: 2,
      month: "2025-12-01",
    });
    expect(comparison({ ...quiet, lastMonth: last, thisMonth: last }, today)).toBeNull();
    expect(comparison({ ...quiet, lastMonth: last }, today)).toBeNull();
    expect(comparison({ ...quiet, thisMonth: last }, today)).toBeNull();
  });

  it("keeps old figures under the month they were counted in", () => {
    const december = {
      ...quiet,
      month: "2025-12-01",
      thisMonth: { ...eaten, discarded: 1 },
      impactThisMonth: saved,
      lastMonth: { ...eaten, discarded: 4 },
      impactLastMonth: { savedCents: 990, currency: "EUR" },
    };
    expect(month(december, today)).toEqual({
      month: "2025-12-01",
      current: false,
      counted: false,
      saved,
      outcomes: december.thisMonth,
    });
    expect(comparison(december, today)).toBeNull();
    expect(month(december, "2026-02-01")).toBeNull();
    // The household is already in the next month, the phone is not.
    expect(month(december, "2025-11-30")).toMatchObject({
      month: "2025-11-01",
      current: true,
      saved: { savedCents: 990 },
    });
  });

  it("counts the week's rescues only until Sunday", () => {
    // `today` is a Saturday.
    const rescued = (countedOn: string | undefined, on: string) =>
      overview([], { locations: [] }, { ...quiet, countedOn, rescuedThisWeek: 3 }, [], [], on)
        .rescuedThisWeek;
    expect(rescued(today, "2026-01-04")).toBe(3);
    expect(rescued(today, "2026-01-05")).toBe(0);
    expect(rescued(undefined, today)).toBe(0);
  });

  it("says nothing without figures", () => {
    const view = overview([], { locations: [] }, undefined, [], [], today);
    expect([view.month, view.comparison, view.rescuedThisWeek]).toEqual([null, null, 0]);
  });
});

describe("statistics from the impact report", () => {
  const tally = (thrown_away = 0, eaten = 0) => ({ eaten, frozen: 0, thrown_away });
  const months = (...entries: [saved: number, wasted: number, thrown?: number][]) =>
    entries.map(([saved_cents, wasted_cents, thrown = 0], index) => ({
      month: `2025-${String(index + 8).padStart(2, "0")}-01`,
      tally: tally(thrown, saved_cents ? 1 : 0),
      saved_cents,
      wasted_cents,
    }));
  const report = (more: Partial<ApiImpact> = {}): ApiImpact => ({
    range: "3m",
    month: "2025-12-01",
    currency: "EUR",
    rescued_cents: 0,
    wasted_cents: 0,
    rescued_items: 0,
    exact_count: 0,
    estimated_count: 0,
    tally: tally(),
    months: [],
    biggest_saves: [],
    top_wasted: [],
    entries: [],
    spending: [],
    ...more,
  });

  it("starts the trend at the first month with a record and adds up what it shows", () => {
    const { trend } = statistics(
      report({ months: months([0, 0], [0, 0, 2], [300, 0], [0, 0], [500, 120]) }),
    );
    expect(trend).toEqual({
      months: [
        { month: "2025-09-01", saved: 0, wasted: 0 },
        { month: "2025-10-01", saved: 300, wasted: 0 },
        { month: "2025-11-01", saved: 0, wasted: 0 },
        { month: "2025-12-01", saved: 500, wasted: 120 },
      ],
      peak: 500,
      saved: 800,
      wasted: 120,
    });
  });

  it("has no trend while no month has a value, or in the first month", () => {
    expect(statistics(report({ months: months([0, 0, 1], [0, 0]) })).trend).toBeNull();
    expect(statistics(report({ months: months([0, 0], [300, 120]) })).trend).toBeNull();
    expect(statistics(report()).trend).toBeNull();
  });

  it("previews three saves and three wasted foods", () => {
    const save = (id: string) => ({ id, value_cents: 100 }) as ApiImpact["biggest_saves"][number];
    const food = (food_id: string) => ({ food_id, times: 2 }) as ApiImpact["top_wasted"][number];
    const all = statistics(
      report({
        biggest_saves: ["a", "b", "c", "d"].map(save),
        top_wasted: ["x", "y", "z"].map(food),
      }),
    );
    expect(all.saves.map((entry) => entry.id)).toEqual(["a", "b", "c"]);
    expect(all.wasted.map((entry) => entry.food_id)).toEqual(["x", "y", "z"]);
  });

  it("reports spending for the newest month with a receipt, and none without receipts", () => {
    const spending = [
      { month: "2025-10-01", cents: 4200, categories: [] },
      { month: "2025-11-01", cents: 8640, categories: [] },
      { month: "2025-12-01", cents: 0, categories: [] },
    ];
    expect(statistics(report({ spending })).spending).toEqual({ month: "2025-11-01", cents: 8640 });
    expect(
      statistics(report({ spending: [{ month: "2025-12-01", cents: 0, categories: [] }] }))
        .spending,
    ).toBeNull();
  });
});
