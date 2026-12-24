import type { components } from "../api/schema";

export type SpendingMonth = components["schemas"]["SpendingMonth"];
export type SpendingCategory = components["schemas"]["SpendingCategory"];

/** Categories listed before the rest fold into one row. */
export const SPENDING_TOP = 5;

/** The month to open on: the newest with a receipt, so the first days of a month are not blank. */
export function latestSpendingMonth(months: readonly SpendingMonth[]): number {
  const withReceipts = months.findLastIndex((month) => month.cents > 0);
  return withReceipts === -1 ? months.length - 1 : withReceipts;
}

/** A month's categories as listed: the largest ones, and what the others add up to. One
 * leftover category is listed itself, since a row saying "1 more" would save no space. */
export function spendingRows(
  categories: readonly SpendingCategory[],
  top = SPENDING_TOP,
): { shown: readonly SpendingCategory[]; rest: { count: number; cents: number } | null } {
  if (categories.length <= top + 1) return { shown: categories, rest: null };
  const rest = categories.slice(top);
  return {
    shown: categories.slice(0, top),
    rest: { count: rest.length, cents: rest.reduce((sum, entry) => sum + entry.cents, 0) },
  };
}
