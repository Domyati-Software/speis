import { describe, expect, it } from "vitest";
import { normalizeVariant, variantFrom } from "../data/apply";
import { describedVariant, matchCatalogVariant, stripPackSize, variantChips } from "./variants";

describe("variantChips", () => {
  it("keeps used varieties first, then catalog suggestions, once each", () => {
    const choices = variantChips(
      ["550", null, "Dinkel", " 550 ", undefined],
      ["405", "550", "630", "Dinkel"],
      "de",
    );
    expect(choices.map((c) => c.value)).toEqual(["550", "Dinkel", "405", "630"]);
    expect(variantChips([], [], "en")).toEqual([]);
  });

  it("uses the same saved variety when the locale changes", () => {
    const milk = ["1,5 %", "3,5 %"];
    expect(variantChips([], milk, "en")).toEqual([
      { value: "1,5 %", label: "1.5%" },
      { value: "3,5 %", label: "3.5%" },
    ]);
    expect(variantChips(["1,5 %"], milk, "en")).toEqual(variantChips([], milk, "en"));
    expect(variantChips(["1.5%"], milk, "de")[0]).toEqual({ value: "1.5%", label: "1,5 %" });
    expect(variantChips(["Red"], ["Rot"], "de")).toEqual([{ value: "Red", label: "Rot" }]);
    expect(variantChips([], ["Rot"], "en")).toEqual([{ value: "Rot", label: "Red" }]);
  });

  it("never merges two legacy spellings or translates unrelated free text", () => {
    const values = ["1,5 %", "1.5%", "Schoko", "Red grapes"];
    expect(variantChips(values, ["1,5 %"], "en")).toEqual(
      values.map((value) => ({ value, label: value })),
    );
  });
});

describe("normalizeVariant", () => {
  it.each([
    ["Schoko", "Schoko"],
    ["  Schoko  ", "Schoko"],
    ["Dark \t Schoko", "Dark Schoko"],
    ["", null],
    ["   ", null],
    [null, null],
  ])("tidies %j to %j", (text, variant) => {
    expect(normalizeVariant(text)).toBe(variant);
  });
});

describe("variantFrom", () => {
  it("keeps a printed description as it is, one space between words", () => {
    expect(variantFrom("TOMATENMARK  3-FACH")).toBe("TOMATENMARK 3-FACH");
    expect(variantFrom(null)).toBe("");
  });

  it("cuts a description too long for a variety at the last whole word", () => {
    expect(variantFrom("Mutti Doppio Concentrato di Pomodoro Tomatenmark 200 g")).toBe(
      "Mutti Doppio Concentrato di Pomodoro",
    );
    expect(variantFrom("x".repeat(50))).toBe("x".repeat(40));
  });
});

describe("stripPackSize", () => {
  it.each([
    ["REWE Bio pflanzlich Eiersatz 15g", "REWE Bio pflanzlich Eiersatz"],
    ["Bio Haferflocken 500 g", "Bio Haferflocken"],
    ["REWE Bio Weizenmehl Type 405 1kg", "REWE Bio Weizenmehl Type 405"],
    ["Alpro Haferdrink 1,5L", "Alpro Haferdrink"],
    ["Gerolsteiner 6x1,5l", "Gerolsteiner"],
    ["Eier 10 Stk.", "Eier"],
    ["Eier 6er-Pack", "Eier"],
    ["Eier 6er Pack", "Eier"],
    ["Eiersatz (15g)", "Eiersatz"],
    ["Schlagsahne 30 %", "Schlagsahne 30 %"],
    ["7up", "7up"],
  ])("strips pack size from %j to %j", (input, expected) => {
    expect(stripPackSize(input)).toBe(expected);
  });
});

