import { describe, expect, it } from "vitest";
import { lineWords, openingQuery, receiptMatches } from "./lineSearch";

function food(id: string, de: string, en = de, aliases: string[] = []) {
  return { id, names: { de, en }, aliases };
}

const foods = [
  food("salt", "Salz", "Salt"),
  food("ham", "Schinken", "Ham"),
  food("milk", "Milch", "Milk", ["Vollmilch"]),
  food("feta", "Feta"),
  food("lettuce", "Salat", "Lettuce"),
];

describe("lineWords", () => {
  it.each([
    ["PATROS NATUR 150G", "PATROS NATUR"],
    ["BIO VOLLMILCH 1L", "BIO VOLLMILCH"],
    ["COCA COLA 1,5L PET", "COCA COLA PET"],
    ["MILCH 3,5%", "MILCH"],
    ["2X JOGHURT 2x150G", "JOGHURT"],
    ["EIER M 10ER", "EIER M"],
    ["APFELSAFT 1 L", "APFELSAFT"],
    ["BUTTER - 250 G", "BUTTER"],
    ["7UP", "7UP"],
    ["150G", ""],
  ])("%s → %s", (printed, words) => {
    expect(lineWords(printed)).toBe(words);
  });
});

describe("openingQuery", () => {
  it("starts empty when the line's words find nothing, so the only offer is not a new food named after the receipt", () => {
    expect(openingQuery(foods, "PATROS NATUR 150G", "de")).toBe("");
    expect(openingQuery(foods, "XQZJ VWKY", "de")).toBe("");
  });

  it("starts with the line's words, without the amount, when they find a food", () => {
    expect(openingQuery(foods, "BIO VOLLMILCH 1L", "de")).toBe("BIO VOLLMILCH");
    expect(openingQuery(foods, "MEERSALZSCHINKEN", "de")).toBe("MEERSALZSCHINKEN");
    expect(openingQuery(foods, "BIO FELDSALAT 100G", "en")).toBe("BIO FELDSALAT");
  });

  it("starts empty when the only food the words find is the one the line already has", () => {
    expect(openingQuery(foods, "SPEISESALZ 500G", "de", "salt")).toBe("");
    expect(openingQuery(foods, "MEERSALZSCHINKEN", "de", "salt")).toBe("MEERSALZSCHINKEN");
  });

  it("starts empty for a line that is only an amount", () => {
    expect(openingQuery(foods, "250 G", "de")).toBe("");
  });
});

describe("receiptMatches", () => {
  const tomatoes = food("tomatoes", "Tomaten", "Tomatoes");
  const paste = { ...food("paste", "Tomatenmark", "Tomato paste"), category: "canned" };
  it("recognizes an abbreviated compound and keeps alternatives in either language", () => {
    const passata = {
      ...food("passata", "Passata", "Passata", ["Tomatenpassata"]),
      category: "canned",
    };
    const herring = food("herring", "Hering in Tomatensauce");
    const choices = [tomatoes, paste, herring, passata];
    expect(openingQuery(choices, "TOM.MARK 200G", "de")).toBe("TOM.MARK");
    for (const language of ["de", "en"] as const) {
      expect(receiptMatches(choices, "TOM.MARK", language)).toEqual({
        matches: [paste, passata, tomatoes],
        likely: paste,
      });
    }
  });
  it("does not promote a guess when two names fit", () => {
    const other = food("other", "Tomaten Paprika Mark");
    expect(receiptMatches([paste, other], "TOM.MARK", "de").likely).toBeUndefined();
  });
});
