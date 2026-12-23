import type { ParseKeys } from "i18next";
import { compactText, type Language, type Names, searchFoods } from "../ui/model";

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

// Only use a catalog key for these hints. A household can change a food's icon.
export const receiptClues: ReadonlyMap<string, ParseKeys> = new Map<string, ParseKeys>([
  ["tomato_paste", "add.receipt.clues.tomatoPaste"],
  ["passata", "add.receipt.clues.passata"],
  ["canned_tomatoes", "add.receipt.clues.cannedTomatoes"],
  ["tomatoes", "add.receipt.clues.tomatoes"],
  ["milk", "add.receipt.clues.milk"],
  ["uht_milk", "add.receipt.clues.uht"],
  ["cream", "add.receipt.clues.cream"],
  ["sour_cream", "add.receipt.clues.sourCream"],
]);

type SearchFood = { id: string; names: Names; aliases?: readonly string[]; category?: string };

/** A dot can stand for omitted letters in a receipt compound, such as TOM.MARK.
 * Only promote an unambiguous match. Keep the alternatives for the same prefix. */
export function receiptMatches<T extends SearchFood>(
  foods: readonly T[],
  query: string,
  language: Language,
): { matches: T[]; likely?: T } {
  const match = /^(\p{L}{3,})\.\s*(\p{L}{3,})$/u.exec(query.trim());
  if (match?.[1] && match[2]) {
    const start = compactText(match[1]);
    const end = compactText(match[2]);
    const alternatives = searchFoods(foods, match[1], language)
      .map((food) => ({
        food,
        words: [...Object.values(food.names), ...(food.aliases ?? [])]
          .map(compactText)
          .filter((word) => word.startsWith(start)),
      }))
      .filter(({ words }) => words.length > 0);
    const candidates = alternatives.filter(({ words }) =>
      words.some((word) => word.endsWith(end) && word.length >= start.length + end.length),
    );
    const likely = candidates[0]?.food;
    if (likely && candidates.length === 1) {
      // Similar products (for example paste and passata) should be easy to compare.
      const others = alternatives.map(({ food }) => food).filter((food) => food !== likely);
      const related = others.filter((food) => food.category === likely.category);
      const rest = others.filter((food) => food.category !== likely.category);
      return { matches: [likely, ...related, ...rest], likely };
    }
  }
  return { matches: searchFoods(foods, query, language) };
}

/**
 * What the food search for a receipt line starts with: the line's words when they find a food other
 * than `current`, the food the line has now, and nothing otherwise. A field holding words that find
 * nothing offers only a new food named after the receipt, so it starts empty instead.
 */
export function openingQuery<T extends SearchFood>(
  foods: readonly T[],
  printed: string,
  language: Language,
  current?: string,
): string {
  const words = lineWords(printed);
  if (!words) return "";
  return receiptMatches(foods, words, language).matches.some((food) => food.id !== current)
    ? words
    : "";
}
