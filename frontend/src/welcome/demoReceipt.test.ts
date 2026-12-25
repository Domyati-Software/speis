import { describe, expect, it } from "vitest";
import { receipt, receiptReview } from "../add/receipt";
import { foodChoice, fridge } from "../test/fixtures";
import type { FoodChoice, Location } from "../ui/model";
import { CATALOG, demoReceipt, openLessons, recognizedFoods, taughtLines } from "./demoReceipt";

function food(key: keyof typeof CATALOG): FoodChoice {
  return foodChoice(CATALOG[key], { names: { de: key, en: key } });
}

const catalog = (Object.keys(CATALOG) as (keyof typeof CATALOG)[]).map(food);
const locations: Location[] = [fridge];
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
  it("reads seven lines right, guesses cheese for cheesecake and leaves orange juice, grapes and a sponge unmatched", () => {
    expect(lines(catalog, "de")).toEqual([
      "BIO VOLLMILCH 1L: known milk",
      "RISPENTOMATEN 500G: known tomatoes",
      "BANANEN 1KG: known bananas",
      "NATURJOGHURT 500G: known yogurt",
      "KÄSEKUCHEN: suggested Käse",
      "FREILANDEIER 10ST: known eggs",
      "ORANG.SFT 1L: unknown",
      "BUTTER 250G: known butter",
      "PENNE 500G: known pasta",
      "WEINTRAUBEN GRÜN 500G: unknown",
      "SPÜLSCHWAMM: unknown",
    ]);
    expect(lines(catalog, "en")).toEqual([
      "ORG WHOLE MILK 1L: known milk",
      "VINE TOMATOES 500G: known tomatoes",
      "BANANAS 1KG: known bananas",
      "PLAIN YOGURT 500G: known yogurt",
      "CHEESECAKE: suggested Cheese",
      "FREE RANGE EGGS 10PC: known eggs",
      "ORNG JUICE 1L: unknown",
      "BUTTER 250G: known butter",
      "PENNE 500G: known pasta",
      "GREEN GRAPES 500G: unknown",
      "KITCHEN SPONGE: unknown",
    ]);
  });

  it("counts what the scan is certain of, without the wrong cheese guess", () => {
    const read = demoReceipt(catalog, "en");
    if (!read) throw new Error("no demo receipt");
    expect(recognizedFoods(read).map((food) => food.names.en)).toEqual([
      "milk",
      "tomatoes",
      "bananas",
      "yogurt",
      "eggs",
      "butter",
      "pasta",
    ]);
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
      const [orangeJuice, cake, grapes, sponge] = [
        { key: "orangeJuice", index: 4 },
        { key: "cake", index: 6 },
        { key: "grapes", index: 1 },
        { key: "sponge", index: 0 },
      ];
      expect(openLessons(read, review)).toEqual([orangeJuice, cake, grapes, sponge]);
      // Out of the guide's order, the way someone fixes lines on their own.
      review = receipt(
        review,
        { type: "pick", index: 1, food: { ...food("milk"), id: "custom", custom: true } },
        context,
      );
      expect(openLessons(read, review)).toEqual([orangeJuice, cake, sponge]);
      review = receipt(review, { type: "pick", index: 4, food: food("orangeJuice") }, context);
      expect(openLessons(read, review)).toEqual([cake, sponge]);
      review = receipt(review, { type: "not_food", index: 0 }, context);
      expect(openLessons(read, review)).toEqual([cake]);
      const reopened = receipt(review, { type: "is_food", index: 0 }, context);
      expect(openLessons(read, reopened)).toEqual([cake, sponge]);
      review = receipt(review, { type: "pick", index: 6, food: food("cake") }, context);
      expect(openLessons(read, review)).toEqual([]);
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
      { type: "pick" as const, index: 4, food: food("cake") },
      { type: "pick" as const, index: 6, food: food("orangeJuice") },
    ].reduce((review, event) => receipt(review, event, context), receiptReview(read, context));

    expect(taughtLines(read, receiptReview(read, context))).toEqual([]);
    expect(
      taughtLines(read, fixed).map(({ printed, food }) => `${printed}: ${food?.names.en}`),
    ).toEqual(["KÄSEKUCHEN: cake", "ORANG.SFT 1L: orangeJuice"]);
    const unchecked = receipt(fixed, { type: "toggle", index: 6 }, context);
    expect(taughtLines(read, unchecked).map((line) => line.food?.id)).toEqual([CATALOG.cake]);
    const rechecked = receipt(unchecked, { type: "toggle", index: 6 }, context);
    expect(taughtLines(read, rechecked)).toEqual(taughtLines(read, fixed));
    const notFood = receipt(fixed, { type: "not_food", index: 0 }, context);
    expect(taughtLines(read, notFood)[0]).toEqual({
      key: "milk",
      before: read.items[0]?.match,
      printed: "BIO VOLLMILCH 1L",
      food: null,
    });
    expect(read.items[0]?.match.kind).toBe("known");
  });

  it("counts a confirmed guess, as the review does", () => {
    const read = demoReceipt(catalog, "de");
    if (!read) throw new Error("no demo receipt");
    const start = receiptReview(read, context);
    // The cake line is read as cheese. Saying it is cheese is a choice, and it is linked.
    const confirmed = receipt(
      start,
      { type: "pick", index: 4, food: food("slicedCheese") },
      context,
    );
    expect(taughtLines(read, confirmed).map(({ key, before }) => [key, before.kind])).toEqual([
      ["cake", "suggested"],
    ]);
  });
});
