import i18next from "i18next";
import { describe, expect, it } from "vitest";
import de from "../i18n/de.json";
import en from "../i18n/en.json";
import { foodChoice, stockItem } from "../test/fixtures";
import {
  abandoned,
  addDays,
  addMonths,
  agoLabel,
  daysBetween,
  dueBadge,
  estimateReason,
  expiredItems,
  expiryBadge,
  findDuplicateCustomFood,
  groupByUrgency,
  isOnShoppingList,
  type Language,
  type Location,
  learnedCounts,
  lotName,
  monthGrid,
  parseInviteCode,
  recapMonth,
  relativeDay,
  resolve,
  type ShoppingItem,
  type StockItem,
  searchFoods,
  shelfLifeLabel,
  shelfOrder,
  shortLabel,
  splitQuantity,
  suggestFoods,
} from "./model";

function translator(language: Language) {
  const instance = i18next.createInstance();
  void instance.init({
    resources: { de: { translation: de }, en: { translation: en } },
    lng: language,
    initAsync: false,
    interpolation: { escapeValue: false },
  });
  return instance.t;
}

const tDe = translator("de");
const tEn = translator("en");
const today = "2026-12-04";

function item(expiresOn: string | null, dateKind: StockItem["dateKind"] = "use_by"): StockItem {
  return stockItem(`lot-${expiresOn}-${dateKind}`, "milk", {
    names: { de: "Milch", en: "Milk" },
    expiresOn,
    dateKind,
    addedOn: today,
    confirmedOn: today,
  });
}

describe("resolve", () => {
  const learned = { days: 9, count: 3 };

  it("takes the fixed days, then the learned ones, then the built-in ones", () => {
    expect(resolve({ fixed: 10, learned, built_in: 7 })).toEqual({
      days: 10,
      source: "fixed",
      learnedFrom: 3,
    });
    expect(resolve({ fixed: null, learned, built_in: 7 })).toEqual({
      days: 9,
      source: "learned",
      learnedFrom: 3,
    });
    expect(resolve({ fixed: null, learned: null, built_in: 7 })).toEqual({
      days: 7,
      source: "built_in",
      learnedFrom: 0,
    });
    expect(resolve({ fixed: null, learned: null, built_in: null })).toBeNull();
  });
});

describe("shelf life labels", () => {
  const fixed = { days: 10, source: "fixed", learnedFrom: 4 } as const;
  const learned = { days: 9, source: "learned", learnedFrom: 3 } as const;
  const builtIn = { days: 30, source: "built_in", learnedFrom: 0 } as const;

  it("shows days the household fixed exactly and as its own, never as an estimate", () => {
    expect(`${shelfLifeLabel(10, fixed, tDe)} · ${estimateReason(fixed, "Milch", tDe)}`).toBe(
      "10 Tage · von dir festgelegt",
    );
    expect(`${shelfLifeLabel(30, fixed, tEn)} · ${estimateReason(fixed, "Dairy", tEn)}`).toBe(
      "30 days · set by you",
    );
  });

  it("marks a learned or built-in shelf life as an estimate and says where it comes from", () => {
    expect(`${shelfLifeLabel(9, learned, tDe)} · ${estimateReason(learned, "Milch", tDe)}`).toBe(
      "~ 9 Tage · gelernt aus deinen letzten 3 Einträgen",
    );
    expect(`${shelfLifeLabel(30, builtIn, tEn)} · ${estimateReason(builtIn, "dairy", tEn)}`).toBe(
      "~ 4 weeks · usual for dairy",
    );
  });

  it("shows a typed date's days plainly", () => {
    expect(shelfLifeLabel(9, null, tDe)).toBe("9 Tage");
  });
});

describe("lotName", () => {
  it("names a lot by its food and variety, and a spice by its variety alone", () => {
    const spice = { needsVariant: true };
    const pudding = { needsVariant: false };
    expect(lotName("Proteinpudding", pudding, "Schoko")).toBe("Proteinpudding · Schoko");
    expect(lotName("Proteinpudding", pudding, null)).toBe("Proteinpudding");
    expect(lotName("Gewürze", spice, "Zimt")).toBe("Zimt");
    expect(lotName("Gewürze", spice, null)).toBe("Gewürze");
  });
});

