import { describe, expect, it } from "vitest";
import type { components } from "../api/schema";
import { createI18n, type Language } from "../i18n";
import type { RescuedFood } from "../ui/rescued";
import { cardFileName, cardText, messageWith, monthlyCard, type ShareCard } from "./cards";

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

const milk: RescuedFood["food"] = {
  id: "milk",
  names: { de: "Milch", en: "Milk" },
  short: { de: "Mi", en: "Mi" },
  icon: "milk",
  tile: "blue",
  homemade: false,
};

const report = (
  change: Partial<components["schemas"]["ImpactReport"]>,
): components["schemas"]["ImpactReport"] => ({
  range: "month",
  month: "2026-12-01",
  currency: "EUR",
  rescued_cents: 2340,
  wasted_cents: 189,
  rescued_items: 14,
  exact_count: 10,
  estimated_count: 4,
  tally: { eaten: 20, frozen: 3, thrown_away: 2 },
  months: [],
  biggest_saves: [],
  top_wasted: [],
  entries: [],
  spending: [],
  rescued_foods: [{ food_id: "milk", variant: null, eaten: 10, frozen: 2 }],
  avoided_items: 2,
  ...change,
});

describe("the monthly card", () => {
  const card = (change: Partial<components["schemas"]["ImpactReport"]> = {}) => {
    const made = monthlyCard(report(change), new Map([["milk", milk]]));
    if (!made) throw new Error("no card");
    return made;
  };
  // Intl puts no-break and thin spaces into numbers and ranges.
  const said = (made: ShareCard, language: Language) =>
    cardText(made, words(language)).replace(/[\u00a0\u2009\u202f]/g, " ");

  it("says what the Impact page says, with skipped purchases beside the rescued food", () => {
    expect(said(card(), "de")).toBe(
      "Dezember 2026: ~23,40 € gespart, 12 Artikel gerettet, 2 nicht doppelt gekauft, 92 % gegessen oder eingefroren",
    );
    expect(said(card(), "en")).toBe(
      "December 2026: ~€23.40 saved, 12 items rescued, 2 not bought twice, 92% eaten or frozen",
    );
    expect(cardFileName(card())).toBe("speis-2026-12.png");
  });

  it("names every month of a longer period, across the turn of the year", () => {
    expect(said(card({ range: "3m", month: "2027-01-01" }), "de")).toMatch(
      /^November 2026 ?– ?Januar 2027: /,
    );
    expect(said(card({ range: "year" }), "en")).toMatch(/^January ?– ?December 2026: /);
  });

  it("drops the tilde from receipt prices and leaves out figures there are none of", () => {
    const only = card({
      estimated_count: 0,
      rescued_items: 2,
      rescued_foods: [],
      tally: { eaten: 0, frozen: 0, thrown_away: 0 },
    });
    expect(said(only, "de")).toBe("Dezember 2026: 23,40 € gespart, 2 nicht doppelt gekauft");
  });

  it("gives one count when the report does not tell rescued food from skipped purchases", () => {
    const old = card({ rescued_foods: undefined, avoided_items: undefined });
    expect(said(old, "de")).toBe(
      "Dezember 2026: ~23,40 € gespart, 14 gerettet oder nicht doppelt gekauft, 92 % gegessen oder eingefroren",
    );
    expect(said(old, "en")).toContain("14 rescued or not bought twice");
  });

  it("does not exist before anything was saved", () => {
    expect(monthlyCard(report({ rescued_items: 0 }), new Map())).toBeNull();
  });
});
