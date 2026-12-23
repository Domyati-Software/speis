import { describe, expect, it } from "vitest";
import { foodChoice } from "../test/fixtures";
import { searchHave } from "./answer";

function food(id: string, de: string, en: string) {
  return foodChoice(id, { names: { de, en } });
}

describe("searchHave", () => {
  it("returns out-of-stock matches in also ranked after in-stock matches", () => {
    const milk = food("milk", "Milch", "Milk");
    const oatMilk = food("oat-milk", "Hafermilch", "Oat milk");
    const uhtMilk = food("uht-milk", "H-Milch", "UHT milk");
    const buttermilk = food("buttermilk", "Buttermilch", "Buttermilk");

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
    const first = food("milk-0", "Milch 0", "Milk 0");
    const others = Array.from({ length: 7 }, (_, index) =>
      food(`milk-${index + 1}`, `Milch ${index + 1}`, `Milk ${index + 1}`),
    );
    const result = searchHave([first, ...others], [{ foodId: first.id }], "Milch", "de");

    expect(result.food?.id).toBe("milk-0");
    expect(result.also).toHaveLength(5);
  });
});
