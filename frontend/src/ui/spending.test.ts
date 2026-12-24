import { expect, test } from "vitest";
import { latestSpendingMonth, type SpendingMonth, spendingRows } from "./spending";

const month = (cents: number): SpendingMonth => ({ month: "2026-12-01", cents, categories: [] });
const categories = (...cents: number[]) =>
  cents.map((amount, index) => ({ category: `c${index}`, cents: amount }));

test.each([
  ["the newest month with a receipt", [0, 500, 0], 1],
  ["the running month when it has one", [500, 0, 300], 2],
  ["the running month when no month has one", [0, 0, 0], 2],
])("the breakdown opens on %s", (_, cents, index) => {
  expect(latestSpendingMonth(cents.map(month))).toBe(index);
});

test("the smaller categories fold into one row with their sum", () => {
  const rows = spendingRows(categories(700, 600, 500, 400, 300, 200, 100));

  expect(rows.shown.map((entry) => entry.cents)).toEqual([700, 600, 500, 400, 300]);
  expect(rows.rest).toEqual({ count: 2, cents: 300 });
});

test("one category more than fits is listed, not folded", () => {
  const rows = spendingRows(categories(600, 500, 400, 300, 200, 100));

  expect(rows.shown).toHaveLength(6);
  expect(rows.rest).toBeNull();
});
