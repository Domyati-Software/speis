import { describe, expect, it } from "vitest";
import type { Command } from "../data/speis";
import { foodChoice, fridge, stockItem } from "../test/fixtures";
import type { FoodChoice, StockItem } from "../ui/model";
import {
  cookCommands,
  defaultChoice,
  dinnerIdea,
  draftChanged,
  firstBatches,
  ingredientChoices,
  kitchenIngredients,
  leftoverFood,
  matchRecipe,
  type Recipe,
  saveRecipeCommand,
  suggestions,
  toRecipes,
  unitsOf,
} from "./model";

const today = "2026-12-04";

function food(id: string, de: string, more: Partial<FoodChoice> = {}): FoodChoice {
  return foodChoice(id, { names: { de, en: de }, category: "pantry", ...more });
}

function lot(foodId: string, expiresOn: string | null, more: Partial<StockItem> = {}): StockItem {
  return stockItem(`${foodId}-${expiresOn}`, foodId, {
    expiresOn,
    dateKind: "use_by",
    addedOn: today,
    confirmedOn: today,
    ...more,
  });
}

const FOODS = [
  food("mince", "Hackfleisch"),
  food("tomatoes", "Tomaten"),
  food("onions", "Zwiebeln"),
  food("parmesan", "Parmesan"),
  food("salt", "Salz"),
  food("cream", "Sahne"),
];
const foods = new Map(FOODS.map((f) => [f.id, f]));

const bolognese: Recipe = {
  id: "bolognese",
  name: "Bolognese",
  servings: 4,
  steps: "",
  ingredients: [
    { foodId: "mince", amount: "500 g", staple: false },
    { foodId: "tomatoes", amount: "4", staple: false },
    { foodId: "onions", amount: "2", staple: false },
    { foodId: "parmesan", amount: "50 g", staple: false },
    { foodId: "salt", amount: "", staple: true },
  ],
};

describe("ingredientChoices", () => {
  it("prefers a whole word over a prefix when the exact ingredient is already used", () => {
    const choices = [food("rice", "Milchreis"), food("milk", "Milch"), food("uht", "H-Milch")];
    expect(ingredientChoices(choices, "milch", new Set(["milk"])).map((f) => f.id)).toEqual([
      "uht",
      "rice",
    ]);
  });

  it("offers food that matches and leaves out pet food and the recipe's own ingredients", () => {
    const choices = [
      food("chicken", "Hähnchenbrust"),
      food("chicken_soup", "Hühnersuppe mit Hähnchen"),
      food("cat_wet_food", "Katzen-Nassfutter mit Hähnchen", { category: "petfood" }),
    ];

    expect(ingredientChoices(choices, "hähnchen", new Set(["chicken_soup"]))).toEqual([choices[0]]);
  });
});

it("offers distinct kitchen ingredients by expiry, leaving out used, pet and expired use-by foods", () => {
  const catalog = new Map(foods);
  catalog.set("eggs", food("eggs", "Eier"));
  catalog.set("pet", food("pet", "Katzenfutter", { category: "petfood" }));
  const stock = [
    lot("onions", null),
    lot("not-in-catalog", today),
    lot("eggs", "2026-12-08"),
    lot("mince", "2026-12-03"),
    lot("pet", today),
    lot("eggs", today),
    lot("tomatoes", today),
    lot("cream", "2026-12-05"),
  ];
  expect(kitchenIngredients(stock, catalog, new Set(["tomatoes"]), today).map((f) => f.id)).toEqual(
    ["eggs", "cream", "onions"],
  );
});

it("uses the same first batch for cooking and suggestions, including tied dates", () => {
  const first = lot("cream", today, { id: "first" });
  const stock = [
    lot("mince", today),
    lot("mince", "2026-12-03"),
    first,
    lot("cream", today, { id: "second" }),
  ];
  const batches = firstBatches(stock);
  expect(batches.get("cream")).toBe(first);
  expect(matchRecipe(bolognese, batches, foods, today).ingredients[0]?.lot).toBe(stock[1]);
  expect(kitchenIngredients(stock, foods, new Set(), today)).toEqual([foods.get("cream")]);
});