describe("dates", () => {
  it("counts calendar days across a month and a daylight saving change", () => {
    expect(daysBetween("2026-10-24", "2026-10-26")).toBe(2);
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
  });

  it("adds calendar months, ending on the last day of a shorter month", () => {
    expect(addMonths("2026-12-06", 1)).toBe("2027-01-06");
    expect(addMonths("2026-12-06", 3)).toBe("2027-03-06");
    expect(addMonths("2027-01-31", 1)).toBe("2027-02-28");
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
  });

  it("says today, yesterday and days ago in both languages", () => {
    expect(relativeDay(today, today, tDe, "de")).toBe("heute");
    expect(relativeDay("2026-12-03", today, tEn, "en")).toBe("yesterday");
    expect(relativeDay("2026-12-02", today, tDe, "de")).toBe("vor 2 Tagen");
    expect(relativeDay("2026-12-06", today, tEn, "en")).toBe("in 2 days");
  });

  it("falls back to day and month beyond a week", () => {
    expect(relativeDay("2026-11-20", today, tEn, "en")).toBe("Nov 20");
    expect(relativeDay("2026-11-20", today, tDe, "de")).toBe("20. Nov.");
  });
});

describe("dueBadge", () => {
  const passed = item("2026-12-03", "best_before");
  const due = item(today, "best_before");

  it("counts what is due today or past its date, in the look of the most pressing", () => {
    const later = item("2026-12-05");
    expect(dueBadge([passed, due, later], today, tEn, "en")).toMatchObject({
      tone: "red",
      filled: false,
      check: false,
      label: "2 due",
      caption: "",
    });
    expect(dueBadge([passed, due, item("2026-12-02")], today, tDe, "de")).toMatchObject({
      tone: "red",
      filled: true,
      label: "3 fällig",
    });
  });

  it("names the use-by date when one that is due has it", () => {
    const useBy = item(today, "use_by");
    const german = dueBadge([passed, due, useBy], today, tDe, "de");
    expect(german).toMatchObject({ label: "3 fällig", caption: "Verbrauchsdatum" });
    const english = dueBadge([useBy], today, tEn, "en");
    expect(english).toMatchObject({ label: "1 due", caption: "use by" });
    const later = item("2026-12-05", "use_by");
    expect(dueBadge([due, later], today, tDe, "de")).toMatchObject({ caption: "" });
  });

  it("asks to check when all that is due is past a best-before date", () => {
    const alsoPassed = item("2026-12-01", "best_before");
    const look = { tone: "amber", filled: false, check: true };
    const german = dueBadge([item("2026-12-05"), passed], today, tDe, "de");
    expect(german).toMatchObject({ ...look, label: "1 prüfen" });
    const english = dueBadge([alsoPassed, passed], today, tEn, "en");
    expect(english).toMatchObject({ ...look, label: "2 to check" });
  });

  it("is absent when nothing is due", () => {
    const undated = { expiresOn: null, dateKind: "best_before" } as const;
    expect(dueBadge([item("2026-12-05"), undated], today, tDe, "de")).toBeNull();
  });
});

