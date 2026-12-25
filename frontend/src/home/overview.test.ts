import { describe, expect, it } from "vitest";
import { fridge, stockItem } from "../test/fixtures";
import { addDays, type Location } from "../ui/model";
import { overview, progress } from "./overview";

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
  const empty = { thisMonth: { eaten: 0, frozen: 0, discarded: 0 } };
  const saved = { currency: "EUR", savedCents: 159 };
  it("skips empty charts even when a duplicate purchase was avoided", () => {
    expect(progress(empty, today)).toBeNull();
    expect(progress({ ...empty, impactThisMonth: saved }, today)).toEqual({
      outcomes: null,
      saved,
      recap: null,
    });
    const thisMonth = { eaten: 1, frozen: 0, discarded: 0 };
    expect(progress({ thisMonth }, today)?.outcomes).toEqual(thisMonth);
  });

  it("includes last month's savings for the first three days, across New Year", () => {
    const household = { ...empty, impactLastMonth: saved };
    expect(progress(household, today)?.recap).toEqual({ month: "2025-12-03", impact: saved });
    expect(progress(household, "2026-01-04")).toBeNull();
  });
});
