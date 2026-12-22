import { describe, expect, it } from "vitest";
import type { FoodChoice } from "../ui/model";
import { searchHave } from "./answer";

function makeFood(id: string, de: string, en: string): FoodChoice {
  return {
    id,
    names: { de, en },
    short: { de: de.slice(0, 2), en: en.slice(0, 2) },
    icon: null,
    category: "dairy",
    tile: "blue",
    locationKind: "fridge",
    defaultLocationId: null,
    predictions: {},
    kindDays: {},
    openedDays: null,
    dateKind: "best_before",
    addCount: 1,
    minQuantity: 0,
    custom: false,
    homemade: false,
    aliases: [],
    variants: [],
    needsVariant: false,
    packSize: null,
  };
}

describe("searchHave", () => {
  it("returns out-of-stock matches in also ranked after in-stock matches", () => {
    const milk = makeFood("milk", "Milch", "Milk");
    const oatMilk = makeFood("oat-milk", "Hafermilch", "Oat milk");
    const uhtMilk = makeFood("uht-milk", "H-Milch", "UHT milk");
    const buttermilk = makeFood("buttermilk", "Buttermilch", "Buttermilk");

    const result = searchHave(
      [uhtMilk, milk, buttermilk, oatMilk],
      [{ foodId: milk.id }, { foodId: oatMilk.id }],
      "Milch",
      "de",
    );

    expect(result.food?.id).toBe("milk");
    expect(result.also.map((f) => f.id)).toEqual(["oat-milk", "uht-milk", "buttermilk"]);
  });

  it("caps also at 5 items across in-stock and out-of-stock matches", () => {
    const first = makeFood("milk-0", "Milch 0", "Milk 0");
    const others = Array.from({ length: 7 }, (_, index) =>
      makeFood(`milk-${index + 1}`, `Milch ${index + 1}`, `Milk ${index + 1}`),
    );
    const result = searchHave([first, ...others], [{ foodId: first.id }], "Milch", "de");

    expect(result.food?.id).toBe("milk-0");
    expect(result.also).toHaveLength(5);
  });
});
