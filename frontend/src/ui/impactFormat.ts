import type { components } from "../api/schema";
import type { Language } from "./model";

export type ImpactRange = "month" | "3m" | "year";

export function isImpactRange(value: unknown): value is ImpactRange {
  return value === "month" || value === "3m" || value === "year";
}

type Outcomes = { eaten: number; frozen: number; thrown_away: number };

/**
 * Whether a month's discards can be measured against the month before. A month in which nothing
 * has happened yet has not beaten the last one, a month without any outcome is nothing to be
 * measured against, and two months without a discard have nothing to compare.
 */
export function comparable(month: Outcomes, before: Outcomes): boolean {
  const recorded = (tally: Outcomes) => tally.eaten + tally.frozen + tally.thrown_away > 0;
  return recorded(month) && recorded(before) && month.thrown_away + before.thrown_away > 0;
}

/** How a food was saved, as the report names it. */
export const SAVE_LABELS = {
  use_up: "flows.impact.savedEaten",
  freeze: "flows.impact.savedFrozen",
  avoid_duplicate: "flows.impact.savedAvoided",
} as const;

export function formatMoney(
  cents: number,
  currency: string,
  language: Language,
  estimated = true,
): string {
  const formatted = new Intl.NumberFormat(language === "de" ? "de-DE" : "en-IE", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);
  return estimated && cents !== 0 ? `~${formatted}` : formatted;
}

/** Formats a wasted amount with consistent tilde-before-minus ordering: `~−€0.89` or exact `−€0.89`. */
export function formatWastedMoney(
  cents: number,
  currency: string,
  language: Language,
  estimated = true,
): string {
  const formatted = formatMoney(cents, currency, language, false);
  if (cents === 0) return formatted;
  return estimated ? `~−${formatted}` : `−${formatted}`;
}

export function formatMonthName(
  isoDate: string,
  language: Language,
  style: "short" | "long",
): string {
  return new Intl.DateTimeFormat(language, { month: style, timeZone: "UTC" }).format(
    new Date(`${isoDate}T00:00:00Z`),
  );
}

/** How much of the food that left the kitchen was eaten or frozen, or null when none did. */
export function usagePercent(tally: components["schemas"]["Tally"]): number | null {
  const kept = tally.eaten + tally.frozen;
  const total = kept + tally.thrown_away;
  return total > 0 ? Math.round((kept / total) * 100) : null;
}
