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
        avoided_items: 2,
        rescued_foods: [
          { food_id: null, variant: null, eaten: 1, frozen: 2 },
          { food_id: "eggs", variant: null, eaten: 1, frozen: 0 },
        ],
      },
      CATALOG,
    );

    expect(period).toEqual({
      range: "3m",
      eaten: 2,
      frozen: 2,
      avoided: 2,
      foods: [{ food: EGGS, variant: null, units: 1 }],
    });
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
  const period = (changes: Partial<RescuedPeriod>): RescuedPeriod => ({
    range: "month",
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

    expect(rescuedSummary(rescued, de, "de")).toEqual({
      headline: "Diesen Monat 4 Artikel gerettet",
      detail: "3 gegessen · 1 eingefroren",
      names: "Darunter Milch, Brot und Eier",
      avoided: "Dazu 2 Artikel nicht doppelt gekauft",
    });
    expect(rescuedSummary(rescued, en, "en")).toEqual({
      headline: "4 items rescued this month",
      detail: "3 eaten · 1 frozen",
      names: "Including Milk, Bread, and Eggs",
      avoided: "Plus 2 items not bought twice",
    });
  });

  test("it names a few foods in full and leaves out what did not happen", () => {
    expect(rescuedSummary(period({ range: "3m", eaten: 1, foods: foods(MILK) }), en, "en")).toEqual(
      {
        headline: "1 item rescued in the last 3 months",
        detail: "1 eaten",
        names: "Milk",
        avoided: null,
      },
    );
  });

  test.each([
    ["nothing", 0, "In den letzten 12 Monaten noch nichts gerettet"],
    ["only skipped purchases", 2, "In den letzten 12 Monaten 2 Artikel nicht doppelt gekauft"],
  ])("with %s it claims no rescued food", (_, avoided, headline) => {
    expect(rescuedSummary(period({ range: "year", avoided }), de, "de")).toEqual({
      headline,
      detail: null,
      names: null,
      avoided: null,
    });
  });
});
