import type { components } from "../api/schema";
import type { Language } from "./model";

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
