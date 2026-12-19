import { describe, expect, it } from "vitest";
import { receipt, receiptReview } from "../add/receipt";
import type { FoodChoice, Location } from "../ui/model";
import { CATALOG, demoReceipt, nextLesson, taughtLines } from "./demoReceipt";

function food(key: keyof typeof CATALOG): FoodChoice {
  return {
    id: CATALOG[key],
    names: { de: key, en: key },
    short: { de: "Xx", en: "Xx" },
    icon: null,
    category: "dairy",
    tile: "blue",
    locationKind: "fridge",
    defaultLocationId: null,
    predictions: {},
    kindDays: {},
    openedDays: null,
    dateKind: "best_before",
    addCount: 0,
    minQuantity: 0,
    custom: false,
    homemade: false,
    aliases: [],
    variants: [],
    needsVariant: false,
    packSize: null,
  };
}

const catalog = (Object.keys(CATALOG) as (keyof typeof CATALOG)[]).map(food);
const locations: Location[] = [{ id: "fridge", name: "Kühlschrank", kind: "fridge" }];
const context = {
  locations,
  today: "2026-12-17",
  newId: () => "id",
  now: () => "2026-12-17T10:00:00+01:00",
};

/** Each line as "printed: how Speis read it". */
function lines(foods: readonly FoodChoice[], language: "de" | "en") {
  return demoReceipt(foods, language)?.items.map(
    ({ name, match }) =>
      `${name}: ${match.kind === "unknown" || match.kind === "not_food" ? match.kind : `${match.kind} ${match.food.names[language]}`}`,
  );
}

describe("demoReceipt", () => {
  it("reads three lines right, guesses cheese for cheesecake and leaves orange juice, grapes and a sponge unmatched", () => {
    expect(lines(catalog, "de")).toEqual([
      "BIO VOLLMILCH 1L: known milk",
      "RISPENTOMATEN 500G: known tomatoes",
      "NATURJOGHURT 500G: known yogurt",
      "KÄSEKUCHEN: suggested Käse",
      "ORANG.SFT 1L: unknown",
      "WEINTRAUBEN GRÜN 500G: unknown",
      "SPÜLSCHWAMM: unknown",
    ]);
    expect(lines(catalog, "en")?.[6]).toBe("KITCHEN SPONGE: unknown");
    expect(lines(catalog, "en")?.[4]).toBe("ORNG JUICE 1L: unknown");
    expect(lines(catalog, "en")?.[5]).toBe("GREEN GRAPES 500G: unknown");
    expect(lines(catalog, "en")?.[3]).toBe("CHEESECAKE: suggested Cheese");
  });

  it("is skipped when the catalog lacks a food the lesson needs", () => {
    for (const missing of ["orangeJuice", "cake", "slicedCheese", "milk"]) {
      expect(
        demoReceipt(
          catalog.filter((f) => f.id !== CATALOG[missing as keyof typeof CATALOG]),
          "de",
        ),
      ).toBeNull();
    }
  });

  it.each(["en", "de"] as const)(
    "guides by sample identity even when rows and labels change (%s)",
    (language) => {
      const read = demoReceipt(catalog, language);
      if (!read) throw new Error("no demo receipt");
      read.items.reverse();
      for (const item of read.items) item.name = "Same display name";
      let review = receiptReview(read, context);
      expect(nextLesson(read, review)).toEqual({ key: "orangeJuice", index: 2 });
      review = receipt(review, { type: "pick", index: 2, food: food("orangeJuice") }, context);
      expect(nextLesson(read, review)).toEqual({ key: "cake", index: 3 });
      review = receipt(review, { type: "pick", index: 3, food: food("cake") }, context);
      expect(nextLesson(read, review)).toEqual({ key: "grapes", index: 1 });
      review = receipt(
        review,
        { type: "pick", index: 1, food: { ...food("milk"), id: "custom", custom: true } },
        context,
      );
      expect(nextLesson(read, review)).toEqual({ key: "sponge", index: 0 });
      review = receipt(review, { type: "not_food", index: 0 }, context);
      expect(nextLesson(read, review)).toBeUndefined();
      expect(taughtLines(read, review).map((line) => line.key)).toEqual([
        "sponge",
        "grapes",
        "orangeJuice",
        "cake",
      ]);
    },
  );

  it("says what the person taught: cake for the wrong guess, orange juice for the unknown line", () => {
    const read = demoReceipt(catalog, "de");
    if (!read) throw new Error("no demo receipt");
    const fixed = [
      { type: "pick" as const, index: 3, food: food("cake") },
      { type: "pick" as const, index: 4, food: food("orangeJuice") },
    ].reduce((review, event) => receipt(review, event, context), receiptReview(read, context));

    expect(taughtLines(read, receiptReview(read, context))).toEqual([]);
    expect(
      taughtLines(read, fixed).map(({ printed, food }) => `${printed}: ${food?.names.en}`),
    ).toEqual(["KÄSEKUCHEN: cake", "ORANG.SFT 1L: orangeJuice"]);
    const unchecked = receipt(fixed, { type: "toggle", index: 4 }, context);
    expect(taughtLines(read, unchecked).map((line) => line.food?.id)).toEqual([CATALOG.cake]);
    const rechecked = receipt(unchecked, { type: "toggle", index: 4 }, context);
    expect(taughtLines(read, rechecked)).toEqual(taughtLines(read, fixed));
    const notFood = receipt(fixed, { type: "not_food", index: 0 }, context);
    expect(taughtLines(read, notFood)[0]).toEqual({
      key: "milk",
      original: "known",
      printed: "BIO VOLLMILCH 1L",
      food: null,
    });
  });
});
