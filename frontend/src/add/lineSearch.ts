import { type Language, type Names, searchFoods } from "../ui/model";

/** "150G", "1,5L", "3,5%", "2X", "10ER", "2x250G": an amount, not a word anyone searches for. */
const AMOUNT = /^[\d.,/x×*]*\d[\d.,/x×*]*(?:k?g|mg|m?l|[cd]l|%|x|×|st|stk|stck|er|pck|pk)?$/i;
/** A unit or count marker printed on its own, such as the "L" of "1 L". */
const UNIT = /^(?:k?g|mg|m?l|[cd]l|%|x|×|st|stk|stck)$/i;
const NO_LETTER = /^[^\p{L}\d]+$/u;

/** The words of a printed receipt line, without amounts and stray marks: "PATROS NATUR 150G" is "PATROS NATUR". */
export function lineWords(printed: string): string {
  return printed
    .split(/\s+/)
    .filter((word) => word && !AMOUNT.test(word) && !UNIT.test(word) && !NO_LETTER.test(word))
    .join(" ");
}

/**
 * What the food search for a receipt line starts with: the line's words when they find a food other
 * than `current`, the food the line has now, and nothing otherwise. A field holding words that find
 * nothing offers only a new food named after the receipt, so it starts empty instead.
 */
export function openingQuery<T extends { id: string; names: Names; aliases?: readonly string[] }>(
  foods: readonly T[],
  printed: string,
  language: Language,
  current?: string,
): string {
  const words = lineWords(printed);
  if (!words) return "";
  return searchFoods(foods, words, language).some((food) => food.id !== current) ? words : "";
}
