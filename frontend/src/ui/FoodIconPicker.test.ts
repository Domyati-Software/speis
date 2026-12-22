import { describe, expect, it } from "vitest";
import type { CategoryInfo } from "../data/map";
import { buildIconChoices, filterIconChoices, recommendedIconsForCategory } from "./FoodIconPicker";
import type { FoodChoice } from "./model";

const CATEGORIES: readonly Pick<CategoryInfo, "icon" | "name">[] = [
  { icon: "mortar-pestle", name: { de: "Gewürze", en: "Spices" } },
  { icon: "milk", name: { de: "Milchprodukte & Eier", en: "Dairy & eggs" } },
];

const FOODS: readonly Pick<FoodChoice, "icon" | "names" | "aliases" | "custom">[] = [
  {
    icon: "salt-shaker",
    names: { de: "Salz", en: "Salt" },
    aliases: ["Meersalz", "Fleur de Sel"],
    custom: false,
  },
  {
    icon: "mortar-pestle",
    names: { de: "Zimt", en: "Cinnamon" },
    aliases: ["Zimtstangen"],
    custom: false,
  },
  {
    icon: "jug",
    names: { de: "Eigenes Produkt", en: "Custom product" },
    aliases: ["IgnoreMe"],
    custom: true,
  },
];

describe("FoodIconPicker helpers", () => {
  it("builds localized labels and search terms from catalog categories and foods", () => {
    const de = buildIconChoices(FOODS, CATEGORIES, "de");
    const spice = de.find((c) => c.icon === "mortar-pestle");
    const salt = de.find((c) => c.icon === "salt-shaker");
    expect(spice?.label).toBe("Gewürze");
    expect(salt?.label).toBe("Salz");

    const en = buildIconChoices(FOODS, CATEGORIES, "en");
    expect(en.find((c) => c.icon === "mortar-pestle")?.label).toBe("Spices");
    expect(en.find((c) => c.icon === "salt-shaker")?.label).toBe("Salt");
  });

  it("matches German, English, aliases, diacritics, and icon keys", () => {
    const choices = buildIconChoices(FOODS, CATEGORIES, "de");
    expect(filterIconChoices(choices, "gewurze").map((c) => c.icon)).toContain("mortar-pestle");
    expect(filterIconChoices(choices, "cinnamon").map((c) => c.icon)).toContain("mortar-pestle");
    expect(filterIconChoices(choices, "meersalz").map((c) => c.icon)).toContain("salt-shaker");
    expect(filterIconChoices(choices, "salt shaker").map((c) => c.icon)).toContain("salt-shaker");
    expect(filterIconChoices(choices, "IgnoreMe")).toEqual([]);
  });

  it("recommends spice icons for the spices category", () => {
    expect(recommendedIconsForCategory("spices", "mortar-pestle")).toEqual([
      "mortar-pestle",
      "seasoning-mix",
      "dried-herbs",
      "salt-shaker",
      "pepper-mill",
      "paprika-powder",
      "chili-powder",
      "curry-powder",
      "garam-masala",
      "sumac",
      "onion-powder",
      "garlic-powder",
    ]);
    expect(recommendedIconsForCategory("dairy", "milk")).toEqual(["milk"]);
    expect(recommendedIconsForCategory("custom-1", null)).toEqual([]);
  });
});