describe("expiryBadge", () => {
  it("fills a use-by date and outlines a best-before date", () => {
    expect(expiryBadge(item("2026-12-06", "use_by"), today, tEn, "en")).toMatchObject({
      tone: "amber",
      filled: true,
      label: "2 days",
      caption: "use by",
    });
    expect(expiryBadge(item("2026-12-07", "best_before"), today, tEn, "en")).toMatchObject({
      tone: "amber",
      filled: false,
      label: "3 days",
      caption: "best before",
    });
  });

  it("is red with words today and when a use-by date has passed", () => {
    expect(expiryBadge(item(today), today, tDe, "de")).toMatchObject({
      tone: "red",
      label: "Heute",
      caption: "verbrauchen bis",
    });
    expect(expiryBadge(item("2026-12-02"), today, tEn, "en")).toMatchObject({
      tone: "red",
      label: "Overdue",
      caption: "use by 2 days ago",
    });
  });

  it("asks to check a passed best-before date instead of calling it bad", () => {
    expect(expiryBadge(item("2026-12-03", "best_before"), today, tEn, "en")).toEqual({
      tone: "amber",
      filled: false,
      check: true,
      label: "Check it",
      caption: "best before yesterday",
    });
  });

  it("is green later and switches to weeks and months", () => {
    expect(expiryBadge(item("2026-12-09"), today, tDe, "de")).toMatchObject({
      tone: "green",
      label: "5 Tage",
    });
    expect(expiryBadge(item("2026-12-25"), today, tEn, "en").label).toBe("3 weeks");
    expect(expiryBadge(item("2027-03-04"), today, tDe, "de").label).toBe("3 Monate");
  });

  it("names a missing date instead of guessing", () => {
    expect(expiryBadge(item(null), today, tEn, "en")).toMatchObject({
      tone: "none",
      label: "No date",
    });
  });
});

describe("groupByUrgency", () => {
  it("sorts items into today and overdue, next 3 days, this week and later", () => {
    const groups = groupByUrgency(
      [
        item("2026-12-20"),
        item("2026-12-07"),
        item("2026-12-01"),
        item(null),
        item("2026-12-11"),
        item(today),
        item("2026-12-05"),
      ],
      today,
    );
    expect(groups.today.map((i) => i.expiresOn)).toEqual(["2026-12-01", today]);
    expect(groups.next3.map((i) => i.expiresOn)).toEqual(["2026-12-05", "2026-12-07"]);
    expect(groups.week.map((i) => i.expiresOn)).toEqual(["2026-12-11"]);
    expect(groups.later.map((i) => i.expiresOn)).toEqual(["2026-12-20", null]);
  });

  it("puts use-by before best-before on the same day", () => {
    const groups = groupByUrgency([item(today, "best_before"), item(today, "use_by")], today);
    expect(groups.today.map((i) => i.dateKind)).toEqual(["use_by", "best_before"]);
  });
});

describe("monthGrid", () => {
  it("covers the month in whole weeks that start on Monday", () => {
    const grid = monthGrid("2026-12-01");
    expect(grid[0]).toBe("2026-11-30");
    expect(grid.at(-1)).toBe("2027-01-03");
    expect(grid).toHaveLength(35);
  });

  it("starts on the first when the month starts on a Monday", () => {
    expect(monthGrid("2027-02-01").slice(0, 2)).toEqual(["2027-02-01", "2027-02-02"]);
    expect(monthGrid("2027-02-01")).toHaveLength(28);
  });
});

