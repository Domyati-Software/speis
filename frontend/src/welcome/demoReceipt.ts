import { acceptsLine, type ReceiptReview } from "../add/receipt";
import type { Language } from "../i18n";
import type { FoodChoice, Receipt, ReceiptItem } from "../ui/model";

/**
 * Catalog foods by key. A catalog food's id is the uuid5 of its key in foods.yaml
 * (`built_in_food_id` in backend/src/speis/foods/catalog.py), the same in every household.
 */
export const CATALOG = {
  milk: "53000757-acaf-5692-a177-623378f44e63",
  tomatoes: "2bc2a12c-e1a0-5556-b648-d28a1afc2b43",
  yogurt: "bbf4d538-e788-5e3e-b27c-3666ff9a0eec",
  ham: "6ed4b7b9-d5e6-5e83-b220-8dcc2b4a1ace",
  salt: "7afe9508-e5d2-5df4-9303-969ffa36e508",
  feta: "7c0986e1-ebf3-57f8-a7ff-70b8160a2274",
} as const;

const NON_FOOD = { de: "SPÜLSCHWAMM", en: "KITCHEN SPONGE" } as const;

export const NEW_FOOD = {
  en: {
    printed: "GREEN GRAPES 500G",
    name: "Grapes",
    variety: "Green",
    category: "fruit",
  },
  de: { printed: "WEINTRAUBEN GRÜN 500G", name: "Weintrauben", variety: "Grün", category: "fruit" },
} as const;

type CatalogKey = keyof typeof CATALOG;
type SampleKey = CatalogKey | "grapes" | "sponge";
export type Sample = Omit<Receipt, "items"> & { items: (ReceiptItem & { key: SampleKey })[] };

const lessonOrder = ["feta", "ham", "grapes", "sponge"] as const;

export function nextLesson(sample: Sample, review: ReceiptReview) {
  for (const key of lessonOrder) {
    const index = sample.items.findIndex((item) => item.key === key);
    const line = review.rows[index]?.line;
    if (line?.kind === "needs_food" || (line?.kind === "food" && line.suggested)) {
      return { key, index };
    }
  }
}

/** One printed line: the food it is, and what Speis makes of it before anyone helps. */
type DemoLine = {
  printed: Record<Language, string>;
  cents: number;
  is: CatalogKey;
  read: "known" | "unknown" | { guess: CatalogKey };
};

const LINES: readonly DemoLine[] = [
  {
    printed: { de: "BIO VOLLMILCH 1L", en: "ORG WHOLE MILK 1L" },
    cents: 149,
    is: "milk",
    read: "known",
  },
  {
    printed: { de: "RISPENTOMATEN 500G", en: "VINE TOMATOES 500G" },
    cents: 229,
    is: "tomatoes",
    read: "known",
  },
  {
    printed: { de: "NATURJOGHURT 500G", en: "PLAIN YOGURT 500G" },
    cents: 119,
    is: "yogurt",
    read: "known",
  },
  {
    printed: { de: "MEERSALZSCHINKEN", en: "SEA SALT HAM" },
    cents: 249,
    is: "ham",
    read: { guess: "salt" },
  },
  {
    printed: { de: "PATROS NATUR 150G", en: "PATROS NATUR 150G" },
    cents: 199,
    is: "feta",
    read: "unknown",
  },
];

/**
 * The sample receipt of the welcome demo, read from the household's own catalog foods: three
 * lines Speis knows, one it guesses wrong (ham read as salt) and three unmatched (feta, grapes and a sponge).
 * Null when a food it needs is missing, and the welcome steps then leave the demo out.
 */
export function demoReceipt(foods: readonly FoodChoice[], language: Language): Sample | null {
  const byId = new Map(foods.map((food) => [food.id, food]));
  const find = (key: CatalogKey) => byId.get(CATALOG[key]);
  const items: Sample["items"] = [];
  for (const { printed, cents, is, read } of LINES) {
    const truth = find(is);
    if (!truth) return null;
    const name = printed[language];
    const base = { key: is, text: name, name, units: 1, unitPriceCents: cents };
    if (read === "unknown") {
      items.push({
        ...base,
        offered: { kind: "unknown", foodId: null, variant: null, units: 1 },
        match: { kind: "unknown" },
      });
      continue;
    }
    const kind = read === "known" ? "known" : "suggested";
    const food = read === "known" ? truth : find(read.guess);
    if (!food) return null;
    items.push({
      ...base,
      offered: { kind, foodId: food.id, variant: null, units: 1 },
      match: { kind, food, variant: null },
    });
  }
  for (const [key, name, unitPriceCents] of [
    ["grapes", NEW_FOOD[language].printed, 249],
    ["sponge", NON_FOOD[language], 99],
  ] as const) {
    items.push({
      key,
      text: name,
      name,
      units: 1,
      unitPriceCents,
      offered: { kind: "unknown", foodId: null, variant: null, units: 1 },
      match: { kind: "unknown" },
    });
  }
  return { items, missing: null, store: "demo", captureId: null };
}

/** A line the person changed in the demo: what it printed, and the food they chose or null for not food. */
export type Taught = {
  key: SampleKey;
  original: ReceiptItem["match"]["kind"];
  printed: string;
  food: FoodChoice | null;
  variant?: string;
};

/** What the review changed against how Speis read the receipt, line by line. */
export function taughtLines(read: Sample, review: ReceiptReview): Taught[] {
  return review.rows.flatMap(({ name, line }, index): Taught[] => {
    const item = read.items[index];
    if (!item || !acceptsLine(line)) return [];
    const { key, match: before } = item;
    if (line.kind === "food") {
      const same =
        before.kind !== "unknown" &&
        before.kind !== "not_food" &&
        before.food.id === line.draft.food.id;
      return same
        ? []
        : [
            {
              key,
              original: before.kind,
              printed: name,
              food: line.draft.food,
              variant: line.draft.variant === name ? undefined : line.draft.variant,
            },
          ];
    }
    if (line.kind === "not_food" && before.kind !== "not_food")
      return [{ key, original: before.kind, printed: name, food: null }];
    return [];
  });
}
