import { describe, expect, it } from "vitest";
import { foodChoice } from "../test/fixtures";
import type { FoodChoice } from "./model";
import { suggestFoods } from "./model";
import { shoppingVariantOptions } from "./ShoppingAdd";

const bellPepper = foodChoice("bell_pepper", {
  names: { de: "Paprika", en: "Bell pepper" },
  aliases: ["Paprika rot", "Paprika gelb", "Paprika grün", "Paprika Mix"],
  variants: ["Rot", "Gelb", "Grün", "Gemischt"],
});

const paprikaPowder = foodChoice("paprika_powder", {
  names: { de: "Paprikapulver", en: "Paprika powder" },
  aliases: ["Paprika edelsüß", "Paprika rosenscharf", "Paprika geräuchert"],
});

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
    const chili = foodChoice("chili", { names: { de: "Chili", en: "Chili" } });
    const chiliPowder = foodChoice("chili_powder", {
      names: { de: "Chilipulver", en: "Chili powder" },
    });
    const catalog = [chili, chiliPowder];
    const suggestions = suggestFoods(catalog, "Chili Pulver scharf", "de");
    const options = shoppingVariantOptions(suggestions, "Chili Pulver scharf", shownName, chipsFor);
    expect(options).toEqual([{ kind: "food", food: chiliPowder, variant: "scharf" }]);
  });
});
