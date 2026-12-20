import { describe, expect, it } from "vitest";
import type { FoodChoice } from "./model";
import { suggestFoods } from "./model";
import { shoppingVariantOptions } from "./ShoppingAdd";

function choice(
  id: string,
  names: { de: string; en: string },
  aliases: string[],
  variants: string[] = [],
): FoodChoice {
  return {
    id,
    names,
    aliases,
    short: { de: names.de.slice(0, 2), en: names.en.slice(0, 2) },
    icon: null,
    category: id === "paprika_powder" ? "spices" : "vegetables",
    tile: id === "paprika_powder" ? "amber" : "green",
    locationKind: id === "paprika_powder" ? "pantry" : "fridge",
    defaultLocationId: null,
    predictions: {},
    kindDays: {},
    openedDays: null,
    dateKind: "best_before",
    addCount: 0,
    minQuantity: 1,
    custom: false,
    homemade: false,
    variants,
    needsVariant: false,
    packSize: null,
  };
}

const bellPepper = choice(
  "bell_pepper",
  { de: "Paprika", en: "Bell pepper" },
  ["Paprika rot", "Paprika gelb", "Paprika grün", "Paprika Mix"],
  ["Rot", "Gelb", "Grün", "Gemischt"],
);

const paprikaPowder = choice("paprika_powder", { de: "Paprikapulver", en: "Paprika powder" }, [
  "Paprika edelsüß",
  "Paprika rosenscharf",
  "Paprika geräuchert",
]);

const foods = [bellPepper, paprikaPowder];

describe("shoppingVariantOptions", () => {
  const chipsFor = (food: FoodChoice) => food.variants.map((v) => ({ value: v, label: v }));
  const shownName = (food: FoodChoice) => food.names.de;

  it("attaches 'edelsüß' to Paprikapulver rather than Paprika for 'Paprika Pulver edelsüß'", () => {
    const suggestions = suggestFoods(foods, "Paprika Pulver edelsüß", "de");
    const options = shoppingVariantOptions(
      suggestions,
      "Paprika Pulver edelsüß",
      shownName,
      chipsFor,
    );
    expect(options).toEqual([{ kind: "food", food: paprikaPowder, variant: "edelsüß" }]);
  });

  it("attaches 'edelsüß' to Paprikapulver for 'Paprikapulver edelsüß'", () => {
    const suggestions = suggestFoods(foods, "Paprikapulver edelsüß", "de");
    const options = shoppingVariantOptions(
      suggestions,
      "Paprikapulver edelsüß",
      shownName,
      chipsFor,
    );
    expect(options).toEqual([{ kind: "food", food: paprikaPowder, variant: "edelsüß" }]);
  });

  it("suggests the bell pepper variant for 'Paprika rot'", () => {
    const suggestions = suggestFoods(foods, "Paprika rot", "de");
    const options = shoppingVariantOptions(suggestions, "Paprika rot", shownName, chipsFor);
    expect(options).toEqual([{ kind: "food", food: bellPepper, variant: "Rot" }]);
  });

  it("does not turn 'Paprika Pulver' into a bell pepper variant", () => {
    const suggestions = suggestFoods(foods, "Paprika Pulver", "de");
    const options = shoppingVariantOptions(suggestions, "Paprika Pulver", shownName, chipsFor);
    expect(options).toEqual([]);
  });

  it("matches spaced compound names like 'Chili Pulver scharf' without manual aliases", () => {
    const chili = choice("chili", { de: "Chili", en: "Chili" }, []);
    const chiliPowder = choice("chili_powder", { de: "Chilipulver", en: "Chili powder" }, []);
    const catalog = [chili, chiliPowder];
    const suggestions = suggestFoods(catalog, "Chili Pulver scharf", "de");
    const options = shoppingVariantOptions(suggestions, "Chili Pulver scharf", shownName, chipsFor);
    expect(options).toEqual([{ kind: "food", food: chiliPowder, variant: "scharf" }]);
  });
});