describe("search and labels", () => {
  it("ranks a whole name and a whole word before longer prefixes", () => {
    const foods = [
      { names: { de: "Milchreis", en: "Rice pudding" } },
      { names: { de: "Buttermilch", en: "Buttermilk" } },
      { names: { de: "H-Milch", en: "UHT milk" } },
      { names: { de: "Milch", en: "Milk" } },
    ];
    expect(searchFoods(foods, "milch", "de").map((f) => f.names.de)).toEqual([
      "Milch",
      "H-Milch",
      "Milchreis",
      "Buttermilch",
    ]);
  });

  it("keeps shown names ahead of translations, then preserves alias-only ties", () => {
    const first = { names: { de: "Rahm", en: "Cream" }, aliases: ["Milch"] };
    const second = { names: { de: "Käse", en: "Cheese" }, aliases: ["Milch"] };
    const translated = { names: { de: "Dairy", en: "Milch" } };
    const shown = { names: { de: "Buttermilch", en: "Buttermilk" } };
    expect(searchFoods([first, translated, second, shown], "milch", "de")).toEqual([
      shown,
      translated,
      first,
      second,
    ]);
  });

  it("finds a food by either language and common misspellings", () => {
    const foods = [{ names: { de: "Joghurt", en: "Yogurt" } }];
    expect(searchFoods(foods, "jogurt")).toEqual(foods);
    expect(searchFoods(foods, "yog")).toEqual(foods);
    expect(searchFoods(foods, "milch")).toEqual([]);
  });

  it("finds a food by an alias, such as a common misspelling", () => {
    const foods = [
      { names: { de: "Mozzarella", en: "Mozzarella" }, aliases: ["Mozarella"] },
      { names: { de: "Reibekäse", en: "Grated cheese" }, aliases: ["Pizzakäse"] },
    ];
    expect(searchFoods(foods, "mozarella").map((f) => f.names.de)).toEqual(["Mozzarella"]);
    expect(searchFoods(foods, "pizzakase").map((f) => f.names.de)).toEqual(["Reibekäse"]);
  });

  it("prefers matches in the shown name and keeps household order for ties", () => {
    const foods = [
      { names: { de: "Speiseeis", en: "Ice cream" } },
      { names: { de: "Buttermilch", en: "Buttermilk" } },
      { names: { de: "Rindfleisch", en: "Beef" } },
      { names: { de: "H-Milch", en: "UHT milk" } },
      { names: { de: "Eier", en: "Eggs" } },
      { names: { de: "Milch", en: "Milk" } },
      { names: { de: "Käse", en: "Cheese" } },
      { names: { de: "Eisbergsalat", en: "Iceberg lettuce" } },
      { names: { de: "Beeren", en: "Berries" } },
    ];
    const names = (query: string, language: Language = "de", limit?: number) =>
      suggestFoods(foods, query, language, limit).map((f) => f.names[language]);
    expect(names("ei")).toEqual(["Eier", "Eisbergsalat", "Speiseeis", "Rindfleisch"]);
    // A word that starts with the text beats one that only holds it.
    expect(names("milch")).toEqual(["Milch", "H-Milch", "Buttermilch"]);
    expect(names("ei", "de", 2)).toEqual(["Eier", "Eisbergsalat"]);
    // A match only in the other language comes after every match in the shown name.
    expect(names("be")).toEqual(["Beeren", "Eisbergsalat", "Rindfleisch"]);
    expect(names("be", "en")).toEqual(["Beef", "Berries", "Iceberg lettuce"]);
    expect(names("ice")).toEqual(["Speiseeis", "Eisbergsalat"]);
    expect(names("ice", "en")).toEqual(["Ice cream", "Iceberg lettuce"]);
    expect(names("kase")).toEqual(["Käse"]);
    expect(names("  ")).toEqual([]);
    // With no match for the whole text, it offers the food named inside it.
    expect(names("Milch vom Bauern")).toEqual(["Milch"]);
    expect(names("Bio-Eier 10er")).toEqual(["Eier"]);
  });

  it("reads how many to buy from the typed text", () => {
    for (const text of [
      "2x Milch",
      "2 x Milch",
      "2× Milch",
      "2×Milch",
      "2 Milch",
      "Milch 2x",
      "Milch x2",
      " 2X  Milch ",
    ]) {
      expect(splitQuantity(text), text).toEqual({ quantity: 2, name: "Milch" });
    }
    expect(splitQuantity("12 Eier")).toEqual({ quantity: 12, name: "Eier" });
    expect(splitQuantity("2 Gänsekeulen")).toEqual({ quantity: 2, name: "Gänsekeulen" });
    expect(splitQuantity("2x 500 g Mehl")).toEqual({ quantity: 2, name: "500 g Mehl" });
    for (const text of ["500 g Mehl", "1 l Milch", "250 ml Sahne", "1 kg Kartoffeln"]) {
      expect(splitQuantity(text), text).toEqual({ quantity: 1, name: text });
    }
    for (const text of ["Milch", "7up", "1,5 % Milch", "2x", "0 Milch", "2 xylitol"]) {
      expect(splitQuantity(text).quantity, text).toBe(text === "2 xylitol" ? 2 : 1);
    }
    expect(splitQuantity("2 xylitol").name).toBe("xylitol");
    expect(splitQuantity("Milch vom Bauern")).toEqual({ quantity: 1, name: "Milch vom Bauern" });
  });

  it("derives a two-letter tile label", () => {
    expect(shortLabel("Hähnchenbrust")).toBe("Hä");
    expect(shortLabel("Milch 1,5 %")).toBe("Mi");
  });
});

