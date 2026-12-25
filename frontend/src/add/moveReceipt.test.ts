import { describe, expect, it } from "vitest";
import { createFoodCommand } from "../data/commands";
import { toPendingFood, toReceipt } from "../data/map";
import {
  bagLine,
  context,
  cream,
  creamLine,
  locations,
  milk,
  milkLine,
  review,
  water,
  waterLine,
} from "../test/receipt";
import type { FoodChoice, Incomplete, Receipt, ReceiptItem } from "../ui/model";
import {
  commitReceipt,
  moveLines,
  openedByHand,
  type ReceiptReview,
  receipt,
  receiptReview,
  restoredReview,
} from "./receipt";

describe("moving an edited review", () => {
  const cabin = {
    ...context(),
    locations: [
      { id: "cold", name: "Fridge", kind: "fridge" as const },
      { id: "dry", name: "Pantry", kind: "pantry" as const },
      { id: "other", name: "Vorrat", kind: "pantry" as const },
    ],
  };
  const reopen = (source: ReceiptReview, foods: FoodChoice[]) => {
    const lines = moveLines(source);
    const read = toReceipt(
      {
        store: source.store,
        missing: source.incomplete?.missing ?? null,
        items: lines.map(({ edits, ...line }) => ({
          ...line,
          edits: edits ?? undefined,
          match: { type: "known", food_id: cream.id, variant: null },
        })),
      },
      new Map(foods.map((f) => [f.id, f])),
    );
    return receiptReview(read, cabin);
  };

  it("leaves recent stock deductions at home while keeping an explicit quantity", () => {
    const read = {
      store: "rewe",
      items: [milkLine],
      captureId: null,
      waitingId: "receipt",
      incomplete: null,
      recentAdds: [
        {
          food_id: milk.id,
          variant: "H-MILCH",
          units: 1,
          added_by: "Anna",
          added_at: "2026-12-01T10:00:00Z",
        },
      ],
    };
    const source = receiptReview(read, context());
    expect(source.rows[0]?.units).toBe(1);
    expect(moveLines(source)[0]?.units).toBe(2);
    const changed = receipt(source, { type: "set_units", index: 0, units: 4 }, context());
    const [line] = moveLines(changed);
    if (!line) throw new Error("Missing moved row");
    expect(line.units).toBe(4);
    const moved = receiptReview(
      {
        ...read,
        items: [
          {
            ...milkLine,
            units: line.units,
            edits: line.edits,
            offered: { ...milkLine.offered, units: line.units },
          },
        ],
      },
      cabin,
    );
    expect(moved.rows[0]?.units).toBe(4);
    expect(moveLines(moved)[0]?.units).toBe(4);
  });

  it("uses the destination catalog and locations, keeps deliberate changes and rematches untouched rows", () => {
    const pack = { ...milk, packSize: 4 };
    const source = review(
      [{ ...waterLine, unitPriceCents: 125 }, milkLine, bagLine, creamLine],
      [
        { type: "pick", index: 0, food: pack },
        { type: "set_variant", index: 0, variant: "Bio" },
        { type: "set_pack_size", index: 0, packSize: 6 },
        { type: "set_location", index: 0, location: locations[1] },
        { type: "set_expiry", index: 0, expiresOn: "2027-01-03", dateKind: "use_by" },
        { type: "set_units", index: 0, units: 3 },
        { type: "is_food", index: 2 },
        { type: "not_food", index: 3 },
      ],
    );
    const local = { ...pack, packSize: 8 };
    const moved = reopen(source, [local, cream]);
    expect(moved.rows[0]?.line).toMatchObject({
      kind: "food",
      draft: {
        food: local,
        units: 3,
        packSize: 6,
        variant: "Bio",
        unitPriceCents: 125,
        location: { id: "other" },
        expiresOn: "2027-01-03",
        dateKind: "use_by",
        expiryTouched: true,
      },
    });
    expect(moved.rows[1]?.line).toMatchObject({
      kind: "food",
      draft: { food: cream, location: { id: "cold" } },
    });
    expect(moved.rows[2]?.line.kind).toBe("needs_food");
    expect(moved.rows[3]?.line.kind).toBe("not_food");
    expect(commitReceipt(moved, cabin).send).toContainEqual(
      expect.objectContaining({
        type: "add",
        location_id: "other",
        food_id: milk.id,
        units: 18,
        unit_price_cents: 125,
      }),
    );
    expect(moved.linked.get("NATURELLE")?.foodId).toBe(cream.id);
  });

  it("keeps checkboxes independent for duplicate lines and maps locations by kind", () => {
    const source = review(
      [milkLine, milkLine],
      [
        { type: "toggle", index: 0 },
        {
          type: "set_location",
          index: 1,
          location: { id: "old", name: "Kitchen", kind: "pantry" },
        },
        { type: "set_expiry", index: 1, expiresOn: null, dateKind: "best_before" },
      ],
    );
    const moved = reopen(source, [cream]);
    expect(moved.rows[0]?.line).toMatchObject({ checked: false });
    expect(moved.rows[1]?.line).toMatchObject({
      checked: true,
      draft: { location: { id: "dry" }, expiryTouched: true, expiresOn: null },
    });
    expect(commitReceipt(moved, cabin).entries).toHaveLength(1);
  });

  it("never substitutes a guess for an unavailable choice and keeps corrections when resolving it", () => {
    const source = review(
      [waterLine],
      [
        { type: "pick", index: 0, food: { ...milk, custom: true } },
        { type: "set_expiry", index: 0, expiresOn: "2027-01-02", dateKind: "use_by" },
        { type: "toggle", index: 0 },
      ],
    );
    const moved = reopen(source, [cream]);
    expect(moved.rows[0]?.line.kind).toBe("needs_food");
    expect(commitReceipt(moved, cabin).send).toEqual([]);
    const fixed = receipt(moved, { type: "pick", index: 0, food: cream }, cabin);
    expect(fixed.rows[0]?.line).toMatchObject({
      checked: false,
      draft: { food: cream, expiresOn: "2027-01-02" },
    });
  });

  it("takes along what was added by hand, or asks for its food when the household lacks it", () => {
    const source = review(
      [milkLine],
      [
        { type: "add_manual", food: water },
        { type: "set_units", index: 1, units: 3 },
      ],
    );
    const moved = reopen(source, [milk, cream, water]);
    expect(moved.rows[1]).toMatchObject({ manual: true, text: null, units: 3 });
    expect(commitReceipt(moved, cabin).send).toContainEqual(
      expect.objectContaining({ type: "add", food_id: water.id, units: 3 }),
    );

    const lacking = reopen(source, [milk, cream]);
    expect(lacking.rows[1]).toMatchObject({
      manual: true,
      name: water.names.de,
      units: 3,
      line: { kind: "needs_food" },
    });
  });
});

