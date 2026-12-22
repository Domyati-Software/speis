import { describe, expect, it } from "vitest";
import { learnedShelfLife } from "../data/apply";
import type { AddCommand } from "../data/commands";
import type { Command } from "../data/speis";
import type { FoodChoice, Location, ShoppingItem } from "../ui/model";
import {
  addedCount,
  initialUnpack,
  isFrozenProductName,
  locationForPrinted,
  storageQuestion,
  type UnpackEvent,
  type UnpackState,
  type UnpackStep,
  unpack,
  variantMissing,
} from "./unpack";

const locations: Location[] = [
  { id: "fridge", name: "Kühlschrank", kind: "fridge" },
  { id: "freezer", name: "Gefrierschrank", kind: "freezer" },
  { id: "pantry", name: "Vorrat", kind: "pantry" },
];

function food(
  id: string,
  de: string,
  dateKind: FoodChoice["dateKind"],
  days: Record<string, number>,
): FoodChoice {
  return {
    id,
    names: { de, en: de },
    short: { de: "Xx", en: "Xx" },
    icon: null,
    category: "dairy",
    tile: "blue",
    locationKind: "fridge",
    defaultLocationId: null,
    predictions: Object.fromEntries(
      Object.entries(days).map(([id, d]) => [id, { fixed: null, learned: null, built_in: d }]),
    ),
    kindDays: {},
    openedDays: null,
    dateKind,
    addCount: 0,
    minQuantity: 1,
    custom: false,
    homemade: false,
    aliases: [],
    variants: [],
    needsVariant: false,
    packSize: null,
  };
}

function listed(
  name: string,
  foodId: string | null,
  units = 1,
  variant: string | null = null,
): ShoppingItem {
  return {
    id: foodId ? `food:${foodId}|${variant ?? ""}` : `text:${name.toLowerCase()}`,
    name,
    foodId,
    variant,
    text: foodId ? null : name,
    units,
    source: "manual",
    addedBy: null,
    checked: false,
    claimedBy: null,
  };
}

function run(
  events: UnpackEvent[],
  from: UnpackState = initialUnpack,
): UnpackStep & { sent: string[] } {
  let counter = 0;
  const context = {
    locations,
    today: "2026-12-04",
    newId: () => `cmd-${++counter}`,
    now: () => "2026-12-04T18:00:00+01:00",
  };
  let step: UnpackStep = { state: from, send: [], bumped: false };
  const sent: string[] = [];
  for (const event of events) {
    step = unpack(step.state, event, context);
    sent.push(
      ...step.send.map((c) =>
        c.type === "add"
          ? `${c.food_id}×${c.units}${c.variant ? ` ${c.variant}` : ""}`
          : `${c.type}:${"food_id" in c && c.food_id ? c.food_id : "text" in c ? c.text : ""}${"variant" in c && c.variant ? ` ${c.variant}` : ""}`,
      ),
    );
  }
  return { ...step, sent };
}

const cream = food("cream", "Sahne", "use_by", { fridge: 7, freezer: 90 });
const milk = food("milk", "Milch", "best_before", { fridge: 7, freezer: 90 });

describe("the add a draft sends", () => {
  const pick: UnpackEvent = { type: "pick", food: milk };
  const learnedByAdding = (send: readonly Command[]) =>
    learnedShelfLife(send.find((c): c is AddCommand => c.type === "add") as AddCommand);

  it("learns from a draft added with a typed date", () => {
    const { send } = run([
      pick,
      { type: "set_expiry", expiresOn: "2026-12-16", dateKind: "best_before" },
      { type: "commit" },
    ]);
    expect(learnedByAdding(send)).toBe(12);
  });

  it("learns nothing from a draft added with the estimate", () => {
    expect(learnedByAdding(run([pick, { type: "commit" }]).send)).toBeNull();
  });
});

