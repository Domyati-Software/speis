import { describe, expect, it } from "vitest";
import { createI18n, type Language } from "../i18n";
import { cardText, messageWith, type ShareCard } from "./cards";

const words = (language: Language) => ({ t: createI18n(language).t, language });
const invite: ShareCard = {
  kind: "invite",
  url: "https://speis.example/invite/4KQ7-M2XD-9HBF-T3WC",
  code: "4KQ7-M2XD-9HBF-T3WC",
  lastDay: "2026-12-26",
};

describe("the words of a share card", () => {
  it("names the day an invite ends, because tomorrow is another day for whoever reads it", () => {
    expect(cardText(invite, words("de"))).toBe(
      [
        "Komm in unseren Haushalt",
        "https://speis.example/invite/4KQ7-M2XD-9HBF-T3WC",
        "Einladungscode: 4KQ7-M2XD-9HBF-T3WC",
        "Gültig bis Samstag, 26. Dezember, 24 Uhr",
      ].join("\n"),
    );
    expect(cardText(invite, words("en"))).toContain("Valid until the end of Saturday");
  });

  it("speaks the app's language on a milestone", () => {
    const card: ShareCard = { kind: "milestone", milestone: 1000 };
    expect(cardText(card, words("de"))).toMatch(/^1\.000 Dinge im Blick!/);
    expect(cardText(card, words("en"))).toMatch(/^1,000 items tracked!/);
  });

  it("sends the link beside an invite and nothing beside a milestone", () => {
    expect(messageWith(invite, words("de"))).toMatch(/\nhttps:\/\/speis\.example\/invite\/4KQ7/);
    expect(messageWith({ kind: "milestone", milestone: 50 }, words("de"))).toBeUndefined();
  });
});