describe("toRecipes", () => {
  it("applies the outbox's saves and deletes on top of the server, sorted by name", () => {
    const server = [
      { id: "a", name: "Chili", servings: 2, steps: "", ingredients: [], updated_at: "" },
      { id: "b", name: "Apfelkuchen", servings: 8, steps: "", ingredients: [], updated_at: "" },
    ];
    const edited = saveRecipeCommand("a", {
      name: " Chili sin carne ",
      servings: 3,
      steps: "",
      ingredients: [{ foodId: "onions", amount: " 2 ", staple: false }],
    });
    const pending: Command[] = [
      edited,
      { type: "delete_recipe", id: "x", occurred_at: "", recipe_id: "b" },
      saveRecipeCommand("c", { name: "bolognese", servings: 4, steps: "", ingredients: [] }),
    ];

    const recipes = toRecipes(server, pending);

    expect(recipes.map((r) => r.name)).toEqual(["bolognese", "Chili sin carne"]);
    expect(recipes[1]?.ingredients).toEqual([{ foodId: "onions", amount: "2", staple: false }]);
  });
});

describe("matchRecipe", () => {
  it("counts what is at home without the staples and finds what expires soon", () => {
    const stock = [
      lot("mince", today),
      lot("tomatoes", "2026-12-06", { dateKind: "best_before" }),
      lot("tomatoes", "2026-12-20"),
      lot("onions", null),
    ];

    const match = matchRecipe(bolognese, firstBatches(stock), foods, today);

    expect([match.atHome, match.counted]).toEqual([3, 4]);
    expect(match.missing.map((m) => m.ingredient.foodId)).toEqual(["parmesan"]);
    expect(match.soon.map((m) => m.ingredient.foodId)).toEqual(["mince", "tomatoes"]);
    expect(match.ingredients[1]?.lot?.expiresOn).toBe("2026-12-06");
    expect(match.ingredients[4]?.status).toBe("staple");
  });
});

describe("suggestions", () => {
  it("features food due today ahead of later matches and skips overdue use-by batches", () => {
    const dish = (foodId: string, expiresOn: string) =>
      matchRecipe(
        { ...bolognese, ingredients: [{ foodId, amount: "", staple: false }] },
        firstBatches([lot(foodId, expiresOn)]),
        foods,
        today,
      );
    const later = dish("cream", "2026-12-05");
    const now = dish("mince", today);
    const past = dish("mince", "2026-12-03");
    expect(dinnerIdea([past, later, now], today)).toBe(now);
    expect(dinnerIdea([past, later], today)).toBe(later);
    expect(dinnerIdea([past], today)).toBeUndefined();
  });

  it("puts the recipe that rescues the most food first and skips recipes with nothing urgent", () => {
    const pasta: Recipe = {
      ...bolognese,
      id: "pasta",
      name: "Sahnepasta",
      ingredients: [{ foodId: "cream", amount: "", staple: false }],
    };
    const soup: Recipe = { ...bolognese, id: "soup", name: "Suppe", ingredients: [] };
    const stock = [lot("mince", today), lot("tomatoes", "2026-12-05"), lot("cream", "2026-12-03")];
    const matches = [pasta, soup, bolognese].map((r) =>
      matchRecipe(r, firstBatches(stock), foods, today),
    );

    expect(suggestions(matches).map((m) => m.recipe.name)).toEqual(["Bolognese", "Sahnepasta"]);
  });
});