describe("unpack session", () => {
  it("fills the sheet from a scan with the usual location, predicted date and date kind", () => {
    const { state } = run([
      { type: "read", barcode: "1" },
      {
        type: "resolved",
        result: {
          kind: "suggested",
          barcode: "1",
          food: cream,
          variant: null,
          productName: "Schlagsahne 30 %",
          packSize: null,
        },
      },
    ]);
    expect(state.sheet).toMatchObject({
      kind: "draft",
      draft: {
        food: { id: "cream" },
        location: { id: "fridge" },
        expiresOn: "2026-12-11",
        dateKind: "use_by",
        productName: "Schlagsahne 30 %",
        variant: "Schlagsahne 30 %",
        units: 1,
      },
    });
  });

  it("counts a second scan of the same code as one more unit", () => {
    const step = run([
      { type: "read", barcode: "1" },
      {
        type: "resolved",
        result: {
          kind: "suggested",
          barcode: "1",
          food: cream,
          variant: null,
          productName: null,
          packSize: null,
        },
      },
      { type: "read", barcode: "1" },
      { type: "read", barcode: "1" },
    ]);
    expect(step.bumped).toBe(true);
    expect(step.state.sheet).toMatchObject({ draft: { units: 3 } });
    expect(step.sent).toEqual([]);
  });

  it("adds a known package at once with an estimated date, and counts its repeats", () => {
    const step = run([
      { type: "read", barcode: "1" },
      {
        type: "resolved",
        result: {
          kind: "known",
          barcode: "1",
          food: cream,
          variant: null,
          productName: null,
          packSize: null,
        },
      },
      { type: "read", barcode: "1" },
    ]);
    expect(step.state.sheet).toEqual({ kind: "empty" });
    expect(step.sent).toEqual(["cream×1", "cream×1"]);
    expect(step.state.session).toHaveLength(1);
    expect(step.state.session[0]).toMatchObject({
      units: 2,
      expiresOn: "2026-12-11",
      estimated: true,
      commands: ["cmd-1", "cmd-2"],
    });
  });

  it("remembers which adds were on the shopping list", () => {
    let counter = 0;
    const context = {
      locations,
      today: "2026-12-04",
      newId: () => `cmd-${++counter}`,
      now: () => "2026-12-04T18:00:00+01:00",
      listedFoodIds: new Set([milk.id]),
    };
    const listed = unpack(initialUnpack, { type: "add_now", food: milk, units: 1 }, context);
    const other = unpack(listed.state, { type: "add_now", food: cream, units: 1 }, context);
    expect(other.state.session.map((e) => e.fromList)).toEqual([true, false]);
  });

  it("marks an add estimated until someone sets a real date", () => {
    let counter = 0;
    const context = {
      locations,
      today: "2026-12-04",
      newId: () => `cmd-${++counter}`,
      now: () => "2026-12-04T18:00:00+01:00",
    };
    const estimate = unpack(
      unpack(initialUnpack, { type: "pick", food: milk }, context).state,
      { type: "commit" },
      context,
    );
    expect(estimate.send[0]).toMatchObject({ expires_on: "2026-12-11", estimated: true });
    const typed = run([
      { type: "pick", food: milk },
      { type: "set_expiry", expiresOn: "2026-12-20", dateKind: "best_before" },
      { type: "commit" },
    ]);
    expect(typed.state.session[0]).toMatchObject({ expiresOn: "2026-12-20", estimated: false });
  });

  it("sets a real date for an added row by moving its lot", () => {
    let counter = 0;
    const context = {
      locations,
      today: "2026-12-04",
      newId: () => `cmd-${++counter}`,
      now: () => "2026-12-04T18:00:00+01:00",
    };
    const added = unpack(initialUnpack, { type: "add_now", food: milk, units: 1 }, context).state;
    const step = unpack(
      added,
      { type: "set_date", entryId: "cmd-1", expiresOn: "2026-12-09", dateKind: "use_by" },
      context,
    );
    expect(step.send).toEqual([
      expect.objectContaining({
        type: "set_expiry",
        lot: { food_id: "milk", location_id: "fridge", expires_on: "2026-12-11", variant: null },
        expires_on: "2026-12-09",
        date_kind: "use_by",
      }),
    ]);
    expect(step.state.session[0]).toMatchObject({
      expiresOn: "2026-12-09",
      estimated: false,
      commands: ["cmd-1", "cmd-2"],
    });
  });

  it("sends what an add depends on first, and closes the unknown code", () => {
    const create: Command = {
      type: "create_food",
      id: "food-1",
      occurred_at: "2026-12-04T18:00:00+01:00",
      name: "Feldsalat",
      category: "vegetables",
      location_kind: "fridge",
    };
    const { sent, state } = run([
      { type: "read", barcode: "9" },
      { type: "resolved", result: { kind: "unknown", barcode: "9", productName: null } },
      {
        type: "add_now",
        food: milk,
        units: 1,
        barcode: "9",
        before: [create],
      },
    ]);
    expect(sent).toEqual(["create_food:", "milk×1", "link_barcode:milk"]);
    expect(state.sheet).toEqual({ kind: "empty" });
  });

  it("saves the open item when the next package is scanned", () => {
    const { state, sent } = run([
      { type: "read", barcode: "1" },
      {
        type: "resolved",
        result: {
          kind: "suggested",
          barcode: "1",
          food: cream,
          variant: null,
          productName: null,
          packSize: null,
        },
      },
      { type: "read", barcode: "2" },
    ]);
    expect(sent).toEqual(["cream×1", "link_barcode:cream"]);
    expect(state.sheet).toEqual({ kind: "resolving", barcode: "2" });
    expect(addedCount(state.session)).toBe(1);
  });

  it("adds and clears the draft, and undo takes the item out of the count", () => {
    const { state, sent } = run([
      { type: "pick", food: milk },
      { type: "set_units", units: 2 },
      { type: "commit" },
      { type: "undo", entryId: "cmd-1" },
    ]);
    expect(sent).toEqual(["milk×2"]);
    expect(state.sheet).toEqual({ kind: "empty" });
    expect(state.session).toHaveLength(1);
    expect(addedCount(state.session)).toBe(0);
  });

  it("keeps the barcode when the user picks another food for an unknown code", () => {
    const { state } = run([
      { type: "read", barcode: "9" },
      { type: "resolved", result: { kind: "unknown", barcode: "9", productName: null } },
      { type: "pick", food: milk },
    ]);
    expect(state.sheet).toMatchObject({
      kind: "draft",
      draft: { food: { id: "milk" }, barcode: "9" },
    });
  });

  it("re-predicts the date for another location until the user sets one", () => {
    const moved = run([
      { type: "pick", food: milk },
      { type: "set_location", location: locations[1] as Location },
    ]);
    expect(moved.state.sheet).toMatchObject({ draft: { expiresOn: "2027-03-04" } });
    const kept = run([
      { type: "pick", food: milk },
      { type: "set_expiry", expiresOn: "2026-12-07", dateKind: "best_before" },
      { type: "set_location", location: locations[1] as Location },
    ]);
    expect(kept.state.sheet).toMatchObject({ draft: { expiresOn: "2026-12-07" } });
  });

  it("adds a shopping list food in one tap without touching the open sheet", () => {
    const { state, sent } = run([
      { type: "pick", food: cream },
      { type: "quick_add", food: milk, shoppingItem: listed("Milch", "milk", 2) },
    ]);
    expect(sent).toEqual(["milk×2"]);
    expect(state.session[0]?.food.id).toBe("milk");
    expect(state.sheet).toMatchObject({ draft: { food: { id: "cream" } } });
  });

  it("takes a typed list entry off the list when its food is added, and undo puts it back", () => {
    const { sent, state } = run([
      { type: "pick", food: milk, shoppingItem: listed("Milch vom Bauern", null) },
      { type: "commit" },
    ]);
    expect(sent).toEqual(["milk×1", "shopping_remove:Milch vom Bauern"]);
    expect(state.session[0]).toMatchObject({ id: "cmd-1", commands: ["cmd-1", "cmd-2"] });
  });

  it("links a scanned code to the chosen food unless the server already knows it", () => {
    const suggested = run([
      { type: "read", barcode: "1" },
      {
        type: "resolved",
        result: {
          kind: "suggested",
          barcode: "1",
          food: cream,
          variant: null,
          productName: null,
          packSize: null,
        },
      },
      { type: "commit" },
    ]);
    expect(suggested.sent).toEqual(["cream×1", "link_barcode:cream"]);
    const known = run([
      { type: "read", barcode: "1" },
      {
        type: "resolved",
        result: {
          kind: "known",
          barcode: "1",
          food: cream,
          variant: null,
          productName: null,
          packSize: null,
        },
      },
    ]);
    expect(known.sent).toEqual(["cream×1"]);
  });

  it("adds a known code with its remembered variety, and links a changed one again", () => {
    const pudding = food("pudding", "Proteinpudding", "best_before", { fridge: 14 });
    const known = {
      kind: "known",
      barcode: "1",
      food: pudding,
      productName: null,
      packSize: null,
    } as const;
    const remembered = run([
      { type: "read", barcode: "1" },
      { type: "resolved", result: { ...known, variant: "Schoko" } },
      { type: "read", barcode: "1" },
    ]);
    const changed = run([
      { type: "read", barcode: "2" },
      { type: "resolved", result: { ...known, barcode: "2", kind: "suggested", variant: null } },
      { type: "set_variant", variant: "  Vanille " },
      { type: "commit" },
    ]);
    const unchanged = run([
      { type: "read", barcode: "2" },
      { type: "resolved", result: { ...known, barcode: "2", kind: "suggested", variant: null } },
      { type: "set_variant", variant: "Vanille" },
      { type: "pick", food: milk },
      { type: "commit" },
    ]);

    expect(remembered.sent).toEqual(["pudding×1 Schoko", "pudding×1 Schoko"]);
    expect(remembered.state.session[0]).toMatchObject({ variant: "Schoko", units: 2 });
    expect(changed.sent).toEqual(["pudding×1 Vanille", "link_barcode:pudding Vanille"]);
    expect(unchanged.sent).toEqual(["milk×1", "link_barcode:milk"]);
  });

  it("names a spice added without a variety, and links its code with the name", () => {
    const spices = { ...food("spices", "Gewürze", "best_before", {}), needsVariant: true };
    const scanned = {
      kind: "suggested",
      barcode: "1",
      food: spices,
      variant: null,
      productName: null,
      packSize: null,
    } as const;
    const added = run([
      { type: "read", barcode: "1" },
      { type: "resolved", result: scanned },
      { type: "commit" },
    ]);
    const [entry] = added.state.session;
    expect(entry && variantMissing(entry.food, entry.variant)).toBe(true);

    const named = run([
      { type: "read", barcode: "1" },
      { type: "resolved", result: scanned },
      { type: "commit" },
      { type: "set_entry_variant", entryId: "cmd-1", variant: " Zimt " },
    ]);

    expect(named.sent).toEqual([
      "spices×1",
      "link_barcode:spices",
      "set_variant: Zimt",
      "link_barcode:spices Zimt",
    ]);
    const [renamed] = named.state.session;
    expect(renamed).toMatchObject({ variant: "Zimt", commands: ["cmd-1", "cmd-3"] });
    expect(renamed && variantMissing(renamed.food, renamed.variant)).toBe(false);
    expect(named.send[0]).toMatchObject({
      type: "set_variant",
      lot: { food_id: "spices", location_id: "fridge", variant: null },
      variant: "Zimt",
    });
  });

  it("asks for the variety only of a food whose varieties tell its lots apart", () => {
    expect(variantMissing({ ...milk, needsVariant: true }, "  ")).toBe(true);
    expect(variantMissing({ ...milk, needsVariant: true }, "Zimt")).toBe(false);
    expect(variantMissing(milk, null)).toBe(false);
  });

  it("counts a receipt's adds with the session's and undoes them one at a time", () => {
    const fromReceipt = run([
      { type: "quick_add", food: milk, shoppingItem: listed("Milch", "milk", 2) },
      { type: "quick_add", food: cream, shoppingItem: listed("Sahne", "cream", 3) },
    ]).state.session.map((entry, i) => ({ ...entry, id: `receipt-${i}` }));
    const { state, sent } = run([
      { type: "pick", food: milk },
      { type: "commit" },
      { type: "added", entries: fromReceipt },
      { type: "undo", entryId: "receipt-0" },
    ]);
    expect(sent).toEqual(["milk×1"]);
    expect(state.session.map((entry) => entry.food.id)).toEqual(["milk", "milk", "cream"]);
    expect(addedCount(state.session)).toBe(4);
  });

  it("ignores a late lookup for a code that is no longer on the sheet", () => {
    const { state } = run([
      { type: "read", barcode: "1" },
      { type: "pick", food: milk },
      {
        type: "resolved",
        result: {
          kind: "known",
          barcode: "1",
          food: cream,
          variant: null,
          productName: null,
          packSize: null,
        },
      },
    ]);
    expect(state.sheet).toMatchObject({ draft: { food: { id: "milk" } } });
  });

  describe("a food counted by the piece", () => {
    const eggs = { ...food("eggs", "Eier", "best_before", { fridge: 21 }), packSize: 10 };
    const sentAdds = (step: UnpackStep) =>
      step.send.flatMap((c) => (c.type === "add" ? [[c.units, c.pack_size]] : []));

    it("adds the pieces of the code's own pack, and a repeat adds another pack", () => {
      const step = run([
        { type: "read", barcode: "1" },
        {
          type: "resolved",
          result: {
            kind: "known",
            barcode: "1",
            food: eggs,
            variant: null,
            productName: null,
            packSize: 6,
          },
        },
        { type: "read", barcode: "1" },
      ]);
      expect(step.sent).toEqual(["eggs×6", "eggs×6"]);
      expect(sentAdds(step)).toEqual([[6, 6]]);
      expect(step.state.session[0]).toMatchObject({ units: 2, packSize: 6 });
      expect(addedCount(step.state.session)).toBe(2);
    });

    it("starts at the pack the product names and remembers a changed one for the code", () => {
      const opened = run([
        { type: "read", barcode: "1" },
        {
          type: "resolved",
          result: {
            kind: "suggested",
            barcode: "1",
            food: eggs,
            variant: null,
            productName: null,
            packSize: 6,
          },
        },
      ]);
      expect(opened.state.sheet).toMatchObject({ draft: { packSize: 6, units: 1 } });
      const { state, send } = run([{ type: "set_pack_size", packSize: 4 }, { type: "commit" }], {
        ...opened.state,
      });
      expect(state.session[0]).toMatchObject({ packSize: 4 });
      expect(send).toEqual([
        expect.objectContaining({ type: "add", units: 4, pack_size: 4 }),
        expect.objectContaining({ type: "link_barcode", food_id: "eggs", pack_size: 4 }),
      ]);
    });

    it("relinks a known code whose pack size changed", () => {
      const { send } = run([
        { type: "read", barcode: "1" },
        {
          type: "resolved",
          result: {
            kind: "known",
            barcode: "1",
            food: eggs,
            variant: null,
            productName: null,
            packSize: null,
          },
        },
      ]);
      expect(send).toEqual([
        expect.objectContaining({ type: "add", units: 10, pack_size: 10 }),
        expect.objectContaining({ type: "link_barcode", pack_size: 10 }),
      ]);
    });

    it("multiplies packs without a code by the food's pack", () => {
      const step = run([
        { type: "quick_add", food: eggs, shoppingItem: listed("Eier", "eggs", 2) },
      ]);
      expect(sentAdds(step)).toEqual([[20, 10]]);
    });

    it("leaves the pack size of other foods alone", () => {
      const { state } = run([
        { type: "pick", food: milk },
        { type: "set_pack_size", packSize: 4 },
      ]);
      expect(state.sheet).toMatchObject({ draft: { packSize: null } });
    });
  });

  it("merges duplicate manual adds when food, location, expiry, and variant match", () => {
    const { state } = run([
      { type: "pick", food: milk },
      { type: "commit" },
      { type: "pick", food: milk },
      { type: "set_units", units: 2 },
      { type: "commit" },
    ]);
    expect(state.session).toHaveLength(1);
    expect(state.session[0]).toMatchObject({ food: milk, units: 3 });
    expect(state.session[0]?.commands).toHaveLength(2);
  });

  it("keeps manual adds separate when expiry or variant differs", () => {
    const { state } = run([
      { type: "pick", food: milk },
      { type: "set_variant", variant: "Bio" },
      { type: "commit" },
      { type: "pick", food: milk },
      { type: "set_variant", variant: "Hafer" },
      { type: "commit" },
      { type: "pick", food: milk },
      { type: "set_variant", variant: "Bio" },
      { type: "set_expiry", expiresOn: "2026-12-20", dateKind: "best_before" },
      { type: "commit" },
    ]);
    expect(state.session).toHaveLength(3);
  });

  describe("unpacking from the shopping basket", () => {
    const eggs: FoodChoice = {
      ...food("eggs", "Eier", "best_before", { fridge: 21 }),
      packSize: 10,
    };

    it("stages basket foods without sending commands until confirmed", () => {
      const staged = run([
        {
          type: "stage_basket",
          items: [
            { food: milk, shoppingItem: listed("Milch", "milk", 2) },
            { food: eggs, shoppingItem: listed("Eier", "eggs", 1) },
          ],
        },
      ]);
      expect(staged.send).toEqual([]);
      expect(staged.state.session).toHaveLength(2);
      expect(staged.state.session[0]).toMatchObject({ food: milk, units: 2, staged: true });
      expect(staged.state.session[1]).toMatchObject({ food: eggs, units: 1, staged: true });

      const firstId = staged.state.session[0]?.id ?? "";
      const edited = run([
        {
          type: "stage_basket",
          items: [{ food: milk, shoppingItem: listed("Milch", "milk", 2) }],
        },
        { type: "edit_entry", entryId: firstId },
        { type: "set_units", units: 3 },
        { type: "set_expiry", expiresOn: "2026-12-20", dateKind: "best_before" },
        { type: "commit" },
      ]);
      expect(edited.send).toEqual([]);
      expect(edited.state.session).toHaveLength(1);
      expect(edited.state.session[0]).toMatchObject({
        food: milk,
        units: 3,
        expiresOn: "2026-12-20",
        estimated: false,
        staged: true,
      });
    });

    it("commits staged foods and clears checked non-food basket items on confirm", () => {
      const nonFood = listed("Klopapier", null, 1);
      const step = run([
        {
          type: "stage_basket",
          items: [
            { food: milk, shoppingItem: listed("Milch", "milk", 2) },
            { food: eggs, shoppingItem: listed("Eier", "eggs", 1) },
          ],
        },
        { type: "commit_staged", clearItems: [nonFood] },
      ]);
      expect(step.send).toEqual([
        expect.objectContaining({ type: "add", food_id: "milk", units: 2 }),
        expect.objectContaining({ type: "add", food_id: "eggs", units: 10, pack_size: 10 }),
        expect.objectContaining({ type: "shopping_remove", text: "Klopapier" }),
      ]);
      expect(step.state.session.every((e) => !e.staged && e.commands.length > 0)).toBe(true);
    });

    it("does not emit an extra shopping_remove when a generic basket item is given a variant", () => {
      const staged = run([
        {
          type: "stage_basket",
          items: [{ food: milk, shoppingItem: listed("Milch", "milk", 3) }],
        },
      ]);
      const id = staged.state.session[0]?.id ?? "";
      const step = run([
        {
          type: "stage_basket",
          items: [{ food: milk, shoppingItem: listed("Milch", "milk", 3) }],
        },
        { type: "edit_entry", entryId: id },
        { type: "set_units", units: 1 },
        { type: "set_variant", variant: "Hafer" },
        { type: "commit" },
        { type: "commit_staged" },
      ]);
      expect(step.send).toEqual([
        expect.objectContaining({ type: "add", food_id: "milk", units: 1, variant: "Hafer" }),
      ]);
    });

    it("reverts only the merged units when undoing a repeat add", () => {
      const step = run([
        { type: "pick", food: milk },
        { type: "commit" },
        { type: "pick", food: milk },
        { type: "set_units", units: 2 },
        { type: "commit" },
      ]);
      const entry = step.state.session[0];
      expect(entry?.units).toBe(3);
      const lastCmd = entry?.commands.at(-1) ?? "";
      const reverted = run([
        { type: "pick", food: milk },
        { type: "commit" },
        { type: "pick", food: milk },
        { type: "set_units", units: 2 },
        { type: "commit" },
        { type: "revert", entryId: entry?.id ?? "", commandIds: [lastCmd], units: 2 },
      ]);
      expect(reverted.state.session[0]).toMatchObject({ units: 1, undone: false });
      expect(reverted.state.session[0]?.commands).toHaveLength(1);
    });
  });
});

