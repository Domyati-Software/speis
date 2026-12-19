import { describe, expect, it } from "vitest";
import type { CategoryInfo } from "../data/map";
import { canCreateCategory, filterCategories, groupCategories } from "./CategoryPicker";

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
