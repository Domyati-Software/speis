import { driftOf } from "../ui/drift";
import {
  byExpiry,
  type FoodChoice,
  type IsoDate,
  namedExactly,
  type StockItem,
  searchFoods,
} from "../ui/model";

export type Answer =
  | { kind: "yes"; food: FoodChoice; lots: StockItem[]; units: number }
  | { kind: "unsure"; food: FoodChoice; lots: StockItem[]; units: number; confirmedOn: IsoDate }
  | { kind: "no"; food: FoodChoice };

/**
 * Yes when the food is in stock and at least one lot is not unsure. Unsure when it is in stock
 * but every lot has drifted into unsure. No when none is in stock.
 */
export function answerFor(food: FoodChoice, stock: readonly StockItem[], today: IsoDate): Answer {
  const lots = stock.filter((item) => item.foodId === food.id).sort(byExpiry);
  if (lots.length === 0) return { kind: "no", food };
  const units = lots.reduce((sum, lot) => sum + lot.units, 0);
  const confirmedOn =
    lots
      .map((lot) => lot.confirmedOn)
      .sort()
      .at(-1) ?? today;
  const foodsById = new Map([[food.id, food]]);
  if (lots.every((lot) => driftOf(lot, stock, foodsById, today).unsure)) {
    return { kind: "unsure", food, lots, units, confirmedOn };
  }
  return { kind: "yes", food, lots, units };
}

/**
 * The food a "Do I have" search is about, and the other matching foods in stock. A food named
 * exactly like the query wins, then a food that is in stock, then the search order.
 */
export function searchHave(
  foods: readonly FoodChoice[],
  stock: readonly StockItem[],
  query: string,
  language?: "de" | "en",
): { food: FoodChoice | null; also: FoodChoice[]; custom: FoodChoice[] } {
  if (query.trim() === "") return { food: null, also: [], custom: [] };
  const inStock = new Set(stock.map((item) => item.foodId));
  const rank = (food: FoodChoice) =>
    (namedExactly(food.names, query) ? 0 : 2) + (inStock.has(food.id) ? 0 : 1);
  const matches = searchFoods(foods, query, language)
    .map((food, index) => ({ food, index }))
    .sort((a, b) => rank(a.food) - rank(b.food) || a.index - b.index)
    .map(({ food }) => food);
  const [food = null, ...rest] = matches;
  return {
    food,
    also: rest.filter((other) => inStock.has(other.id)).slice(0, 5),
    custom: matches.filter((match) => match.custom),
  };
}