describe("fixing what a code added", () => {
  const context = () => {
    let counter = 0;
    return {
      locations,
      today: "2026-12-04",
      newId: () => `cmd-${++counter}`,
      now: () => "2026-12-04T18:00:00+01:00",
    };
  };
  function sentBy(events: UnpackEvent[]): { state: UnpackState; sent: Command[] } {
    const ctx = context();
    let state = initialUnpack;
    const sent: Command[] = [];
    for (const event of events) {
      const step = unpack(state, event, ctx);
      state = step.state;
      sent.push(...step.send);
    }
    return { state, sent };
  }
  const scanned = (kind: "known" | "suggested"): UnpackEvent[] => [
    { type: "read", barcode: "4001513000613" },
    {
      type: "resolved",
      result: {
        kind,
        barcode: "4001513000613",
        food: cream,
        variant: null,
        productName: null,
        packSize: null,
      },
    },
  ];

  it("adds a scanned lot with its code, so the lot can be fixed later", () => {
    const { sent } = sentBy(scanned("known"));

    expect(sent).toMatchObject([{ type: "add", food_id: "cream", barcode: "4001513000613" }]);
  });

  it("links a confirmed barcode as the member's choice, whether they kept the suggestion or picked another food", () => {
    const confirmed = sentBy([...scanned("suggested"), { type: "commit" }]).sent;
    const picked = sentBy([
      ...scanned("suggested"),
      { type: "pick", food: milk },
      { type: "commit" },
    ]).sent;

    expect(confirmed.find((c) => c.type === "link_barcode")).toMatchObject({
      food_id: "cream",
      picked: true,
    });
    expect(picked.find((c) => c.type === "link_barcode")).toMatchObject({
      food_id: "milk",
      picked: true,
    });
  });

  it("offers a fix only for a row a remembered code added unseen", () => {
    expect(sentBy(scanned("known")).state.session[0]?.remembered).toBe(true);
    expect(sentBy([...scanned("suggested"), { type: "commit" }]).state.session[0]?.remembered).toBe(
      false,
    );
  });

  it("moves the row's lot to the picked food, and undo puts the row back", () => {
    const added = sentBy(scanned("known")).state.session[0];
    if (!added) throw new Error("nothing added");
    const { state, sent } = sentBy([
      ...scanned("known"),
      { type: "set_entry_food", entryId: added.id, food: milk },
    ]);

    expect(sent.at(-1)).toMatchObject({
      type: "set_food",
      lot: { food_id: "cream", location_id: "fridge", expires_on: "2026-12-11", variant: null },
      food_id: "milk",
    });
    expect(state.session[0]).toMatchObject({ food: milk, remembered: false });
    expect(state.session[0]?.commands).toEqual([added.id, sent.at(-1)?.id]);
    const back = unpack(state, { type: "restore_entry", entry: added }, context());
    expect(back.state.session[0]).toEqual(added);
    expect(back.send).toEqual([]);
  });

  it("preserves unknown scan hints on the sheet and saves variant on add_now or pick", () => {
    const resolved = run([
      { type: "read", barcode: "5449000054227" },
      {
        type: "resolved",
        result: {
          kind: "unknown",
          barcode: "5449000054227",
          productName: "Coca-Cola Zero 1L",
          suggestedCategory: "beverages",
          suggestedName: "Coca-Cola",
          suggestedVariant: "Zero",
        },
      },
    ]);
    expect(resolved.state.sheet).toEqual({
      kind: "unknown",
      barcode: "5449000054227",
      productName: "Coca-Cola Zero 1L",
      suggestedCategory: "beverages",
      suggestedName: "Coca-Cola",
      suggestedVariant: "Zero",
    });

    const added = run(
      [
        {
          type: "add_now",
          food: milk,
          units: 1,
          barcode: "5449000054227",
          variant: "Zero",
        },
      ],
      resolved.state,
    );
    expect(added.state.sheet).toEqual({ kind: "empty" });
    expect(added.sent).toEqual(["milk×1 Zero", "link_barcode:milk Zero"]);

    const picked = run([{ type: "pick", food: milk }], resolved.state);
    expect(picked.state.sheet).toMatchObject({
      kind: "draft",
      draft: { food: { id: "milk" }, barcode: "5449000054227", variant: "Zero" },
    });
  });

  it("keeps packSize when add_now restores a removed piece-counted item", () => {
    const pieceFood: FoodChoice = { ...milk, id: "eggs", packSize: 10 };
    const { state, sent } = sentBy([
      {
        type: "add_now",
        food: pieceFood,
        units: 2,
        packSize: 6,
      },
    ]);
    expect(state.session[0]).toMatchObject({ units: 2, packSize: 6 });
    expect(sent).toMatchObject([{ type: "add", food_id: "eggs", units: 12, pack_size: 6 }]);
  });
});

