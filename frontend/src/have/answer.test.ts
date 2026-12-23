import { describe, expect, it } from "vitest";
import { foodChoice, stockItem } from "../test/fixtures";
import type { IsoDate } from "../ui/model";
import { answerFor, searchHave } from "./answer";

function food(id: string, de: string, en: string) {
  return foodChoice(id, { names: { de, en } });
}

const eggs = foodChoice("eggs", { names: { de: "Eier", en: "Eggs" }, minQuantity: 1 });

describe("answerFor", () => {
  it("answers yes, unsure after three weeks without a confirmation, and no", () => {
    const today = "2026-12-04";
    const lot = (expiresOn: IsoDate | null, confirmedOn = today, units = 1) =>
      stockItem(`eggs-${expiresOn}`, "eggs", { expiresOn, addedOn: today, confirmedOn, units });
    const fresh = [lot("2026-12-07", today, 2), lot("2026-12-20", today, 4)];

    expect(answerFor(eggs, fresh, today)).toMatchObject({ kind: "yes", units: 6 });
    expect(answerFor(eggs, [lot("2026-12-20", "2026-11-12")], today)).toMatchObject({
      kind: "unsure",
      confirmedOn: "2026-11-12",
    });
    expect(answerFor(eggs, [lot(null, "2026-11-24")], today).kind).toBe("yes");
    expect(answerFor(eggs, [], today)).toEqual({ kind: "no", food: eggs });
  });
});

describe("searchHave", () => {
  const foods = [
    food("cream", "Sahne", "Cream"),
    food("egg_noodles", "Eiernudeln", "Egg noodles"),
    eggs,
  ];

  it("picks the food named like the query, and lists other matches in stock", () => {
    const stock = [{ foodId: "egg_noodles" }, { foodId: "eggs" }];

    const result = searchHave(foods, stock, "eier");

    expect(result.food?.id).toBe("eggs");
    expect(result.also.map((f) => f.id)).toEqual(["egg_noodles"]);
    // Asking for eggs is about eggs, even when only the noodles are at home.
    expect(searchHave(foods, [{ foodId: "egg_noodles" }], "eier").food?.id).toBe("eggs");
    expect(searchHave(foods, stock, "  ")).toEqual({ food: null, also: [], custom: [] });
  });

  it("keeps a custom product accessible when only its catalog match is in stock", () => {
    const custom = { ...food("custom", "Eier", "Eier"), custom: true };
    const result = searchHave([...foods, custom], [{ foodId: "eggs" }], "eier");
    expect(result.food?.id).toBe("eggs");
    expect(result.custom).toEqual([custom]);
  });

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
