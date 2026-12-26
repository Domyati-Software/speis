import { describe, expect, it } from "vitest";
import { cream, milkLine, review, water, waterLine } from "../test/receipt";
import type { Missing } from "../ui/model";
import type { ReceiptEvent } from "./receipt";
import { linePrice, receiptSums } from "./receiptSums";

describe("the sums of an incomplete receipt", () => {
  const cents = { type: "amount_missing", cents: 40 } as const;
  const items = { type: "items_missing", count: 3 } as const;
  const byHand: ReceiptEvent = { type: "add_manual", food: water };
  const sums = (missing: Missing, totalCents: number | null, events: ReceiptEvent[] = []) =>
    receiptSums(review([milkLine], events).rows, { missing, totalCents });

  it("takes what was read from the printed total", () => {
    expect(sums(cents, 856)).toEqual({
      readCents: 816,
      totalCents: 856,
      missing: cents,
      byHand: 0,
    });
  });

  it("keeps the amounts once an item is added by hand, whose price is unknown", () => {
    expect(sums(cents, 856, [byHand])).toEqual({
      readCents: 816,
      totalCents: 856,
      missing: null,
      byHand: 1,
    });
  });

  it("makes up no amount without a total, or when only a count is missing", () => {
    expect(sums(cents, null)).toMatchObject({ readCents: null, totalCents: null });
    expect(sums(items, 856)).toMatchObject({ readCents: null, totalCents: 856 });
    expect(sums(cents, 39)).toMatchObject({ readCents: null, totalCents: 39 });
  });

  it("counts missing items down by the packs that were added and are still checked", () => {
    const left = (events: ReceiptEvent[]) => {
      const { missing, byHand } = sums(items, null, events);
      return { missing, byHand };
    };
    const count = (count: number) => ({ ...items, count });
    expect(left([])).toEqual({ missing: count(3), byHand: 0 });
    expect(left([byHand])).toEqual({ missing: count(2), byHand: 1 });
    expect(left([byHand, { type: "set_units", index: 1, units: 2 }])).toEqual({
      missing: count(1),
      byHand: 2,
    });
    expect(left([byHand, { type: "toggle", index: 1 }])).toEqual({ missing: count(3), byHand: 0 });
    expect(left([byHand, byHand, byHand])).toEqual({ missing: null, byHand: 3 });
    expect(left([byHand, byHand, byHand, byHand])).toEqual({ missing: null, byHand: 4 });
  });
});

describe("linePrice", () => {
  it("keeps the printed amount even when a unit rounds down or the member edits units", () => {
    const multi = { ...milkLine, units: 3, unitPriceCents: 33, linePriceCents: 100 };
    const { rows } = review(
      [multi, { ...waterLine, unitPriceCents: 100, linePriceCents: null }],
      [{ type: "set_units", index: 0, units: 2 }],
    );
    expect(rows.map(linePrice)).toEqual([100, null]);
  });

  it("is the price of all packs, and none for a line without a price or added by hand", () => {
    const { rows } = review(
      [{ ...milkLine, unitPriceCents: 189 }, waterLine],
      [{ type: "add_manual", food: cream }],
    );
    expect(rows.map((row) => [row.units, linePrice(row)])).toEqual([
      [2, 378],
      [waterLine.units, null],
      [1, null],
    ]);
  });
});
