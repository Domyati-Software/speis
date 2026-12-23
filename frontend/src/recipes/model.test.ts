import { describe, expect, it } from "vitest";
import type { Command } from "../data/speis";
import { answerFor, searchHave } from "../have/answer";
import type { FoodChoice, Location, StockItem } from "../ui/model";
import {
  cookCommands,
  defaultChoice,
  dinnerIdea,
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
const fridge: Location = { id: "fridge", name: "Kühlschrank", kind: "fridge" };

function food(id: string, de: string, more: Partial<FoodChoice> = {}): FoodChoice {
  return {
    id,
    names: { de, en: de },
    short: { de: "Xx", en: "Xx" },
    icon: null,
    category: "pantry",
    tile: "cream",
    locationKind: "fridge",
    defaultLocationId: null,
    predictions: {},
    kindDays: {},
    openedDays: null,
    dateKind: "best_before",
    addCount: 0,
    minQuantity: 1,
    custom: false,
    homemade: false,
    aliases: [],
    variants: [],
    needsVariant: false,
    packSize: null,
    ...more,
  };
}

function lot(foodId: string, expiresOn: string | null, more: Partial<StockItem> = {}): StockItem {
  return {
    id: `${foodId}-${expiresOn}`,
    key: { food_id: foodId, location_id: "fridge", expires_on: expiresOn },
    foodId,
    names: { de: foodId, en: foodId },
    short: { de: "Xx", en: "Xx" },
    icon: null,
    category: "pantry",
    tile: "cream",
    location: fridge,
    level: "full",
    units: 1,
    expiresOn,
    dateKind: "use_by",
    openedOn: null,
    needsReview: false,
    estimated: false,
    homemade: false,
    variant: null,
    needsVariant: false,
    counted: false,
    predictions: {},
    openedDays: null,
    addedOn: today,
    addedBy: null,
    confirmedOn: today,
    confirmedAt: `${today}T12:00:00Z`,
    source: null,
    ...more,
  };
}

const FOODS = [
  food("mince", "Hackfleisch"),
  food("tomatoes", "Tomaten"),
  food("onions", "Zwiebeln"),
  food("parmesan", "Parmesan"),
  food("salt", "Salz"),
  food("cream", "Sahne"),
  food("egg_noodles", "Eiernudeln"),
  food("eggs", "Eier"),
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
  catalog.set("pet", food("pet", "Katzenfutter", { category: "petfood" }));
  const stock = [
    lot("onions", null),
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

    const match = matchRecipe(bolognese, stock, foods, today);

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
        [lot(foodId, expiresOn)],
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
    const matches = [pasta, soup, bolognese].map((r) => matchRecipe(r, stock, foods, today));

    expect(suggestions(matches).map((m) => m.recipe.name)).toEqual(["Bolognese", "Sahnepasta"]);
  });
});

describe("cooking", () => {
  const stock = [
    lot("mince", today),
    lot("tomatoes", "2026-12-06", { units: 6 }),
    lot("onions", null, { units: 5, level: "half", openedOn: "2026-12-01" }),
  ];
  const match = matchRecipe(bolognese, stock, foods, today);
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
});

describe("Do I have", () => {
  const eggs = foods.get("eggs") as FoodChoice;

  it("answers yes, unsure after three weeks without a confirmation, and no", () => {
    const fresh = [
      lot("eggs", "2026-12-07", { units: 2 }),
      lot("eggs", "2026-12-20", { units: 4 }),
    ];
    const old = [lot("eggs", "2026-12-20", { confirmedOn: "2026-11-12" })];

    expect(answerFor(eggs, fresh, today)).toMatchObject({ kind: "yes", units: 6 });
    expect(answerFor(eggs, old, today)).toMatchObject({
      kind: "unsure",
      confirmedOn: "2026-11-12",
    });
    expect(answerFor(eggs, [lot("eggs", null, { confirmedOn: "2026-11-24" })], today).kind).toBe(
      "yes",
    );
    expect(answerFor(eggs, [], today)).toEqual({ kind: "no", food: eggs });
  });

  it("picks the food named like the query, and lists other matches in stock", () => {
    const stock = [lot("egg_noodles", null), lot("eggs", null)];

    const result = searchHave(FOODS, stock, "eier");

    expect(result.food?.id).toBe("eggs");
    expect(result.also.map((f) => f.id)).toEqual(["egg_noodles"]);
    expect(searchHave(FOODS, stock, "  ")).toEqual({ food: null, also: [], custom: [] });
  });

  it("keeps a custom product accessible when only its catalog match is in stock", () => {
    const custom = { ...food("custom", "Eier"), custom: true };
    const result = searchHave([...FOODS, custom], [lot("eggs", null)], "eier");
    expect(result.food?.id).toBe("eggs");
    expect(result.custom).toEqual([custom]);
  });
});