describe("purchase commands", () => {
  it("keeps packs whole across command limits and tracks every part for undo", () => {
    const eggs = { ...milk, id: "eggs", packSize: 10 };
    const normal = run([{ type: "add_now", food: eggs, units: 100 }]);
    const staged = run([
      { type: "stage_basket", items: [{ food: eggs, shoppingItem: listed("Eggs", "eggs", 100) }] },
      { type: "commit_staged" },
    ]);
    for (const { state, send } of [normal, staged]) {
      expect(send).toMatchObject([
        { units: 990, pack_size: 10 },
        { units: 10, pack_size: 10 },
      ]);
      expect(state.session[0]?.commands).toEqual(send.map((c) => c.id));
    }
  });

  it("retains receipt text and exact unit price when editing an unpacked row", () => {
    const original = run([{ type: "add_now", food: milk, units: 1 }]).state.session[0];
    if (!original) throw new Error("nothing added");
    const entry = {
      ...original,
      receiptText: "MILCH",
      unitPriceCents: 115,
      shoppingItems: [listed("Vollmilch", null), listed("Frischmilch", null)],
    };
    const restored = run([{ type: "re_add", entry }]);
    expect(restored.send).toMatchObject([
      { type: "add", receipt_text: "MILCH", unit_price_cents: 115 },
      { type: "shopping_remove", text: "Vollmilch" },
      { type: "shopping_remove", text: "Frischmilch" },
    ]);
    const result = run([
      { type: "added", entries: [entry] },
      { type: "edit_entry", entryId: "cmd-1" },
      { type: "set_units", units: 2 },
      { type: "commit" },
    ]);
    expect(result.send[0]).toMatchObject({
      units: 2,
      receipt_text: "MILCH",
      unit_price_cents: 115,
    });
  });
});

