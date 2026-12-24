import { newId, nowIso, setLevelCommand, takeOutCommand } from "../data/commands";
import type { ApiRecipe, Command } from "../data/speis";
import {
  addDays,
  byExpiry,
  type FoodChoice,
  type IsoDate,
  type Level,
  type Location,
  namedExactly,
  resolve,
  type StockItem,
  searchFoods,
  urgencyGroup,
} from "../ui/model";

type SaveRecipe = Extract<Command, { type: "save_recipe" }>;

export type Ingredient = { foodId: string; amount: string; staple: boolean };

export type Recipe = {
  id: string;
  name: string;
  servings: number;
  steps: string;
  ingredients: Ingredient[];
};

export type RecipeDraft = Omit<Recipe, "id">;

/** True when any editable field of a recipe differs from its starting draft. */
export function draftChanged(draft: RecipeDraft, initial: RecipeDraft): boolean {
  return (
    draft.name !== initial.name ||
    draft.servings !== initial.servings ||
    draft.steps !== initial.steps ||
    draft.ingredients.length !== initial.ingredients.length ||
    draft.ingredients.some((item, index) => {
      const other = initial.ingredients[index];
      return (
        !other ||
        item.foodId !== other.foodId ||
        item.amount !== other.amount ||
        item.staple !== other.staple
      );
    })
  );
}

function fromSave(command: SaveRecipe): Recipe {
  return {
    id: command.recipe_id,
    name: command.name.trim(),
    servings: command.servings,
    steps: (command.steps ?? "").trim(),
    ingredients: command.ingredients.map((i) => ({
      foodId: i.food_id,
      amount: (i.amount ?? "").trim(),
      staple: i.staple ?? false,
    })),
  };
}

const byName = (a: Recipe, b: Recipe) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.id.localeCompare(b.id);

/** The server's recipes with the outbox's saves and deletes applied in order. */
export function toRecipes(server: readonly ApiRecipe[], pending: readonly Command[]): Recipe[] {
  const recipes = new Map<string, Recipe>(
    server.map((r) => [
      r.id,
      {
        id: r.id,
        name: r.name,
        servings: r.servings,
        steps: r.steps,
        ingredients: r.ingredients.map((i) => ({
          foodId: i.food_id,
          amount: i.amount ?? "",
          staple: i.staple ?? false,
        })),
      },
    ]),
  );
  for (const command of pending) {
    if (command.type === "save_recipe") recipes.set(command.recipe_id, fromSave(command));
    if (command.type === "delete_recipe") recipes.delete(command.recipe_id);
  }
  return [...recipes.values()].sort(byName);
}

export function saveRecipeCommand(id: string, draft: RecipeDraft): SaveRecipe {
  return {
    type: "save_recipe",
    id: newId(),
    occurred_at: nowIso(),
    recipe_id: id,
    name: draft.name.trim(),
    servings: draft.servings,
    steps: draft.steps.trim(),
    ingredients: draft.ingredients.map((i) => ({
      food_id: i.foodId,
      amount: i.amount.trim(),
      staple: i.staple,
    })),
  };
}

/** Foods that match the text and can go in a recipe: not pet food, and not in it already. */
export function ingredientChoices(
  foods: readonly FoodChoice[],
  text: string,
  used: ReadonlySet<string>,
  language?: "de" | "en",
): FoodChoice[] {
  return searchFoods(foods, text, language).filter(
    (f) => f.category !== "petfood" && !used.has(f.id),
  );
}

/** Cooking uses the first batch by expiry, keeping stock order for ties. */
export function firstBatches(stock: readonly StockItem[]): Map<string, StockItem> {
  const first = new Map<string, StockItem>();
  for (const lot of stock) {
    const current = first.get(lot.foodId);
    if (!current || byExpiry(lot, current) < 0) first.set(lot.foodId, lot);
  }
  return first;
}

function pastUseBy(lot: StockItem, today: IsoDate) {
  return lot.dateKind === "use_by" && lot.expiresOn !== null && lot.expiresOn < today;
}

/** Offer the first batch of each food, in the same order as the recipe matcher. */
export function kitchenIngredients(
  stock: readonly StockItem[],
  foods: ReadonlyMap<string, FoodChoice>,
  used: ReadonlySet<string>,
  today: IsoDate,
): FoodChoice[] {
  const picks: FoodChoice[] = [];
  for (const lot of [...firstBatches(stock).values()].sort(byExpiry)) {
    if (used.has(lot.foodId) || pastUseBy(lot, today)) continue;
    const food = foods.get(lot.foodId);
    if (food && food.category !== "petfood") picks.push(food);
    if (picks.length === 4) break;
  }
  return picks;
}

export function deleteRecipeCommand(id: string): Command {
  return { type: "delete_recipe", id: newId(), occurred_at: nowIso(), recipe_id: id };
}

export type IngredientMatch = {
  ingredient: Ingredient;
  food: FoodChoice | undefined;
  status: "home" | "missing" | "staple";
  /** The batch that expires first, which cooking uses. */
  lot: StockItem | null;
  /** That batch expires today, is overdue, or expires in the next three days. */
  soon: boolean;
};

export type RecipeMatch = {
  recipe: Recipe;
  ingredients: IngredientMatch[];
  /** Ingredients that count: everything except staples, which count as at home. */
  counted: number;
  atHome: number;
  missing: IngredientMatch[];
  /** At home and expiring soon, the soonest first. */
  soon: IngredientMatch[];
};

