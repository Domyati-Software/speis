import { describe, expect, test } from "vitest";
import type { Outcome } from "../data/outcome";
import { createI18n, type Language } from "../i18n";
import { endedWords } from "./changeWords";

const words = (language: Language, ...ended: [what: string, outcome: Outcome][]) =>
  endedWords(
    ended.map(([what, outcome]) => ({ what, outcome })),
    createI18n(language).t,
    language,
  );
const refused = (detail: string | null): Outcome => ({ kind: "refused", detail });
const unknown: Outcome = { kind: "unknown" };
const notSent: Outcome = { kind: "not_sent" };

describe("endedWords", () => {
  test("each change speaks for itself, and a saved one says nothing", () => {
    expect(
      words(
        "de",
        ["A", notSent],
        ["B", { kind: "saved" }],
        ["C", refused("location_not_empty")],
        ["D", unknown],
        ["E", refused("last_owner")],
      ),
    ).toBe(
      "Ging nicht: C. Da liegt noch etwas drin. " +
        "Ging nicht: E. Nur du verwaltest diesen Haushalt. Lass erst jemand anderen mitverwalten. " +
        "Nicht bestätigt: D. Das kann noch gespeichert werden. " +
        "Nicht gespeichert: A.",
    );
  });

  test("changes that ended the same way share a sentence, and each is named once", () => {
    const three = ["A", "B", "A"].map((what): [string, Outcome] => [what, unknown]);
    expect(words("de", ...three)).toBe(
      "Nicht bestätigt: A und B. Das kann noch gespeichert werden.",
    );
    expect(words("en", ...three)).toBe("Not confirmed: A and B. It may still be saved.");
  });

  test("a no without a reason Speis knows asks to try again", () => {
    expect(words("en", ["A", refused("teapot")])).toBe("Did not work: A. Please try again.");
    expect(words("de", ["A", refused(null)])).toBe("Ging nicht: A. Versuch es noch einmal.");
  });
});