describe("frozen product detection and default location", () => {
  const broccoli = food("broccoli", "Brokkoli", "best_before", { fridge: 5, freezer: 240 });

  it("detects frozen indicators in German and English product lines", () => {
    for (const line of [
      "ja! Broccoli Röschen tiefgefroren 1kg",
      "BIO TK KAISERG.",
      "Tiefkühl-Erbsen 750g",
      "Tiefkuehlgemuese",
      "Tiefgekühlte Beeren",
      "TK-Broccoli",
      "Frozen Peas",
      "BROCCOLI FROZEN",
      "Erdbeeren gefroren",
    ]) {
      expect(isFrozenProductName(line), line).toBe(true);
    }
  });

  it("does not false-match fresh items, piece counts, or words containing tk", () => {
    for (const line of [
      "BROCCOLI 500G ST.",
      "2 Stk",
      "KART.FESTKOCHEND",
      "KARTOFFELN FESTK.",
      "Erdbeeren gefriergetrocknet",
      "OBSTKUCHEN",
      "",
      null,
      undefined,
    ]) {
      expect(isFrozenProductName(line), String(line)).toBe(false);
    }
  });

  it("selects the household freezer for frozen lines and falls back when none exists", () => {
    expect(
      locationForPrinted(broccoli, "ja! Broccoli Röschen tiefgefroren 1kg", locations).id,
    ).toBe("freezer");
    expect(locationForPrinted(broccoli, "BIO TK KAISERG.", locations).id).toBe("freezer");
    expect(locationForPrinted(broccoli, "BROCCOLI 500G ST.", locations).id).toBe("fridge");

    const noFreezer = locations.filter((l) => l.kind !== "freezer");
    expect(
      locationForPrinted(broccoli, "ja! Broccoli Röschen tiefgefroren 1kg", noFreezer).id,
    ).toBe("fridge");

    const twoFreezers: Location[] = [
      ...locations,
      { id: "chest", name: "Gefriertruhe", kind: "freezer" },
    ];
    const chestBroccoli: FoodChoice = { ...broccoli, defaultLocationId: "chest" };
    expect(
      locationForPrinted(chestBroccoli, "ja! Broccoli Röschen tiefgefroren 1kg", twoFreezers).id,
    ).toBe("chest");
  });
});

