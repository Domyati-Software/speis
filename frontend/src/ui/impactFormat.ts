import type { Language } from "./model";

export type ImpactRange = "month" | "3m" | "year";

export function isImpactRange(value: unknown): value is ImpactRange {
  return value === "month" || value === "3m" || value === "year";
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
  return estimated ? `~${formatted}` : formatted;
}

/** Formats a wasted amount with consistent tilde-before-minus ordering: `~−€0.89` or exact `−€0.89`. */
export function formatWastedMoney(
  cents: number,
  currency: string,
  language: Language,
  estimated = true,
): string {
  const formatted = formatMoney(cents, currency, language, false);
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
