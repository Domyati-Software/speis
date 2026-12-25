import { describe, expect, it, test } from "vitest";
import { createI18n } from "../i18n";
import { shortNames } from "./model";
import {
  MOSAIC_TILES,
  type MosaicLayout,
  mosaicLayout,
  type RescuedFood,
  type RescuedPeriod,
  rescuedPeriod,
  rescuedSummary,
} from "./rescued";

const food = (id: string, de = id, en = id): RescuedFood["food"] => ({
  id,
  names: { de, en },
  short: shortNames(de),
  icon: null,
  tile: "grey",
  homemade: false,
});

const MILK = food("milk", "Milch", "Milk");
const BREAD = food("bread", "Brot", "Bread");
const EGGS = food("eggs", "Eier", "Eggs");
const YOGURT = food("yogurt", "Joghurt", "Yogurt");
const CATALOG = new Map([MILK, BREAD, EGGS, YOGURT].map((entry) => [entry.id, entry]));

describe("the foods of a period", () => {
  it("adds the varieties of a food up and draws the one rescued most often", () => {
    const period = rescuedPeriod(
      {
        range: "month",
        month: "2026-12-01",
        rescued_items: 7,
        avoided_items: 0,
        rescued_foods: [
          { food_id: "bread", variant: null, eaten: 3, frozen: 0 },
          { food_id: "milk", variant: "3,5 %", eaten: 1, frozen: 1 },
          { food_id: "milk", variant: "1,5 %", eaten: 2, frozen: 0 },
        ],
      },
      CATALOG,
    );

    expect(period.foods).toEqual([
      { food: MILK, variant: "3,5 %", units: 4 },
      { food: BREAD, variant: null, units: 3 },
    ]);
  });

  it("counts food deleted since without a tile, and skipped purchases apart", () => {
    const period = rescuedPeriod(
      {
        range: "3m",
        month: "2026-12-01",
        rescued_items: 6,
        avoided_items: 2,
        rescued_foods: [
          { food_id: null, variant: null, eaten: 1, frozen: 2 },
          { food_id: "eggs", variant: null, eaten: 1, frozen: 0 },
        ],
      },
      CATALOG,
    );

    expect(period).toEqual({
      kind: "breakdown",
      range: "3m",
      month: "2026-12-01",
      eaten: 2,
      frozen: 2,
      avoided: 2,
      foods: [{ food: EGGS, variant: null, units: 1 }],
    });
  });
});

describe("a report from before the breakdown", () => {
  const { t } = createI18n("de");
  const old = (rescued_items: number) =>
    rescuedPeriod({ range: "month", month: "2026-12-01", rescued_items }, CATALOG);
  const TODAY = "2026-12-25";

  it("keeps the combined count and claims nothing about single foods", () => {
    expect(old(7).foods).toEqual([]);
    expect(rescuedSummary(old(7), t, "de", TODAY)).toEqual({
      headline: "Diesen Monat 7 Artikel gerettet oder nicht doppelt gekauft",
      detail: null,
      names: null,
      avoided: null,
    });
  });

  it("says nothing was rescued only when its count is zero", () => {
    expect(rescuedSummary(old(0), t, "de", TODAY).headline).toBe(
      "Diesen Monat noch nichts gerettet",
    );
  });
});

describe("the mosaic", () => {
  const items = (count: number) => Array.from({ length: count }, (_, index) => index);

  /** Every cell each slot covers, as "x,y". */
  const cells = ({ tiles, more }: MosaicLayout<number>) =>
    [...tiles.map((tile) => tile.slot), ...(more ? [more.slot] : [])].flatMap(({ x, y, w, h }) =>
      Array.from({ length: w * h }, (_, i) => `${x + (i % w)},${y + Math.floor(i / w)}`),
    );

  it.each(items(MOSAIC_TILES + 2).map((index) => index + 1))(
    "fills its rectangle without a gap or an overlap with %i foods",
    (count) => {
      const layout = mosaicLayout(items(count));
      const covered = cells(layout);

      expect(new Set(covered).size).toBe(covered.length);
      expect(covered).toHaveLength(layout.columns * layout.rows);
      expect(layout.tiles.map((tile) => tile.item)).toEqual(items(layout.tiles.length));
    },
  );

  it("gives the food rescued most often the largest tile", () => {
    const areas = mosaicLayout(items(12)).tiles.map(({ slot }) => slot.w * slot.h);

    expect(areas).toEqual([...areas].sort((a, b) => b - a));
    expect(areas[0]).toBeGreaterThan(areas.at(-1) ?? 0);
  });

  it("says how many foods are left over once it is full", () => {
    expect(mosaicLayout(items(MOSAIC_TILES)).more).toBeNull();

    const layout = mosaicLayout(items(MOSAIC_TILES + 5));
    expect(layout.tiles.length + (layout.more?.count ?? 0)).toBe(MOSAIC_TILES + 5);
    expect(layout.more?.count).toBe(6);
  });

  it("is empty without foods", () => {
    expect(mosaicLayout([])).toMatchObject({ rows: 0, tiles: [], more: null });
  });
});