function isSoon(lot: StockItem, today: IsoDate): boolean {
  const group = urgencyGroup(lot.expiresOn, today);
  return group === "today" || group === "next3";
}

/** Which ingredients are at home, which are missing, and which use food that expires soon. */
export function matchRecipe(
  recipe: Recipe,
  batches: ReadonlyMap<string, StockItem>,
  foods: ReadonlyMap<string, FoodChoice>,
  today: IsoDate,
): RecipeMatch {
  const ingredients = recipe.ingredients.map((ingredient): IngredientMatch => {
    const food = foods.get(ingredient.foodId);
    const lot = batches.get(ingredient.foodId) ?? null;
    const status = ingredient.staple ? "staple" : lot ? "home" : "missing";
    return { ingredient, food, status, lot, soon: lot !== null && isSoon(lot, today) };
  });
  const counted = ingredients.filter((i) => i.status !== "staple");
  return {
    recipe,
    ingredients,
    counted: counted.length,
    atHome: counted.filter((i) => i.status === "home").length,
    missing: counted.filter((i) => i.status === "missing"),
    soon: ingredients
      .filter((i) => i.soon)
      .sort((a, b) => (a.lot && b.lot ? byExpiry(a.lot, b.lot) : 0)),
  };
}

/**
 * Recipes that use food expiring soon: the most such ingredients first, then the soonest date,
 * then the fewest missing ingredients.
 */
export function suggestions(matches: readonly RecipeMatch[]): RecipeMatch[] {
  const first = (m: RecipeMatch) => m.soon[0]?.lot?.expiresOn ?? "9999-12-31";
  return matches
    .filter((m) => m.soon.length > 0)
    .sort(
      (a, b) =>
        b.soon.length - a.soon.length ||
        first(a).localeCompare(first(b)) ||
        a.missing.length - b.missing.length ||
        byName(a.recipe, b.recipe),
    );
}

/** Prefer a dish that uses food due today. Never feature overdue use-by food. */
export function dinnerIdea(ranked: readonly RecipeMatch[], today: IsoDate) {
  const eligible = ranked.filter(
    (match) => !match.soon.some(({ lot }) => lot && pastUseBy(lot, today)),
  );
  return (
    eligible.find((match) => match.soon.some(({ lot }) => lot?.expiresOn === today)) ?? eligible[0]
  );
}

export type CookChoice = "used_up" | "some_left" | "not_used";

/** Food that expires soon and is still sealed is usually used up; the rest usually has some left. */
export function defaultChoice(match: IngredientMatch): CookChoice {
  return match.soon && match.lot?.openedOn === null ? "used_up" : "some_left";
}

/** A plain number such as "2" counts units. Any other amount, such as "500 g", is one unit. */
export function unitsOf(amount: string): number {
  const units = /^\s*(\d{1,3})\s*$/.exec(amount)?.[1];
  return units ? Math.max(1, Number(units)) : 1;
}

const LOWER: Record<Level, Level | null> = { full: "half", half: "low", low: null };

export type Leftovers = {
  name: string;
  portions: number;
  fridge: Location;
  /** A custom food made from this recipe before, so the leftovers stay one food. */
  food: FoodChoice | undefined;
  today: IsoDate;
};

export const LEFTOVER_DAYS = 3;

/** The food that holds a recipe's leftovers: a custom leftovers food with the recipe's name. */
export function leftoverFood(name: string, foods: readonly FoodChoice[]): FoodChoice | undefined {
  return foods.find((f) => f.custom && f.category === "leftovers" && namedExactly(f.names, name));
}

/** The stock commands for "Done cooking": what was used, and the leftovers that go in the fridge. */
export function cookCommands(
  rows: readonly { match: IngredientMatch; choice: CookChoice }[],
  leftovers: Leftovers | null,
): Command[] {
  const commands: Command[] = [];
  for (const { match, choice } of rows) {
    const lot = match.lot;
    if (!lot || match.status !== "home" || choice === "not_used") continue;
    if (choice === "used_up") {
      commands.push(takeOutCommand(lot, "eaten", unitsOf(match.ingredient.amount)));
      continue;
    }
    if (lot.counted) {
      // Pieces have no level: some left takes the recipe's pieces and leaves at least one.
      const units = Math.min(unitsOf(match.ingredient.amount), lot.units - 1);
      if (units > 0) commands.push(takeOutCommand(lot, "eaten", units));
      continue;
    }
    const lower = LOWER[lot.level];
    if (lower) commands.push(setLevelCommand(lot, lower));
  }
  if (leftovers && leftovers.portions > 0) {
    let foodId = leftovers.food?.id;
    if (foodId === undefined) {
      foodId = newId();
      commands.push({
        type: "create_food",
        id: foodId,
        occurred_at: nowIso(),
        name: leftovers.name.trim(),
        category: "leftovers",
        location_kind: "fridge",
        date_kind: "use_by",
      });
    }
    commands.push({
      type: "add",
      id: newId(),
      occurred_at: nowIso(),
      food_id: foodId,
      location_id: leftovers.fridge.id,
      expires_on: addDays(leftovers.today, leftoverDays(leftovers)),
      date_kind: "use_by",
      estimated: true,
      units: leftovers.portions,
    });
  }
  return commands;
}

/** Days until the leftovers expire, for the sheet's caption. */
export function leftoverDays(leftovers: Pick<Leftovers, "food" | "fridge">): number {
  return resolve(leftovers.food?.predictions[leftovers.fridge.id])?.days ?? LEFTOVER_DAYS;
}