describe("the storage question", () => {
  const today = "2026-12-04";
  const pantry = locations[2] as Location;
  const broccoli = food("broccoli", "Brokkoli", "best_before", {
    fridge: 5,
    freezer: 240,
    pantry: 240,
  });
  const open = (state: UnpackState) => {
    if (state.sheet.kind !== "draft") throw new Error("no draft open");
    return state.sheet.draft;
  };
  const asked = (events: UnpackEvent[], places: readonly Location[] = locations) =>
    storageQuestion(open(run(events).state), places, today);
  const inPantry: UnpackEvent[] = [
    { type: "pick", food: broccoli },
    { type: "set_location", location: pantry },
  ];

  it("asks fridge or freezer for short-lived food estimated months out", () => {
    expect(asked(inPantry)).toEqual({ fridge: locations[0], freezer: locations[1] });
  });

  it("re-estimates the date from the answer, which settles the question", () => {
    const fridge = run([...inPantry, { type: "set_location", location: locations[0] as Location }]);
    expect(open(fridge.state).expiresOn).toBe("2026-12-09");
    expect(storageQuestion(open(fridge.state), locations, today)).toBeNull();
    const freezer = run([
      ...inPantry,
      { type: "set_location", location: locations[1] as Location },
    ]);
    expect(open(freezer.state).expiresOn).toBe("2027-08-01");
    expect(storageQuestion(open(freezer.state), locations, today)).toBeNull();
  });

  it("never questions a date someone set", () => {
    const printed: UnpackEvent = {
      type: "set_expiry",
      expiresOn: "2027-08-01",
      dateKind: "best_before",
    };
    expect(asked([...inPantry, printed])).toBeNull();
    const state = run([{ type: "pick", food: broccoli }, printed, ...inPantry.slice(1)]).state;
    expect(open(state).expiresOn).toBe("2027-08-01");
    expect(storageQuestion(open(state), locations, today)).toBeNull();
  });

  it("never questions a shelf life the household fixed", () => {
    const fixed: FoodChoice = {
      ...broccoli,
      predictions: {
        ...broccoli.predictions,
        pantry: { fixed: 240, learned: null, built_in: null },
      },
    };
    expect(asked([{ type: "pick", food: fixed }, inPantry[1] as UnpackEvent])).toBeNull();
    const learned: FoodChoice = {
      ...broccoli,
      predictions: {
        ...broccoli.predictions,
        pantry: { fixed: null, learned: { days: 240, count: 1 }, built_in: null },
      },
    };
    expect(asked([{ type: "pick", food: learned }, inPantry[1] as UnpackEvent])).not.toBeNull();
  });

  it("stays quiet for an estimate under 90 days", () => {
    const shortPantry = food("broccoli", "Brokkoli", "best_before", { fridge: 5, pantry: 89 });
    expect(asked([{ type: "pick", food: shortPantry }, inPantry[1] as UnpackEvent])).toBeNull();
    const ninety = food("broccoli", "Brokkoli", "best_before", { fridge: 5, pantry: 90 });
    expect(asked([{ type: "pick", food: ninety }, inPantry[1] as UnpackEvent])).not.toBeNull();
  });

  it("stays quiet for food that keeps more than a week in the fridge", () => {
    const sevenDays = food("cauliflower", "Blumenkohl", "best_before", { fridge: 7, pantry: 120 });
    const eightDays = food("pasta", "Nudeln", "best_before", { fridge: 8, pantry: 700 });
    expect(asked([{ type: "pick", food: sevenDays }, inPantry[1] as UnpackEvent])).not.toBeNull();
    expect(asked([{ type: "pick", food: eightDays }, inPantry[1] as UnpackEvent])).toBeNull();
  });

  it("stays quiet in the freezer, and without both a fridge and a freezer to pick", () => {
    expect(
      asked([
        { type: "pick", food: broccoli },
        { type: "set_location", location: locations[1] as Location },
      ]),
    ).toBeNull();
    expect(asked(inPantry, [locations[0] as Location, pantry])).toBeNull();
    expect(asked(inPantry, [locations[1] as Location, pantry])).toBeNull();
  });
});