describe("the summary", () => {
  const { t: de } = createI18n("de");
  const { t: en } = createI18n("en");
  const TODAY = "2026-12-25";
  type Breakdown = Extract<RescuedPeriod, { kind: "breakdown" }>;
  const period = (changes: Partial<Breakdown>): Breakdown => ({
    kind: "breakdown",
    range: "month",
    month: "2026-12-01",
    eaten: 0,
    frozen: 0,
    avoided: 0,
    foods: [],
    ...changes,
  });
  const foods = (...entries: RescuedFood["food"][]) =>
    entries.map((entry) => ({ food: entry, variant: null, units: 1 }));

  test("it says what was rescued, how, and which foods", () => {
    const rescued = period({
      eaten: 3,
      frozen: 1,
      avoided: 2,
      foods: foods(MILK, BREAD, EGGS, YOGURT),
    });

    expect(rescuedSummary(rescued, de, "de", TODAY)).toEqual({
      headline: "Diesen Monat 4 Artikel gerettet",
      detail: "3 gegessen · 1 eingefroren",
      names: "Darunter Milch, Brot und Eier",
      avoided: "Dazu 2 Artikel nicht doppelt gekauft",
    });
    expect(rescuedSummary(rescued, en, "en", TODAY)).toEqual({
      headline: "4 items rescued this month",
      detail: "3 eaten · 1 frozen",
      names: "Including Milk, Bread, and Eggs",
      avoided: "Plus 2 items not bought twice",
    });
  });

  test("it names a few foods in full and leaves out what did not happen", () => {
    expect(
      rescuedSummary(period({ range: "3m", eaten: 1, foods: foods(MILK) }), en, "en", TODAY),
    ).toEqual({
      headline: "1 item rescued in the last 3 months",
      detail: "1 eaten",
      names: "Milk",
      avoided: null,
    });
  });

  test.each([
    ["nothing", 0, "In den letzten 12 Monaten noch nichts gerettet"],
    ["only skipped purchases", 2, "In den letzten 12 Monaten 2 Artikel nicht doppelt gekauft"],
  ])("with %s it claims no rescued food", (_, avoided, headline) => {
    expect(rescuedSummary(period({ range: "year", avoided }), de, "de", TODAY)).toEqual({
      headline,
      detail: null,
      names: null,
      avoided: null,
    });
  });

  test("a short list says it is not complete when some units have no name", () => {
    const summary = (eaten: number) =>
      rescuedSummary(period({ eaten, foods: foods(EGGS) }), en, "en", TODAY).names;

    expect(summary(1)).toBe("Eggs");
    expect(summary(4)).toBe("Including Eggs");
  });

  test("only deleted food leaves no names to list", () => {
    expect(rescuedSummary(period({ eaten: 2 }), en, "en", TODAY).names).toBeNull();
  });

  test.each([
    ["month", "Im Dezember 1 Artikel gerettet", "1 item rescued in December"],
    [
      "3m",
      "In den 3 Monaten bis Dezember 1 Artikel gerettet",
      "1 item rescued in the 3 months to December",
    ],
    [
      "year",
      "In den 12 Monaten bis Dezember 1 Artikel gerettet",
      "1 item rescued in the 12 months to December",
    ],
  ] as const)("a %s report from before the running month names its month", (range, inDe, inEn) => {
    const rescued = period({ range, eaten: 1, foods: foods(MILK) });

    expect(rescuedSummary(rescued, de, "de", "2026-12-31").headline).not.toContain("Dezember");
    expect(rescuedSummary(rescued, de, "de", "2027-01-01").headline).toBe(inDe);
    expect(rescuedSummary(rescued, en, "en", "2027-01-01").headline).toBe(inEn);
  });

  test("a past month without a rescue is over, not waiting", () => {
    expect(rescuedSummary(period({}), de, "de", "2027-01-01").headline).toBe(
      "Im Dezember nichts gerettet",
    );
  });
});
