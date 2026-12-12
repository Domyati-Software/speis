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
