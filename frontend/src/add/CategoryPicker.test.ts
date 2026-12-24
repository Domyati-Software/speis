import { describe, expect, it } from "vitest";
import type { CategoryInfo } from "../data/map";
import { searchFoods } from "../ui/model";
import {
  canCreateCategory,
  filterCategories,
  groupCategories,
  suggestCategories,
} from "./CategoryPicker";

function category(
  key: string,
  de: string,
  en: string,
  icon: CategoryInfo["icon"] = "milk",
): CategoryInfo {
  return {
    key,
    name: { de, en },
    tile: "blue",
    icon,
    location_kind: "fridge",
    shelf_life_days: { fridge: 7 },
    opened_days: null,
    date_kind: "best_before",
  };
}

const SAMPLE: readonly CategoryInfo[] = [
  category("dairy", "Milchprodukte & Eier", "Dairy & eggs"),
  category("plant_milk", "Milchalternativen & Eiersatz", "Dairy & egg alternatives"),
  category("plant_protein", "Tofu & pflanzliche Alternativen", "Tofu & plant-based alternatives"),
  category("vegetables", "Gemüse", "Vegetables"),
  category("bread", "Brot & Brötchen", "Bread & rolls"),
  category("frozen", "Tiefkühl", "Frozen"),
  category("oils_vinegar", "Öle & Essig", "Oils & vinegar"),
  category("snacks", "Chips & Knabbereien", "Crisps & snacks"),
  category("petfood", "Tierfutter", "Pet food"),
  category("custom-travel", "Reiseproviant", "Travel snacks", null),
];

const LEFTOVERS = category("leftovers", "Reste", "Leftovers");

describe("filterCategories", () => {
  it("returns every category when the query is blank", () => {
    expect(filterCategories(SAMPLE, "   ")).toEqual(SAMPLE);
  });

  it("matches vegan alternative queries in both German and English", () => {
    expect(filterCategories(SAMPLE, "Eiersatz").map((c) => c.key)).toEqual(["plant_milk"]);
    expect(filterCategories(SAMPLE, "egg alternatives").map((c) => c.key)).toEqual(["plant_milk"]);
    expect(filterCategories(SAMPLE, "tofu").map((c) => c.key)).toEqual(["plant_protein"]);
    expect(filterCategories(SAMPLE, "pflanzlich").map((c) => c.key)).toEqual(["plant_protein"]);
  });

  it("matches across diacritics and multiple tokens", () => {
    expect(filterCategories(SAMPLE, "gemuse").map((c) => c.key)).toEqual(["vegetables"]);
    expect(filterCategories(SAMPLE, "essig ole").map((c) => c.key)).toEqual(["oils_vinegar"]);
  });
});

describe("groupCategories", () => {
  it("places custom categories first and orders built-in groups", () => {
    const groups = groupCategories(SAMPLE);
    expect(groups.map((g) => g.key)).toEqual([
      "custom",
      "fresh",
      "bakery",
      "frozen",
      "pantry",
      "snacks",
      "other",
    ]);
    expect(groups[0]?.items.map((c) => c.key)).toEqual(["custom-travel"]);
    expect(groups[1]?.items.map((c) => c.key)).toEqual([
      "dairy",
      "plant_milk",
      "plant_protein",
      "vegetables",
    ]);
  });

  it("omits empty groups and falls back unknown built-ins to other", () => {
    const groups = groupCategories([
      category("bread", "Brot & Brötchen", "Bread & rolls"),
      category("future_builtin", "Neu", "New", "wheat"),
    ]);
    expect(groups.map((g) => g.key)).toEqual(["bakery", "other"]);
  });
});

describe("canCreateCategory", () => {
  it("allows novel names and blocks blank, existing, and reserved names", () => {
    expect(canCreateCategory(SAMPLE, "   ", LEFTOVERS)).toBe(false);
    expect(canCreateCategory(SAMPLE, "Fermentiertes", LEFTOVERS)).toBe(true);
    expect(canCreateCategory(SAMPLE, "  gemüse ", LEFTOVERS)).toBe(false);
    expect(canCreateCategory(SAMPLE, "Vegetables", LEFTOVERS)).toBe(false);
    expect(canCreateCategory(SAMPLE, "Reste", LEFTOVERS)).toBe(false);
    expect(canCreateCategory(SAMPLE, "Leftovers", LEFTOVERS)).toBe(false);
  });
});

describe("suggestCategories", () => {
  const CHEESE = category("cheese", "Käse", "Cheese", "cheese");
  const CAKE = category("cake", "Kuchen & süßes Gebäck", "Cake & sweet pastries", "cake-slice");
  const COLD_CUTS = category("cold_cuts", "Wurst & Aufschnitt", "Sausages & cold cuts", "sausage");
  const CATEGORIES = [...SAMPLE, CHEESE, CAKE, COLD_CUTS];
  const FOODS = [
    { names: { de: "Käse in Scheiben", en: "Sliced cheese" }, aliases: [], category: "cheese" },
    {
      names: { de: "Käsealternative", en: "Cheese alternative" },
      aliases: [],
      category: "plant_milk",
    },
    { names: { de: "Frischkäse", en: "Cream cheese" }, aliases: [], category: "cheese" },
    { names: { de: "Reibekäse", en: "Grated cheese" }, aliases: [], category: "cheese" },
    { names: { de: "Hüttenkäse", en: "Cottage cheese" }, aliases: [], category: "cheese" },
    { names: { de: "Leberkäse", en: "Meatloaf" }, aliases: [], category: "cold_cuts" },
    { names: { de: "Kuchen", en: "Cake" }, aliases: [], category: "cake" },
    { names: { de: "Salat", en: "Lettuce" }, aliases: ["Feldsalat"], category: "vegetables" },
    { names: { de: "Eintopf", en: "Stew" }, aliases: [], category: "leftovers" },
  ];

  const similar = (name: string) => searchFoods(FOODS, name, "de");

  it("focuses on a dominant exact category match and filters weak tangential matches", () => {
    expect(suggestCategories("Käse", CATEGORIES, similar("Käse")).map((c) => c.key)).toEqual([
      "cheese",
    ]);
  });

  it("offers multiple plausible categories for ambiguous compounds", () => {
    expect(
      suggestCategories("Käsekuchen", CATEGORIES, similar("Käsekuchen")).map((c) => c.key),
    ).toEqual(["cake", "cheese"]);
  });

  it("derives category suggestions from matching catalog foods", () => {
    expect(
      suggestCategories("Bio Feldsalat", CATEGORIES, similar("Bio Feldsalat")).map((c) => c.key),
    ).toEqual(["vegetables"]);
  });

  it("matches a short name from the start of a word only", () => {
    const EGGS = category("dairy", "Milchprodukte & Eier", "Dairy & eggs", "milk");
    const MEAT = category("meat", "Fleisch", "Meat", "sausage");
    expect(suggestCategories("Ei", [MEAT, EGGS], []).map((c) => c.key)).toEqual(["dairy"]);
  });

  it("returns nothing for blank, one-letter, or unmatched names and ignores leftovers", () => {
    expect(suggestCategories("", CATEGORIES, similar(""))).toEqual([]);
    expect(suggestCategories("K", CATEGORIES, similar("K"))).toEqual([]);
    expect(suggestCategories("XQZJ VWKY", CATEGORIES, similar("XQZJ VWKY"))).toEqual([]);
    expect(suggestCategories("Eintopf", CATEGORIES, similar("Eintopf"))).toEqual([]);
  });
});