describe("undoing a move", () => {
  const create = createFoodCommand("Bizzl", {
    category: "drinks",
    location_kind: "pantry",
    date_kind: "best_before",
  });
  const byHand = (name: string): ReceiptItem => ({
    text: null,
    name,
    units: 1,
    offered: { kind: "unknown", foodId: null, variant: null, units: 1 },
    match: { kind: "unknown" },
    manual: true,
  });
  const original = review(
    [milkLine, waterLine],
    [
      { type: "toggle", index: 0 },
      { type: "pick", index: 1, food: toPendingFood(create), create },
      { type: "add_manual", food: cream },
    ],
  );
  const manual = { ...byHand("cream"), edits: moveLines(original)[2]?.edits };
  const saved = (items: ReceiptItem[]): Receipt => ({
    items,
    incomplete: null,
    store: "rewe",
    captureId: null,
    waitingId: "waiting-1",
  });

  it("keeps the choices and the new food, and takes what is known of the receipt by now", () => {
    const boxes = [{ page: 0, corners: [[0.1, 0.2]] }];
    const incomplete: Incomplete = {
      missing: { type: "amount_missing", cents: 40 },
      totalCents: 389,
      photos: { kind: "saved", receiptId: "waiting-1", ids: ["page-1"] },
    };
    const read = saved([{ ...milkLine, boxes }, waterLine, manual]);

    const restored = restoredReview({ ...read, incomplete }, context(), original);

    expect(restored.incomplete).toEqual(incomplete);
    expect(restored.rows.map((row) => row.boxes)).toEqual([boxes, undefined, undefined]);
    expect(restored.rows[0]?.line).toMatchObject({ kind: "food", checked: false });
    expect(commitReceipt(restored, context()).send).toContainEqual(
      expect.objectContaining({ type: "create_food", id: create.id }),
    );
  });

  it("sends the original manual quantity and edits and respects changes on undo", () => {
    const changed = { ...manual, units: 2, offered: { ...manual.offered, units: 2 } };
    expect(openedByHand([milkLine, changed])).toEqual([
      {
        text: null,
        name: "cream",
        units: 2,
        unit_price_cents: null,
        edits: manual.edits,
        manual: true,
      },
    ]);
    for (const item of [changed, { ...manual, edits: { ...manual.edits, checked: false } }]) {
      const read = saved([milkLine, waterLine, item]);
      expect(restoredReview(read, context(), original)).toEqual(receiptReview(read, context()));
    }
  });

  it.each([
    ["added", ["cream", "Salz"]],
    ["swapped", ["Salz"]],
    ["removed", []],
  ])("shows the receipt as saved once an item by hand was %s in between", (_, names) => {
    const read = saved([milkLine, waterLine, ...names.map(byHand)]);

    const restored = restoredReview(read, context(), original);

    expect(restored).toEqual(receiptReview(read, context()));
  });
});
