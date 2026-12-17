import { describe, expect, it } from "vitest";
import { normalizeVariant, variantFrom } from "../data/apply";
import { variantChips } from "./variants";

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
