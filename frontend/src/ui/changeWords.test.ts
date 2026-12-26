import { describe, expect, test } from "vitest";
import { createI18n, type Language } from "../i18n";
import type { State } from "./changes";
import { toastWords } from "./changeWords";

const lines = (...states: [what: string, state: State][]) =>
  states.map(([what, state]) => ({
    change: { what: () => what, save: async () => ({ kind: "saved" as const }), undo: () => {} },
    state,
  }));
const words = (language: Language, ...states: [what: string, state: State][]) =>
  toastWords({ message: "!", lines: lines(...states) }, createI18n(language).t, language);
const refused = (detail: string | null): State => ({ kind: "refused", detail });
const unknown: State = { kind: "unknown" };
const running: State = { kind: "running" };
const notSent: State = { kind: "not_sent" };

describe("toastWords", () => {
  test("each change speaks for itself, and a saved one says nothing", () => {
    expect(
      words(
        "de",
        ["A", notSent],
        ["B", { kind: "saved" }],
        ["C", refused("location_not_empty")],
        ["D", running],
        ["E", refused("last_owner")],
        ["F", { kind: "too_late" }],
        ["G", unknown],
      ),
    ).toBe(
      "! Ging nicht: C. Da liegt noch etwas drin. " +
        "Ging nicht: E. Nur du verwaltest diesen Haushalt. Lass erst jemand anderen mitverwalten. " +
        "Nicht bestätigt: G. Sobald der Server antwortet, zeigt die App, was gilt. " +
        "Nicht bestätigt: D. Das kann noch gespeichert werden. " +
        "Nicht gespeichert: A. " +
        "Nicht gespeichert: F. Das Abmelden lief schon.",
    );
  });

  test("changes that stand the same way share a sentence, and each is named once", () => {
    const three = (state: State) => ["A", "B", "A"].map((what): [string, State] => [what, state]);
    expect(words("de", ...three(running))).toBe(
      "! Nicht bestätigt: A und B. Das kann noch gespeichert werden.",
    );
    expect(words("en", ...three(running))).toBe("! Not confirmed: A and B. It may still be saved.");
    expect(words("en", ...three(unknown))).toBe(
      "! Not confirmed: A and B. Once the server answers, the app shows what was saved.",
    );
    expect(words("en", ...three({ kind: "too_late" }))).toBe(
      "! Not saved: A and B. You were already signing out.",
    );
  });

  test("what was undone too late says whether it stays, as far as anyone knows", () => {
    const late: [string, State][] = [
      ["Milch gegessen", { kind: "stays" }],
      ["Brot gegessen", { kind: "not_undone" }],
    ];
    expect(words("de", ...late)).toBe(
      "! Nicht rückgängig gemacht: Milch gegessen. Das Abmelden lief schon, die Änderung bleibt. " +
        "Nicht rückgängig gemacht: Brot gegessen. Das Abmelden lief schon.",
    );
    expect(words("en", ...late)).toBe(
      "! Not undone: Milch gegessen. You were already signing out, so the change stays. " +
        "Not undone: Brot gegessen. You were already signing out.",
    );
  });

  test("a key whose answer is lost also says that it cannot be shown again", () => {
    const key = (language: Language, state: State) => {
      const { t } = createI18n(language);
      const change = { what: () => "A", lost: (say: typeof t) => say("ended.keyLost") };
      return toastWords({ lines: [{ change, state }] }, t, language);
    };
    expect(key("de", unknown)).toBe(
      "Nicht bestätigt: A. Sobald der Server antwortet, zeigt die App, was gilt. " +
        "Falls der Schlüssel erstellt wurde, lässt er sich nicht mehr anzeigen.",
    );
    expect(key("en", unknown)).toBe(
      "Not confirmed: A. Once the server answers, the app shows what was saved. " +
        "If the key was created, it cannot be shown again.",
    );
    // Its answer can still come.
    expect(key("en", running)).toBe("Not confirmed: A. It may still be saved.");
  });

  test("the same no twice is said once", () => {
    expect(words("en", ["A", refused(null)], ["A", refused(null)], ["B", refused(null)])).toBe(
      "! Did not work: A. Please try again. Did not work: B. Please try again.",
    );
  });

  test("a no without a reason Speis knows asks to try again", () => {
    expect(words("en", ["A", refused("teapot")])).toBe("! Did not work: A. Please try again.");
    expect(words("de", ["A", refused(null)])).toBe("! Ging nicht: A. Versuch es noch einmal.");
  });

  test("a change that was not sent says what it needs, unless the message did", () => {
    const { t } = createI18n("en");
    expect(toastWords({ lines: lines(["A", notSent]) }, t, "en")).toBe(
      "Not saved: A. This needs an internet connection.",
    );
    expect(toastWords({ message: "Hello" }, t, "en")).toBe("Hello");
  });
});