describe("matchCatalogVariant", () => {
  const chocolate = ["Weiß", "Vollmilch", "Zartbitter"];
  const flour = ["405", "550", "630", "1050", "Tipo 00"];
  const milk = ["1,5 %", "3,5 %", "3,8 %"];
  const pepper = ["Rot", "Gelb", "Grün", "Gemischt"];
  const water = ["Still", "Medium", "Sprudel"];
  const yogurt = ["Natur", "Erdbeere", "Heidelbeere", "Kirsche", "Pfirsich", "Vanille", "Schoko"];

  it.each([
    [chocolate, "REWE Beste Wahl Schoko Tröpfchen Zartbitter 100g", "Zartbitter"],
    [chocolate, "ja! Zartbitter-Schokolade 100g", "Zartbitter"],
    [chocolate, "Lindt Vollmilchschokolade 100g", "Vollmilch"],
    [chocolate, "Milka Weiße Schokolade 100g", "Weiß"],
    [chocolate, "MILKA WEISSE SCHOKOLADE 100G", "Weiß"],
    [chocolate, "Dark Chocolate 100g", "Zartbitter"],
    [flour, "REWE Bio Weizenmehl Type 405 1kg", "405"],
    [flour, "REWE Bio Weizenmehl Type 550 1kg", "550"],
    [flour, "Caputo Pizzamehl Tipo 00 1kg", "Tipo 00"],
    [milk, "MILCH 3,5%", "3,5 %"],
    [milk, "Frischmilch 1.5% 1L", "1,5 %"],
    [milk, "Bio Vollmilch 3,8 % 1L", "3,8 %"],
    [pepper, "Rote Paprika 500g", "Rot"],
    [water, "Vio Stilles Wasser 1,5L", "Still"],
    [yogurt, "Naturjoghurt 500g", "Natur"],
  ])("matches canonical variant for %s in %j -> %j", (variants, line, expected) => {
    expect(matchCatalogVariant(variants, line)).toBe(expected);
  });

  it("returns null when none, abbreviated, or multiple variants match", () => {
    expect(matchCatalogVariant(milk, "H-MILCH MINUS L")).toBeNull();
    expect(matchCatalogVariant(milk, "Milch 13,5%")).toBeNull();
    expect(matchCatalogVariant(flour, "Mehl 405g")).toBeNull();
    expect(matchCatalogVariant(yogurt, "ALMIGHURT ERD.")).toBeNull();
    expect(matchCatalogVariant(pepper, "Paprika Rot Gelb 500g")).toBeNull();
    expect(matchCatalogVariant([], "Zartbitter")).toBeNull();
  });
});

describe("describedVariant", () => {
  it("drops the variant when a custom food's name matches the printed line minus pack size", () => {
    const eiersatz = {
      names: { de: "REWE Bio pflanzlich Eiersatz", en: "REWE Bio pflanzlich Eiersatz" },
      variants: [],
    };
    expect(describedVariant(eiersatz, "REWE Bio pflanzlich Eiersatz 15g")).toBe("");
    expect(describedVariant(eiersatz, "REWE Bio pflanzlich Eiersatz 250 g")).toBe("");
    expect(describedVariant(eiersatz, "REWE Bio pflanzlich Eiersatz")).toBe("");
  });

  it("prefers a canonical catalog variant over truncating a long digital receipt line", () => {
    const chocolate = {
      names: { de: "Schokolade", en: "Chocolate" },
      variants: ["Weiß", "Vollmilch", "Zartbitter"],
    };
    const flour = {
      names: { de: "Mehl", en: "Flour" },
      variants: ["405", "550", "630", "1050", "Tipo 00"],
    };
    expect(describedVariant(chocolate, "REWE Beste Wahl Schoko Tröpfchen Zartbitter 100g")).toBe(
      "Zartbitter",
    );
    expect(describedVariant(chocolate, "ja! Zartbitter-Schokolade 100g")).toBe("Zartbitter");
    expect(describedVariant(flour, "REWE Bio Weizenmehl Type 405 1kg")).toBe("405");
    expect(describedVariant(flour, "REWE Bio Weizenmehl Type 550 1kg")).toBe("550");
  });

  it("falls back to variantFrom when no catalog variant matches and the line differs from the name", () => {
    const salad = { names: { de: "Bio Feldsalat", en: "Bio Feldsalat" }, variants: [] };
    expect(describedVariant(salad, "XQZJ VWKY")).toBe("XQZJ VWKY");
  });

  it("strips a repeated leading brand or food name from the variant", () => {
    const duplo = { names: { de: "Duplo", en: "Duplo" }, variants: [] };
    const haribo = { names: { de: "Haribo", en: "Haribo" }, variants: [] };
    const milk = { names: { de: "Milch", en: "Fresh milk" }, variants: [] };
    const whiteBread = { names: { de: "Weißbrot", en: "White bread" }, variants: [] };
    expect(describedVariant(duplo, "DUPLO BIG PACK")).toBe("BIG PACK");
    expect(describedVariant(haribo, "Haribo - Goldbären 200g")).toBe("Goldbären 200g");
    expect(describedVariant(haribo, "Haribo - -")).toBe("Haribo - -");
    expect(describedVariant(milk, "Milchschnitte")).toBe("Milchschnitte");
    expect(describedVariant(milk, "Milch-Schnitte")).toBe("Milch-Schnitte");
    expect(describedVariant(whiteBread, "WEISSBROT GESCHNITTEN")).toBe("GESCHNITTEN");
  });
});
