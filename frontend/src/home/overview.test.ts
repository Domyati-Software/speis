import { describe, expect, it } from "vitest";
import { fridge, stockItem } from "../test/fixtures";
import { addDays, type Location } from "../ui/model";
import { overview, progress, savingsTrend } from "./overview";

const today = "2026-01-03";
const pantry: Location = { id: "p", name: "Shelf", kind: "pantry" };
const dated = (days: number) =>
  stockItem(String(days), "milk", { expiresOn: addDays(today, days) });

describe("Home", () => {
  it("keeps the oldest first, includes the next three days and picks just one later date", () => {
    const items = [dated(8), dated(3), dated(0), dated(4), dated(-2), dated(1)];
    const { eatSoon, supplies } = overview(items, [fridge], [], today);
    expect(eatSoon).toEqual({
      pressing: [dated(-2), dated(0), dated(1), dated(3)],
      headlineCount: 2,
      period: "overdue",
    });
    expect(supplies.later).toEqual(dated(4));
  });

  it("counts today alone in the headline even when tomorrow is actionable", () => {
    const { eatSoon } = overview([dated(1), dated(0)], [fridge], [], today);
    expect(eatSoon).toEqual({ pressing: [dated(0), dated(1)], headlineCount: 1, period: "today" });
  });

  it("promotes the next three days as soon as today clears", () => {
    const { eatSoon } = overview([dated(3), dated(1)], [fridge], [], today);
    expect(eatSoon).toEqual({ pressing: [dated(1), dated(3)], headlineCount: 2, period: "next3" });
  });

  it("counts lots per occupied place in household order and excludes the basket", () => {
    const eggs = stockItem("eggs", "eggs", { location: pantry, units: 10, counted: true });
    const spare = { ...pantry, id: "spare" };
    const { supplies } = overview(
      [dated(8), eggs, dated(9)],
      [pantry, spare, fridge],
      [{ checked: false }, { checked: true }],
      today,
    );
    expect(supplies).toEqual({
      total: 3,
      places: [
        { place: pantry, count: 1, soon: 0 },
        { place: fridge, count: 2, soon: 0 },
      ],
      later: dated(8),
      shopping: 1,
      shoppers: [],
    });
  });

  it("includes overdue, today and the next three days in each shelf badge, even when folded", () => {
    const items = [-2, -1, 0, 1, 2, 3, 4].map(dated);
    items.push({ ...dated(1), id: "p1", location: pantry, units: 7 });
    expect(overview(items, [fridge, pantry], [], today).supplies.places).toEqual([
      { place: fridge, count: 7, soon: 6 },
      { place: pantry, count: 1, soon: 1 },
    ]);
  });

  it("names the people shopping even when the last entry is in the basket", () => {
    const trips = ["Anna", "Ben"].map((name) => ({
      member: {
        id: name,
        name,
        initial: name.charAt(0),
        hue: "green" as const,
        role: "member" as const,
        isYou: false,
      },
    }));
    const { supplies } = overview([], [], [{ checked: true }], today, trips);
    expect(supplies.shopping).toBe(0);
    expect(supplies.shoppers).toEqual(["Anna", "Ben"]);
  });

  it("gives no date to undated food or an empty kitchen", () => {
    for (const items of [[], [stockItem("a", "milk", { expiresOn: null })]]) {
      const { eatSoon, supplies } = overview(items, [fridge], [], today);
      expect(eatSoon.pressing).toEqual([]);
      expect(supplies.later).toBeUndefined();
    }
  });
});

describe("Home progress", () => {
  const empty = {
    rescuedThisWeek: 0,
    lastMonthDiscarded: 0,
    thisMonth: { eaten: 0, frozen: 0, discarded: 0 },
  };
  const saved = { currency: "EUR", savedCents: 159 };
  it("skips empty charts even when a duplicate purchase was avoided", () => {
    expect(progress(empty, today)).toBeNull();
    expect(progress({ ...empty, impactThisMonth: saved }, today)).toEqual({
      outcomes: null,
      rescued: 0,
      fewer: null,
      saved,
      recap: null,
    });
    const thisMonth = { eaten: 1, frozen: 0, discarded: 0 };
    expect(progress({ ...empty, thisMonth }, today)?.outcomes).toEqual(thisMonth);
  });

  it("compares discards with the whole previous month only when the count went down", () => {
    const household = { ...empty, thisMonth: { ...empty.thisMonth, discarded: 1 } };
    expect(progress({ ...household, lastMonthDiscarded: 3 }, today)?.fewer).toEqual({
      count: 2,
      month: "2025-12-03",
    });
    for (const n of [0, 1])
      expect(progress({ ...household, lastMonthDiscarded: n }, today)?.fewer).toBeNull();
    expect(progress({ ...empty, lastMonthDiscarded: 3 }, today)).toBeNull();
  });

  it("claims no fewer discards before the month has an outcome", () => {
    const quiet = { ...empty, lastMonthDiscarded: 3, rescuedThisWeek: 2 };
    expect(progress(quiet, today)?.fewer).toBeNull();
    const eaten = { ...quiet, thisMonth: { ...empty.thisMonth, eaten: 1 } };
    expect(progress(eaten, today)?.fewer).toEqual({ count: 3, month: "2025-12-03" });
  });

  it("keeps rescues from earlier this week with or without a recap", () => {
    const household = { ...empty, rescuedThisWeek: 3 };
    expect(progress(household, today)?.rescued).toBe(3);
    expect(progress({ ...household, impactLastMonth: saved }, today)).toMatchObject({
      rescued: 3,
      recap: { impact: saved },
      outcomes: null,
    });
  });

  it("includes last month's savings for the first three days, across New Year", () => {
    const household = { ...empty, impactLastMonth: saved };
    expect(progress(household, today)?.recap).toEqual({ month: "2025-12-03", impact: saved });
    expect(progress(household, "2026-01-04")).toBeNull();
  });
});

describe("monthly savings trend", () => {
  const months = (...values: number[]) =>
    values.map((saved_cents, i) => ({
      month: `2026-0${i + 1}-01`,
      saved_cents,
    }));

  it("waits for two months with savings", () => {
    for (const input of [[], months(0, 0), months(0, 2, 0)])
      expect(savingsTrend(input)).toEqual([]);
  });

  it("keeps a gap for zero months and scales every value by the same peak", () => {
    expect(savingsTrend(months(0, 2, 0, 4, 2))).toEqual([
      { month: "2026-02-01", share: 0.5 },
      { month: "2026-03-01", share: 0 },
      { month: "2026-04-01", share: 1 },
      { month: "2026-05-01", share: 0.5 },
    ]);
  });
});