describe("expired items", () => {
  const today = "2026-12-05";

  it("lists lots past their date, oldest first, and leaves today's alone", () => {
    const items = [item("2026-12-04"), item("2026-12-05"), item("2026-11-30"), item(null)];
    expect(expiredItems(items, today).map((i) => i.expiresOn)).toEqual([
      "2026-11-30",
      "2026-12-04",
    ]);
  });

  it("logs a use by lot as gone a week after its date, a best before lot never", () => {
    expect(abandoned(item("2026-11-29"), today)).toBe(false);
    expect(abandoned(item("2026-11-28"), today)).toBe(true);
    expect(abandoned(item("2026-10-01", "best_before"), today)).toBe(false);
  });
});

describe("agoLabel", () => {
  it("says weeks after two weeks and months after two months", () => {
    expect(agoLabel("2026-11-12", "2026-12-05", tEn, "en")).toBe("3 weeks ago");
    expect(agoLabel("2026-09-01", "2026-12-05", tDe, "de")).toBe("vor 3 Monaten");
  });
});

describe("shelfOrder", () => {
  const freezer: Location = { id: "freezer", name: "Gefrierfach", kind: "freezer" };
  const row = (label: string, ...lots: Partial<StockItem>[]) => ({
    label,
    group: {
      key: label,
      foodId: label,
      lots: lots.map((more, index) => stockItem(`${label}-${index}`, label, more)),
    },
  });
  const labels = (rows: { label: string }[]) => rows.map((each) => each.label);

  it("lists a freezer by how long food has been in, the longest first", () => {
    const rows = [
      row("Brot", { location: freezer, frozenOn: "2026-11-20" }),
      row("Erbsen", { location: freezer, frozenOn: "2026-03-01" }),
      row("Hack", { location: freezer, frozenOn: "2026-08-15" }),
    ];
    expect(labels(shelfOrder(rows, "de"))).toEqual(["Erbsen", "Hack", "Brot"]);
  });

  it("goes by a food's oldest lot, and by name where the day is the same", () => {
    const rows = [
      row("Hack", { location: freezer, frozenOn: "2026-08-15" }),
      row(
        "Brot",
        { location: freezer, frozenOn: "2026-11-20" },
        { location: freezer, frozenOn: "2026-08-15" },
      ),
      row("Erbsen", { location: freezer, frozenOn: "2026-10-01" }),
    ];
    expect(labels(shelfOrder(rows, "de"))).toEqual(["Brot", "Hack", "Erbsen"]);
  });

  it("puts lots nobody knows the day of last", () => {
    const rows = [
      row("Brot", { location: freezer }),
      row("Hack", { location: freezer, frozenOn: "2026-08-15" }),
    ];
    expect(labels(shelfOrder(rows, "de"))).toEqual(["Hack", "Brot"]);
  });

  it("keeps every other shelf in name order", () => {
    const rows = [row("Milch"), row("Butter"), row("Erbsen", { location: freezer })];
    expect(labels(shelfOrder(rows, "de"))).toEqual(["Butter", "Erbsen", "Milch"]);
    expect(labels(shelfOrder([row("Milch"), row("Äpfel")], "de"))).toEqual(["Äpfel", "Milch"]);
  });
});

