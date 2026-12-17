import { useMemo } from "react";
import { normalizeVariant } from "../data/apply";
import { useBarcodeLinks, useStock } from "../data/queries";
import type { FoodChoice, Language } from "../ui/model";
import { useLanguage } from "../ui/parts";
import { variantLabel } from "../ui/variety";

export type VariantChip = { value: string; label: string };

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
  return useMemo(
    () =>
      variantChips(
        [
          ...(stock ?? []).filter((item) => item.foodId === foodId).map((item) => item.variant),
          ...links.filter((link) => link.food_id === foodId).map((link) => link.variant),
        ],
        food?.variants ?? [],
        language,
      ),
    [stock, links, foodId, food, language],
  );
}
