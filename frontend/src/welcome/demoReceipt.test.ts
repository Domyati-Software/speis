import { describe, expect, it } from "vitest";
import { receipt, receiptReview } from "../add/receipt";
import type { FoodChoice, Location } from "../ui/model";
import { demoReceipt, taughtLines } from "./demoReceipt";

const ID = {
  milk: "53000757-acaf-5692-a177-623378f44e63",
  tomatoes: "2bc2a12c-e1a0-5556-b648-d28a1afc2b43",
  yogurt: "bbf4d538-e788-5e3e-b27c-3666ff9a0eec",
  ham: "6ed4b7b9-d5e6-5e83-b220-8dcc2b4a1ace",
  salt: "7afe9508-e5d2-5df4-9303-969ffa36e508",
  feta: "7c0986e1-ebf3-57f8-a7ff-70b8160a2274",
};

function food(key: keyof typeof ID): FoodChoice {
  return {
    id: ID[key],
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

const catalog = (Object.keys(ID) as (keyof typeof ID)[]).map(food);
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
      `${name}: ${match.kind === "unknown" || match.kind === "not_food" ? match.kind : `${match.kind} ${match.food.names.en}`}`,
  );
}

describe("demoReceipt", () => {
  it("reads three lines right, guesses the ham as salt and does not know the feta", () => {
    expect(lines(catalog, "de")).toEqual([
      "BIO VOLLMILCH 1L: known milk",
      "RISPENTOMATEN 500G: known tomatoes",
      "NATURJOGHURT 500G: known yogurt",
      "MEERSALZSCHINKEN: suggested salt",
      "PATROS NATUR 150G: unknown",
    ]);
    expect(lines(catalog, "en")?.[3]).toBe("SEA SALT HAM: suggested salt");
  });

  it("is skipped when the catalog lacks a food the lesson needs", () => {
    for (const missing of ["feta", "ham", "salt", "milk"]) {
      expect(
        demoReceipt(
          catalog.filter((f) => f.id !== ID[missing as keyof typeof ID]),
          "de",
        ),
      ).toBeNull();
    }
  });

  it("says what the person taught: ham for the wrong guess, feta for the unknown line", () => {
    const read = demoReceipt(catalog, "de");
    if (!read) throw new Error("no demo receipt");
    const fixed = [
      { type: "pick" as const, index: 3, food: food("ham") },
      { type: "pick" as const, index: 4, food: food("feta") },
    ].reduce((review, event) => receipt(review, event, context), receiptReview(read, context));

    expect(taughtLines(read, receiptReview(read, context))).toEqual([]);
    expect(
      taughtLines(read, fixed).map(({ printed, food }) => `${printed}: ${food?.names.en}`),
    ).toEqual(["MEERSALZSCHINKEN: ham", "PATROS NATUR 150G: feta"]);
    const notFood = receipt(fixed, { type: "not_food", index: 0 }, context);
    expect(taughtLines(read, notFood)[0]).toEqual({ printed: "BIO VOLLMILCH 1L", food: null });
  });
});
