import { useMemo } from "react";
import { normalizeVariant, variantFrom } from "../data/apply";
import { useBarcodeLinks, useReceiptLinks, useStock } from "../data/queries";
import { type FoodChoice, type Language, namedExactly } from "../ui/model";
import { useLanguage } from "../ui/parts";
import { variantLabel } from "../ui/variety";

export type VariantChip = { value: string; label: string };

const PACK_SIZE_SUFFIX =
  /(?:[\s,\-–/]+|\s*\()\d+(?:[.,]\d+)?(?:\s*[x×]\s*\d+(?:[.,]\d+)?)?\s*(?:k?g|mg|[mcd]?l|stk\.?|st\.?|stück|er(?:\s*-?\s*pack)?)\)?\.?$/iu;

/** Removes trailing pack weight, volume, or count tokens (e.g. "15g", "1kg", "6x0,5l", "10 Stk."). */
export function stripPackSize(text: string): string {
  let result = text.trim();
  while (PACK_SIZE_SUFFIX.test(result)) {
    const next = result.replace(PACK_SIZE_SUFFIX, "").trim();
    if (next.length === result.length) break;
    result = next;
  }
  return result;
}

function normalizeForMatch(text: string): string {
  return text.toLowerCase().replace(/ß/g, "ss");
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchesVariantToken(
  haystack: string,
  needle: string,
  allowGermanSuffix: boolean,
): boolean {
  const n = normalizeForMatch(needle.trim());
  if (!n) return false;

  const pct = /^(\d+)[.,](\d+)\s*%$/.exec(n);
  if (pct) {
    return new RegExp(`(?<!\\d)${pct[1]}[.,]${pct[2]}\\s*%`, "u").test(haystack);
  }

  if (/^\d+$/.test(n)) {
    return new RegExp(`(?<!\\d)${n}(?![\\d\\p{L}])`, "u").test(haystack);
  }

  const parts = n.split(/\s+/).map(escapeRegex);
  const body = parts.join("\\s+");
  let suffix = "";
  if (allowGermanSuffix && parts.length === 1 && /^\p{L}+$/u.test(n)) {
    suffix = n.length >= 5 ? "\\p{L}*" : "(?:e[rnsm]?)?";
  }
  return new RegExp(`(?<![\\p{L}\\d])${body}${suffix}(?![\\p{L}\\d])`, "u").test(haystack);
}

/**
 * Picks a single canonical catalog variant when `description` clearly names it (e.g. "405",
 * "Zartbitter", "3,5 %"). Returns null when none or more than one matches.
 */
export function matchCatalogVariant(
  variants: readonly string[] | undefined,
  description: string | null | undefined,
): string | null {
  if (!variants?.length || !description) return null;
  const haystack = normalizeForMatch(description);
  const matches = variants.filter((value) => {
    if (matchesVariantToken(haystack, value, true)) return true;
    const en = variantLabel(value, "en");
    return en !== value && matchesVariantToken(haystack, en, false);
  });
  return matches.length === 1 ? (matches[0] ?? null) : null;
}

const PREFIX_SEP = String.raw`(?:\s+[-–/:,]?\s*|\s*[:/,]\s*)`;

function stripFoodNamePrefix(names: FoodChoice["names"], description: string): string {
  const candidates = [
    ...new Set(
      [names.de, names.en]
        .map((label) => normalizeVariant(label))
        .filter((label): label is string => label !== null),
    ),
  ].sort((a, b) => b.length - a.length);
  for (const label of candidates) {
    const folded = escapeRegex(label).replace(/ß|ss/gi, "(?:ß|ss)");
    const pattern = new RegExp(`^${folded}${PREFIX_SEP}([^\\s\\-–/:,].*)$`, "iu");
    const match = pattern.exec(description);
    if (match?.[1]) return match[1];
  }
  return description;
}

/**
 * The variety a scan or receipt line fills in: empty when the line only repeats the food's name
 * (optionally with a pack size/weight), the canonical catalog variant when one clearly matches,
 * or the printed `description` (without repeating a leading food/brand name) cut to fit.
 */
export function describedVariant(
  food: Pick<FoodChoice, "names" | "variants">,
  description: string | null | undefined,
): string {
  const cleaned = normalizeVariant(description);
  if (!cleaned) return "";
  if (namedExactly(food.names, cleaned) || namedExactly(food.names, stripPackSize(cleaned))) {
    return "";
  }
  const matched = matchCatalogVariant(food.variants, cleaned);
  if (matched) return matched;
  return variantFrom(stripFoodNamePrefix(food.names, cleaned));
}

/** Preserve each existing lot key. A translated suggestion may reuse a previous spelling. */
export function variantChips(
  used: readonly (string | null | undefined)[],
  suggested: readonly string[],
  language: Language,
): VariantChip[] {
  const chips = new Map<string, string>();
  for (const text of used) {
    const value = normalizeVariant(text);
    if (value) chips.set(value, value);
  }
  for (const value of suggested) {
    const aliases = new Set([value, variantLabel(value, "de"), variantLabel(value, "en")]);
    const existing = [...aliases].filter((alias) => chips.has(alias));
    if (existing.length > 1) continue;
    chips.set(existing[0] ?? value, variantLabel(value, language));
  }
  return Array.from(chips, ([value, label]) => ({ value, label }));
}

export function useVariantChips(
  householdId: string,
  foodId: string,
  food: FoodChoice | undefined,
): VariantChip[] {
  const language = useLanguage();
  const stock = useStock(householdId).data;
  const links = useBarcodeLinks(householdId);
  const receiptLinks = useReceiptLinks(householdId);
  return useMemo(
    () =>
      variantChips(
        [
          ...(stock ?? []).filter((item) => item.foodId === foodId).map((item) => item.variant),
          ...links.filter((link) => link.food_id === foodId).map((link) => link.variant),
          ...receiptLinks.filter((link) => link.food_id === foodId).map((link) => link.variant),
        ],
        food?.variants ?? [],
        language,
      ),
    [stock, links, receiptLinks, foodId, food, language],
  );
}