describe("recapMonth", () => {
  const november = { savedCents: 1000, currency: "EUR", month: "2026-11-01" };
  const december = { ...november, month: "2026-12-01" };

  it("names the month before in the first three days of a new one", () => {
    expect(recapMonth(december, "2027-01-01")).toBe("2026-12-01");
    expect(recapMonth(december, "2027-01-03")).toBe("2026-12-01");
    expect(recapMonth(december, "2027-01-04")).toBeNull();
    expect(recapMonth({ ...december, savedCents: 0 }, "2027-01-01")).toBeNull();
    expect(recapMonth(undefined, "2027-01-01")).toBeNull();
  });

  it("waits while the household's month has not turned yet", () => {
    // 1 January in Tokyo is still 31 December in Berlin, where last month is November.
    expect(recapMonth(november, "2027-01-01")).toBeNull();
  });

  it("keeps the recap of a household cached before the server named the month", () => {
    expect(recapMonth({ savedCents: 1000, currency: "EUR" }, "2027-01-01")).toBe("2026-12-01");
  });
});

describe("parseInviteCode and isOnShoppingList", () => {
  it("extracts bare invite codes from pasted invite URLs or raw codes", () => {
    expect(parseInviteCode("  ABCD-1234  ")).toBe("ABCD-1234");
    expect(parseInviteCode("https://speis.example/invite/ABCD1234")).toBe("ABCD1234");
    expect(parseInviteCode("https://speis.example/invite/ABCD1234?ref=share#top")).toBe("ABCD1234");
  });

  it("ignores checked-off basket items in isOnShoppingList", () => {
    const items: ShoppingItem[] = [
      {
        id: "1",
        foodId: "milk",
        variant: null,
        text: null,
        name: "Milk",
        units: 1,
        checked: true,
        source: "manual",
        addedBy: null,
        claimedBy: null,
      },
      {
        id: "2",
        foodId: "eggs",
        variant: null,
        text: null,
        name: "Eggs",
        units: 1,
        checked: false,
        source: "manual",
        addedBy: null,
        claimedBy: null,
      },
    ];
    expect(isOnShoppingList(items, "milk")).toBe(false);
    expect(isOnShoppingList(items, "eggs")).toBe(true);
    expect(isOnShoppingList(items, "butter")).toBe(false);
  });
});

describe("Paprika vs Paprikapulver search", () => {
  const bellPepper = {
    id: "bell_pepper",
    names: { de: "Paprika", en: "Bell pepper" },
    aliases: [
      "Paprika rot",
      "Rote Paprika",
      "Gelbe Paprika",
      "Grüne Paprika",
      "Paprika gelb",
      "Paprika grün",
      "Spitzpaprika",
      "Paprika Mix",
      "Paprika bunt",
    ],
  };
  const paprikaPowder = {
    id: "paprika_powder",
    names: { de: "Paprikapulver", en: "Paprika powder" },
    aliases: [
      "Paprika edelsüß",
      "Paprika süß",
      "Paprika rosenscharf",
      "Paprika geräuchert",
      "Gewürzpaprika",
    ],
  };
  const foods = [bellPepper, paprikaPowder];

  it("ranks fresh Paprika first for German 'Paprika' and pepper varieties", () => {
    expect(searchFoods(foods, "Paprika", "de").map((f) => f.id)).toEqual([
      "bell_pepper",
      "paprika_powder",
    ]);
    for (const q of ["Paprika rot", "Paprika gelb", "Paprika grün", "Paprika Mix", "Bell pepper"]) {
      expect(
        searchFoods(foods, q, "de").map((f) => f.id),
        q,
      ).toEqual(["bell_pepper"]);
    }
  });

  it("matches only Paprikapulver for powder and spice queries in both languages", () => {
    for (const q of [
      "Paprika Pulver",
      "Paprikapulver",
      "Paprika-Pulver",
      "Paprika edelsüß",
      "Paprika rosenscharf",
      "Paprika geräuchert",
      "Paprika powder",
    ]) {
      expect(
        searchFoods(foods, q, "de").map((f) => f.id),
        `${q} (de)`,
      ).toEqual(["paprika_powder"]);
      expect(
        searchFoods(foods, q, "en").map((f) => f.id),
        `${q} (en)`,
      ).toEqual(["paprika_powder"]);
    }
  });

  it("ranks Paprikapulver ahead of Paprika for multi-word powder queries", () => {
    expect(searchFoods(foods, "Paprika Pulver edelsüß", "de")[0]?.id).toBe("paprika_powder");
  });

  it("matches spaced German compound queries generally without manual aliases", () => {
    const compoundCatalog = [
      { id: "chili", names: { de: "Chili", en: "Chili" }, aliases: [] },
      { id: "chili_powder", names: { de: "Chilipulver", en: "Chili powder" }, aliases: [] },
      { id: "garlic", names: { de: "Knoblauch", en: "Garlic" }, aliases: [] },
      { id: "garlic_powder", names: { de: "Knoblauchpulver", en: "Garlic powder" }, aliases: [] },
      { id: "onions", names: { de: "Zwiebeln", en: "Onions" }, aliases: ["Zwiebel"] },
      { id: "onion_powder", names: { de: "Zwiebelpulver", en: "Onion powder" }, aliases: [] },
    ];
    expect(searchFoods(compoundCatalog, "Chili Pulver", "de").map((f) => f.id)).toEqual([
      "chili_powder",
    ]);
    expect(searchFoods(compoundCatalog, "Chili-Pulver", "de").map((f) => f.id)).toEqual([
      "chili_powder",
    ]);
    expect(searchFoods(compoundCatalog, "Knoblauch Pulver", "de").map((f) => f.id)).toEqual([
      "garlic_powder",
    ]);
    expect(searchFoods(compoundCatalog, "Zwiebel Pulver", "de").map((f) => f.id)).toEqual([
      "onion_powder",
    ]);
    expect(searchFoods(compoundCatalog, "Chili Pulver scharf", "de")[0]?.id).toBe("chili_powder");
  });
});

