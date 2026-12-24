import { describe, expect, it } from "vitest";
import { foodChoice, stockItem } from "../test/fixtures";
import type { FoodChoice, Location, StockItem } from "../ui/model";
import { type Bought, boughtRows, replacedLots, replaces } from "./overlap";
import type { SessionEntry } from "./unpack";

const today = "2026-12-18";
const pantry: Location = { id: "loc-pantry", name: "Vorrat", kind: "pantry" };

/** An opened milk from a week ago that nobody has seen since. */
function oldMilk(more: Partial<StockItem> = {}): StockItem {
  return stockItem("old", "milk", {
    addedOn: "2026-12-11",
    confirmedOn: "2026-12-11",
    openedOn: "2026-12-12",
    expiresOn: "2026-12-19",
    ...more,
  });
}

/** Today's purchase, as the lot it went into. */
function bought(more: Partial<StockItem> = {}): StockItem {
  return stockItem("new", "milk", {
    addedOn: today,
    confirmedOn: today,
    expiresOn: "2026-12-25",
    ...more,
  });
}

const milk = foodChoice("milk", { kindDays: { fridge: 7 } });
const foods = new Map<string, FoodChoice>([["milk", milk]]);

describe("replaces", () => {
  it("asks about an opened older lot of the food bought again", () => {
    expect(replaces(oldMilk(), bought().key, milk, today)).toBe(true);
  });

  it("asks about a lot that is not full, or down to its last pieces", () => {
    expect(replaces(oldMilk({ openedOn: null, level: "low" }), bought().key, milk, today)).toBe(
      true,
    );
    const lastEggs = oldMilk({ openedOn: null, counted: true, units: 2 });
    expect(replaces(lastEggs, bought().key, milk, today)).toBe(true);
  });

  it("leaves a sealed, full older lot alone: that is stocking up", () => {
    expect(replaces(oldMilk({ openedOn: null }), bought().key, milk, today)).toBe(false);
    const manyEggs = oldMilk({ openedOn: null, counted: true, units: 3 });
    expect(replaces(manyEggs, bought().key, milk, today)).toBe(false);
  });

  it("never asks about the lot the purchase went into", () => {
    const merged = oldMilk({ units: 2 });
    expect(replaces(merged, merged.key, milk, today)).toBe(false);
  });

  it("leaves another food alone", () => {
    expect(replaces(oldMilk(), stockItem("new", "butter").key, milk, today)).toBe(false);
  });

  it("takes any variety for the same food, except where the variety is the food", () => {
    const oat = bought({ variant: "Hafer" }).key;
    expect(replaces(oldMilk(), oat, milk, today)).toBe(true);
    const cinnamon = oldMilk({ needsVariant: true, variant: "Zimt" });
    expect(replaces(cinnamon, bought({ variant: "Paprika" }).key, milk, today)).toBe(false);
    expect(replaces(cinnamon, bought({ variant: "zimt " }).key, milk, today)).toBe(true);
  });

  it("waits two days: a lot from yesterday is the same shop", () => {
    const yesterday = oldMilk({ addedOn: "2026-12-17", confirmedOn: "2026-12-17" });
    expect(replaces(yesterday, bought().key, milk, today)).toBe(false);
    const twoDays = oldMilk({ addedOn: "2026-12-16", confirmedOn: "2026-12-16" });
    expect(replaces(twoDays, bought().key, milk, today)).toBe(true);
  });

  it("does not ask again about a lot someone saw today", () => {
    expect(replaces(oldMilk({ confirmedOn: today }), bought().key, milk, today)).toBe(false);
  });

  it("leaves food that keeps for months alone", () => {
    const jam = foodChoice("milk", { kindDays: { pantry: 180 } });
    const opened = oldMilk({ location: pantry, expiresOn: null });
    expect(replaces(opened, bought().key, jam, today)).toBe(false);
    // Opened, it keeps a few days: now buying more does say something.
    expect(replaces({ ...opened, openedDays: 5 }, bought().key, jam, today)).toBe(true);
  });
});

describe("replacedLots", () => {
  const row = (id: string, lot: StockItem): Bought => ({ id, lot: lot.key });

  it("names the older lot by the row that bought the food again", () => {
    const stock = [oldMilk(), bought()];
    expect(replacedLots(stock, [row("row", bought())], foods, today)).toEqual(
      new Map([["row", stock[0]]]),
    );
  });

  it("asks about a lot once, and about the opened one before the emptier and the older", () => {
    const opened = oldMilk({ id: "opened" });
    const low = oldMilk({ id: "low", openedOn: null, level: "low", expiresOn: "2026-12-20" });
    const half = oldMilk({
      id: "half",
      openedOn: null,
      level: "half",
      addedOn: "2026-12-05",
      expiresOn: "2026-12-21",
    });
    const stock = [half, low, opened, bought()];
    const rows = [row("a", bought()), row("b", bought()), row("c", bought()), row("d", bought())];
    expect([...replacedLots(stock, rows, foods, today)].map(([id, lot]) => [id, lot.id])).toEqual([
      ["a", "opened"],
      ["b", "low"],
      ["c", "half"],
    ]);
  });

  it("stops at the limit", () => {
    const butter = stockItem("old-butter", "butter", {
      addedOn: "2026-12-11",
      confirmedOn: "2026-12-11",
      level: "low",
    });
    const stock = [oldMilk(), butter];
    const rows = [row("a", bought()), row("b", stockItem("new-butter", "butter"))];
    expect([...replacedLots(stock, rows, foods, today, 1).keys()]).toEqual(["a"]);
  });
});

describe("boughtRows", () => {
  const entry = (id: string, more: Partial<SessionEntry> = {}): SessionEntry => ({
    id,
    commands: [],
    food: milk,
    variant: null,
    location: bought().location,
    barcode: null,
    receiptText: null,
    remembered: false,
    expiresOn: "2026-12-25",
    dateKind: "best_before",
    estimated: false,
    units: 1,
    packSize: null,
    fromList: false,
    undone: false,
    ...more,
  });

  it("keeps what reached the stock, the newest first", () => {
    const lot = bought().key;
    expect(
      boughtRows([
        entry("first"),
        entry("undone", { undone: true }),
        entry("staged", { staged: true }),
        entry("last"),
      ]),
    ).toEqual([
      { id: "last", lot },
      { id: "first", lot },
    ]);
  });
});