describe("cooking", () => {
  const stock = [
    lot("mince", today),
    lot("tomatoes", "2026-12-06", { units: 6 }),
    lot("onions", null, { units: 5, level: "half", openedOn: "2026-12-01" }),
  ];
  const match = matchRecipe(bolognese, firstBatches(stock), foods, today);
  const [mince, tomatoes, onions, parmesan, salt] = match.ingredients;

  it("expects sealed food that expires soon to be used up and the rest to have some left", () => {
    expect([mince, tomatoes, onions].map((m) => m && defaultChoice(m))).toEqual([
      "used_up",
      "used_up",
      "some_left",
    ]);
  });

  it("reads a plain number as units and anything else as one unit", () => {
    expect(["2", " 12 ", "500 g", "", "1 Dose"].map(unitsOf)).toEqual([2, 12, 1, 1, 1]);
  });

  it("uses up the units, lowers the level, and skips missing and staple food", () => {
    if (!mince || !tomatoes || !onions || !parmesan || !salt) throw new Error("five ingredients");
    const commands = cookCommands(
      [
        { match: mince, choice: "used_up" },
        { match: tomatoes, choice: "used_up" },
        { match: onions, choice: "some_left" },
        { match: parmesan, choice: "used_up" },
        { match: salt, choice: "used_up" },
      ],
      null,
    );

    expect(commands.map(({ id: _, occurred_at: __, ...rest }) => rest)).toEqual([
      { type: "use_up", lot: mince.lot?.key, units: 1 },
      { type: "use_up", lot: tomatoes.lot?.key, units: 4 },
      { type: "set_level", lot: onions.lot?.key, level: "low" },
    ]);
  });

  it("takes the pieces of a counted food that has some left, and always leaves one", () => {
    if (!tomatoes) throw new Error("tomatoes");
    const counted = { ...tomatoes, lot: tomatoes.lot && { ...tomatoes.lot, counted: true } };
    const few = { ...counted, lot: counted.lot && { ...counted.lot, units: 3 } };
    const commands = cookCommands(
      [
        { match: counted, choice: "some_left" },
        { match: few, choice: "some_left" },
      ],
      null,
    );
    expect(commands.map((c) => ("units" in c ? c.units : c.type))).toEqual([4, 2]);
  });

  it("puts leftovers in the fridge as a new leftovers food, and reuses it next time", () => {
    const first = cookCommands([], {
      name: "Bolognese",
      portions: 2,
      fridge,
      food: undefined,
      today,
    });
    const created = first[0];
    if (created?.type !== "create_food") throw new Error("creates the food first");
    expect(created).toMatchObject({
      name: "Bolognese",
      category: "leftovers",
      date_kind: "use_by",
    });
    expect(first[1]).toMatchObject({
      type: "add",
      food_id: created.id,
      location_id: "fridge",
      expires_on: "2026-12-07",
      date_kind: "use_by",
      estimated: true,
      units: 2,
    });

    const made = food(created.id, "Bolognese", {
      custom: true,
      category: "leftovers",
      predictions: { fridge: { fixed: null, learned: null, built_in: 4 } },
    });
    const again = cookCommands([], {
      name: "Bolognese",
      portions: 1,
      fridge,
      food: leftoverFood("bolognese", [...FOODS, made]),
      today,
    });
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ food_id: created.id, expires_on: "2026-12-08", units: 1 });
  });

  it("detects when any editable recipe field differs from its starting draft", () => {
    const base = {
      name: "Bolognese",
      servings: 2,
      steps: "Köcheln lassen.",
      ingredients: [{ foodId: "mince", amount: "500 g", staple: false }],
    };
    const asRecipe: Recipe = { id: "r1", ...base };
    expect(draftChanged({ ...base }, asRecipe)).toBe(false);
    expect(draftChanged({ ...base, name: "Ragu" }, asRecipe)).toBe(true);
    expect(draftChanged({ ...base, servings: 4 }, asRecipe)).toBe(true);
    expect(draftChanged({ ...base, steps: "" }, asRecipe)).toBe(true);
    expect(
      draftChanged(
        { ...base, ingredients: [{ foodId: "mince", amount: "600 g", staple: false }] },
        asRecipe,
      ),
    ).toBe(true);
    expect(draftChanged({ ...base, ingredients: [] }, asRecipe)).toBe(true);
  });
});