describe("learnedCounts", () => {
  it("counts each kind Speis remembers, and the foods the household has put away", () => {
    const counts = learnedCounts(
      [
        { kind: "barcode" },
        { kind: "barcode" },
        { kind: "barcode" },
        { kind: "receipt_line" },
        { kind: "receipt_line" },
        { kind: "shelf_life" },
      ],
      [
        foodChoice("milk", { addCount: 7 }),
        foodChoice("rice", { addCount: 1 }),
        foodChoice("salt", { addCount: 2 }),
        foodChoice("peas", { addCount: 1 }),
        // Never bought. Speis only guesses where it would go.
        foodChoice("kiwi", { addCount: 0, defaultLocationId: "fridge" }),
      ],
    );

    expect(counts).toEqual({ barcodes: 3, receipts: 2, places: 4, shelfLives: 1 });
  });
});

describe("findDuplicateCustomFood", () => {
  const first = {
    id: "custom-1",
    custom: true,
    catalogMatchId: null,
    names: { de: "Hähnchen Allronder", en: "Hähnchen Allronder" },
  };
  const second = {
    id: "custom-2",
    custom: true,
    catalogMatchId: null,
    names: { de: "  hähnchen   allronder ", en: "  hähnchen   allronder " },
  };
  const other = {
    id: "custom-3",
    custom: true,
    catalogMatchId: null,
    names: { de: "Topping Allrounder", en: "Topping Allrounder" },
  };
  const builtIn = {
    id: "milk",
    custom: false,
    catalogMatchId: null,
    names: { de: "Milch", en: "Fresh milk" },
  };
  const catalogMatched = {
    id: "custom-milk",
    custom: true,
    catalogMatchId: "milk",
    names: { de: "Milch", en: "Milch" },
  };

  it("finds another custom food with the same normalized name", () => {
    expect(findDuplicateCustomFood(first, [first, other, second])?.id).toBe("custom-2");
    expect(findDuplicateCustomFood(second, [first, other, second])?.id).toBe("custom-1");
    expect(findDuplicateCustomFood(other, [first, other, second])).toBeUndefined();
  });

  it("ignores built-in foods and custom foods that already match the catalog", () => {
    expect(findDuplicateCustomFood(builtIn, [builtIn, catalogMatched])).toBeUndefined();
    expect(
      findDuplicateCustomFood(catalogMatched, [
        catalogMatched,
        { ...catalogMatched, id: "custom-milk-2" },
      ]),
    ).toBeUndefined();
  });
});
