import { describe, expect, it } from "vitest";
import merges from "../../../shared/shopping-merges.json";
import type { Lot } from "./apply";
import type { FoodFacts } from "./map";
import {
  applyAll,
  applyCommand,
  type OptimisticContext,
  prepareBatch,
  snapshot,
} from "./optimistic";
import type { ApiStock, Command } from "./speis";

const ANNA = "00000000-0000-4000-8000-00000000000a";
const BEN = "00000000-0000-4000-8000-00000000000b";
const FRIDGE = "loc-fridge";
const at = "2026-12-04T18:00:00+01:00";
const key = { food_id: "milk", location_id: FRIDGE, expires_on: "2026-12-08" };
const lot: Lot = {
  ...key,
  units: 1,
  level: "full",
  date_kind: "best_before",
  opened_on: null,
  needs_review: false,
  estimated: false,
  added_by: ANNA,
  added_at: at,
  last_confirmed_at: at,
  last_confirmed_by: ANNA,
};

function context(snapshots = new Map(), facts: Partial<FoodFacts> = {}): OptimisticContext {
  const milk = {
    minQuantity: 1,
    packSize: null,
    predictions: { [FRIDGE]: { fixed: null, learned: null, built_in: 7 } },
    ...facts,
  };
  return { actor: ANNA, foods: new Map([["milk", milk]]), snapshots };
}

const add: Command = {
  type: "add",
  id: "c-add",
  occurred_at: at,
  food_id: "milk",
  location_id: FRIDGE,
  expires_on: "2026-12-08",
  date_kind: "best_before",
  units: 2,
};
const eat: Command = { type: "use_up", id: "c-eat", occurred_at: at, lot: key, units: 1 };

describe("applyCommand", () => {
  it("remembers the day food goes into one of the household's freezers", () => {
    const freezers = new Set(["loc-freezer"]);
    const move: Command = {
      type: "move",
      id: "c-move",
      occurred_at: at,
      lot: key,
      to_location_id: "loc-freezer",
    };
    const days = (known: OptimisticContext) =>
      applyCommand({ lots: [lot], shopping: [], trips: [] }, move, known).lots.map(
        (each) => each.frozen_on,
      );

    expect(days({ ...context(), freezers })).toEqual(["2026-12-04"]);
    // A phone that has not loaded the places yet leaves the day to the server.
    expect(days(context())).toEqual([null]);
  });

  it("only restocks consumed groceries", () => {
    const home = { lots: [lot], shopping: [], trips: [] };
    for (const type of ["discard", "gone"] as const)
      expect(applyCommand(home, { ...eat, type }, context()).shopping).toEqual([]);
    expect(applyCommand(home, eat, context(new Map(), { category: "leftovers" })).shopping).toEqual(
      [],
    );
    const consumed = applyCommand(home, eat, context());
    const stop: Command = {
      type: "set_min_quantity",
      id: "stop",
      food_id: "milk",
      occurred_at: at,
      min_quantity: 0,
      remove_auto: true,
    };
    const off = applyCommand(consumed, stop, context());
    expect(off.shopping).toEqual([]);
    expect(
      applyCommand(
        off,
        { type: "undo", event_id: "stop", id: "undo", occurred_at: at },
        context(new Map([["stop", snapshot(consumed, off)]])),
      ),
    ).toEqual(consumed);
  });

  it("projects each check with the minimum in force at that point in the outbox", () => {
    const home = { lots: [{ ...lot, units: 2 }], shopping: [], trips: [] };
    const check: Command = {
      type: "check_stock",
      id: "count",
      occurred_at: at,
      food_id: "milk",
      edits: [{ lot: key, eaten: 1 }],
    };
    const raise: Command = {
      ...check,
      id: "raise",
      edits: [{ lot: key }],
      minimum: { previous: 1, quantity: 4 },
      purchase: { action: "skip", packs: 1 },
    };
    expect(applyAll(home, [check, raise], context()).shopping).toEqual([]);
    expect(applyAll(home, [raise, check], context()).shopping).toMatchObject([{ quantity: 3 }]);
  });

  it("preserves a newer sighting on check_stock while still applying quantity edits", () => {
    const newer: Lot = {
      ...lot,
      units: 2,
      last_confirmed_at: "2026-12-06T12:00:00+01:00",
      last_confirmed_by: BEN,
    };
    const base = { lots: [newer], shopping: [], trips: [] };
    const earlier = "2026-12-04T18:30:00+01:00";

    const partialRemoval = applyCommand(
      base,
      {
        type: "check_stock",
        id: "c-remove",
        occurred_at: earlier,
        food_id: key.food_id,
        edits: [{ lot: key, gone: 1 }],
      },
      context(),
    );
    expect(partialRemoval.lots).toEqual([{ ...newer, units: 1 }]);

    const recount = applyCommand(
      base,
      {
        type: "check_stock",
        id: "c-recount",
        occurred_at: earlier,
        food_id: key.food_id,
        edits: [{ lot: key }],
      },
      context(),
    );
    expect(recount.lots).toEqual([newer]);

    const increase = applyCommand(
      base,
      {
        type: "check_stock",
        id: "c-inc",
        occurred_at: earlier,
        food_id: key.food_id,
        edits: [{ lot: key, increase: 1 }],
      },
      context(),
    );
    expect(increase.lots).toEqual([{ ...newer, units: 3 }]);

    const later = "2026-12-07T09:00:00+01:00";
    const newerCheck = applyCommand(
      base,
      {
        type: "check_stock",
        id: "c-newer",
        occurred_at: later,
        food_id: key.food_id,
        edits: [{ lot: key, gone: 1 }],
      },
      context(),
    );
    expect(newerCheck.lots).toEqual([
      { ...newer, units: 1, last_confirmed_at: later, last_confirmed_by: ANNA },
    ]);
  });

  it("takes minimum snapshots after earlier sends and earlier commands in the same batch", () => {
    const home = { lots: [lot], shopping: [], trips: [] };
    const pending: Command = {
      type: "set_min_quantity",
      id: "p",
      occurred_at: at,
      food_id: "milk",
      min_quantity: 2,
    };
    const commands = [
      { ...pending, id: "first", min_quantity: 3 },
      { ...pending, id: "second", min_quantity: 4 },
    ];
    const batch = prepareBatch(home, commands, context(), [pending]);
    expect(batch.map(({ before }) => before.minimum?.quantity)).toEqual([2, 3]);
    expect(batch[1]?.before.shopping[0]?.[1]?.quantity).toBe(2);
  });

  it("counts a skipped purchase without changing stock or the list", () => {
    const home = { lots: [lot], shopping: [], trips: [] };
    const skip: Command = {
      type: "avoid_duplicate",
      id: "c-skip",
      occurred_at: at,
      food_id: "milk",
    };
    expect(applyCommand(home, skip, context())).toBe(home);
  });

  it("does not restock a missing lot or let its undo erase a later add", () => {
    const empty = { lots: [], shopping: [], trips: [] };
    const after = applyCommand(empty, eat, context());
    expect(after).toEqual(empty);
    expect(snapshot(empty, after)).toEqual({ lots: [], shopping: [] });
  });

  it("undoing the second add in a batch keeps the first one", () => {
    const empty = { lots: [], shopping: [], trips: [] };
    const commands = [add, { ...add, id: "second" }];
    const batch = prepareBatch(empty, commands, context());
    const saved = new Map(batch.map(({ command, before }) => [command.id, before]));
    const undo: Command = { type: "undo", id: "u", event_id: "second", occurred_at: at };
    expect(applyAll(empty, [...commands, undo], context(saved))).toEqual(
      applyCommand(empty, add, context()),
    );
  });

  it("puts the last unit on the shopping list, and nothing with no minimum, like the server", () => {
    const after = applyCommand({ lots: [lot], shopping: [], trips: [] }, eat, context());
    expect(after.lots).toEqual([]);
    expect(after.shopping).toMatchObject([{ food_id: "milk", auto: true, quantity: 1 }]);
    expect(
      applyCommand(
        { lots: [lot], shopping: [], trips: [] },
        eat,
        context(new Map(), { minQuantity: 0 }),
      ).shopping,
    ).toEqual([]);
  });

  it("lists a food below its minimum for the difference, and an add takes it off", () => {
    const four = context(new Map(), { minQuantity: 4 });
    const home: ApiStock = { lots: [{ ...lot, units: 4 }], shopping: [], trips: [] };
    const eatTwo = applyCommand(home, { ...eat, units: 2 }, four);
    expect(eatTwo.shopping).toMatchObject([{ food_id: "milk", quantity: 2, auto: true }]);
    const eatOne = applyCommand(eatTwo, { ...eat, id: "c-eat-2" }, four);
    expect(eatOne.shopping).toMatchObject([{ quantity: 3 }]);
    expect(applyCommand(eatOne, { ...add, units: 3 }, four).shopping).toEqual([]);
  });

  it("raising the minimum tops up the list at once", () => {
    const after = applyCommand(
      { lots: [lot], shopping: [], trips: [] },
      { type: "set_min_quantity", id: "m", occurred_at: at, food_id: "milk", min_quantity: 4 },
      context(),
    );
    expect(after.shopping).toMatchObject([{ food_id: "milk", quantity: 3, auto: true }]);
  });

  it("keeps a manually edited quantity when automatic entries are recalculated", () => {
    const restock = applyCommand({ lots: [lot], shopping: [], trips: [] }, eat, context());
    for (const type of ["shopping_add", "shopping_set_quantity"] as const) {
      const updated = applyCommand(
        restock,
        { type, id: "edit", occurred_at: at, food_id: "milk", quantity: 2 },
        context(),
      );
      expect(updated.shopping).toMatchObject([{ auto: false }]);
    }
  });

  it("never lowers what the list already asks for", () => {
    const entry = {
      id: "s",
      food_id: "milk",
      text: null,
      quantity: 5,
      auto: false,
      added_by: ANNA,
      added_at: at,
      checked_at: at,
      checked_by: ANNA,
    };
    const home: ApiStock = { lots: [{ ...lot, units: 4 }], shopping: [entry], trips: [] };
    const after = applyCommand(home, { ...eat, units: 2 }, context(new Map(), { minQuantity: 4 }));
    expect(after.shopping).toEqual([entry]);
  });

  it("does not restock a nearly empty unit", () => {
    const home: ApiStock = { lots: [lot], shopping: [], trips: [] };
    const low: Command = {
      type: "set_level",
      id: "c-low",
      occurred_at: at,
      lot: key,
      level: "low",
    };
    const after = applyCommand(home, low, context());
    expect(after.shopping).toEqual([]);
    const undo: Command = { type: "undo", id: "u", occurred_at: at, event_id: "c-low" };
    expect(applyCommand(after, undo, context(new Map([["c-low", snapshot(home, after)]])))).toEqual(
      home,
    );
    const sealed = { ...lot, expires_on: "2026-12-20" };
    expect(
      applyCommand({ lots: [lot, sealed], shopping: [], trips: [] }, low, context()).shopping,
    ).toEqual([]);
  });

  it("leaves an entry in the basket alone", () => {
    const entry = {
      id: "s",
      food_id: "milk",
      text: null,
      quantity: 1,
      auto: false,
      added_by: ANNA,
      added_at: at,
      checked_at: at,
      checked_by: ANNA,
    };
    const home: ApiStock = { lots: [{ ...lot, units: 3 }], shopping: [entry], trips: [] };
    const after = applyCommand(home, { ...eat, units: 2 }, context(new Map(), { minQuantity: 3 }));
    expect(after.shopping).toEqual([entry]);
  });

  it("undo puts back what the list asked for before", () => {
    const four = context(new Map(), { minQuantity: 4 });
    const before = applyCommand(
      { lots: [{ ...lot, units: 4 }], shopping: [], trips: [] },
      eat,
      four,
    );
    expect(before.shopping).toMatchObject([{ quantity: 1 }]);
    const eatTwo: Command = { ...eat, id: "c-eat-2", units: 2 };
    const server = applyCommand(before, eatTwo, four);
    expect(server.shopping).toMatchObject([{ quantity: 3 }]);
    const undone = applyCommand(
      server,
      { type: "undo", id: "u", occurred_at: at, event_id: "c-eat-2" },
      context(new Map([["c-eat-2", snapshot(before, server)]]), { minQuantity: 4 }),
    );
    expect(undone).toEqual(before);
  });

  it("counts the minimum of a food counted by the piece in pieces, and buys packs", () => {
    const eggs = context(new Map(), { minQuantity: 10, packSize: 10 });
    const home: ApiStock = { lots: [{ ...lot, units: 13 }], shopping: [], trips: [] };
    expect(applyCommand(home, { ...eat, units: 3 }, eggs).shopping).toEqual([]);
    expect(applyCommand(home, { ...eat, units: 7 }, eggs).shopping).toMatchObject([
      { food_id: "milk", quantity: 1, auto: true },
    ]);
  });

  it("keeps pieces off the list by default while any are left", () => {
    const eggs = context(new Map(), { packSize: 10 });
    const home: ApiStock = { lots: [{ ...lot, units: 4 }], shopping: [], trips: [] };
    expect(applyCommand(home, { ...eat, units: 3 }, eggs).shopping).toEqual([]);
    expect(applyCommand(home, { ...eat, units: 4 }, eggs).shopping).toMatchObject([
      { quantity: 1 },
    ]);
  });

  it("sets quantity without moving the entry or adding a missing one", () => {
    const listed = applyAll(
      { lots: [], shopping: [], trips: [] },
      [
        { type: "shopping_add", id: "a", occurred_at: at, text: "Zwiebeln" },
        { type: "shopping_add", id: "b", occurred_at: at, text: "Eier" },
      ],
      context(),
    );
    const set = (text: string): Command => ({
      type: "shopping_set_quantity",
      id: `q-${text}`,
      occurred_at: at,
      text,
      quantity: 3,
    });
    const after = applyAll(listed, [set("zwiebeln"), set("Brot")], context());
    expect(after.shopping).toMatchObject([
      { text: "Zwiebeln", quantity: 3 },
      { text: "Eier", quantity: 1 },
    ]);
  });

  it("takes an added food off the shopping list, or lowers its quantity", () => {
    const listed: ApiStock = {
      lots: [],
      shopping: [
        {
          id: "s",
          food_id: "milk",
          text: null,
          quantity: 3,
          auto: false,
          added_by: ANNA,
          added_at: at,
          checked_at: null,
          checked_by: null,
        },
      ],
      trips: [],
    };
    expect(applyCommand(listed, add, context()).shopping).toMatchObject([{ quantity: 1 }]);
    expect(applyCommand(listed, { ...add, units: 3 }, context()).shopping).toEqual([]);
  });

  it("adds, checks and removes text entries case-insensitively", () => {
    const empty: ApiStock = { lots: [], shopping: [], trips: [] };
    const added = applyAll(
      empty,
      [
        { type: "shopping_add", id: "1", occurred_at: at, text: "Kerzen" },
        { type: "shopping_add", id: "2", occurred_at: at, text: "kerzen " },
        { type: "shopping_check", id: "3", occurred_at: at, text: "KERZEN" },
      ],
      context(),
    );
    expect(added.shopping).toMatchObject([{ text: "Kerzen", quantity: 2, checked_by: ANNA }]);
    const removed = applyCommand(
      added,
      { type: "shopping_remove", id: "4", occurred_at: at, text: "kerzen" },
      context(),
    );
    expect(removed.shopping).toEqual([]);
  });

  it("undoes a command the server already has from the snapshot taken before it", () => {
    const before: ApiStock = { lots: [lot], shopping: [], trips: [] };
    const server = applyCommand(before, eat, context());
    const saved = new Map([["c-eat", snapshot(before, server)]]);
    const undone = applyCommand(
      server,
      { type: "undo", id: "u", occurred_at: at, event_id: "c-eat" },
      context(saved),
    );
    expect(undone).toEqual(before);
  });

  it("marks an add without date and without prediction for review", () => {
    const after = applyCommand(
      { lots: [], shopping: [], trips: [] },
      { ...add, location_id: "loc-pantry", expires_on: null },
      context(),
    );
    expect(after.lots[0]?.needs_review).toBe(true);
  });

  it("needs no review for an add without date where the outbox fixed a shelf life first", () => {
    const fix: Command = {
      type: "set_shelf_life",
      id: "c-fix",
      occurred_at: at,
      food_id: "milk",
      location_id: "loc-pantry",
      days: 5,
    };
    const pantryAdd: Command = { ...add, location_id: "loc-pantry", expires_on: null };
    const empty: ApiStock = { lots: [], shopping: [], trips: [] };

    expect(applyAll(empty, [fix, pantryAdd], context()).lots[0]?.needs_review).toBe(false);
  });

  describe("shopping_claim", () => {
    const listed: ApiStock = {
      lots: [],
      shopping: [
        {
          id: "s",
          food_id: null,
          text: "Brot",
          quantity: 1,
          auto: false,
          added_by: BEN,
          added_at: at,
          checked_at: null,
          checked_by: null,
        },
      ],
      trips: [{ user_id: BEN, started_at: at }],
    };
    const claim = (claimed: boolean, text = "brot"): Command => ({
      type: "shopping_claim",
      id: `claim-${claimed}`,
      occurred_at: at,
      text,
      claimed,
    });
    const as = (actor: string) => ({ ...context(), actor });

    it("claims an entry for the member and lets it go again", () => {
      const claimed = applyCommand(listed, claim(true), context());
      expect(claimed.shopping).toMatchObject([{ text: "Brot", claimed_by: ANNA }]);
      expect(claimed.trips).toEqual(listed.trips);
      expect(applyCommand(claimed, claim(false), context()).shopping).toMatchObject([
        { claimed_by: null },
      ]);
    });

    it("keeps claims released after ending a trip and undoing a quantity change", () => {
      const bens = applyCommand(listed, claim(true), as(BEN));
      const more = applyCommand(
        bens,
        { type: "shopping_set_quantity", id: "q", occurred_at: at, text: "Brot", quantity: 3 },
        context(),
      );
      const saved = new Map([["q", snapshot(bens, more)]]);
      const ended = {
        ...more,
        trips: [],
        shopping: more.shopping.map((e) => ({ ...e, claimed_by: null })),
      };
      const undo: Command = { type: "undo", id: "u", event_id: "q", occurred_at: at };
      expect(applyCommand(ended, undo, context(saved)).shopping).toMatchObject([
        { quantity: 1, claimed_by: null },
      ]);
      expect(applyCommand(more, undo, context(saved)).shopping).toMatchObject([
        { quantity: 1, claimed_by: BEN },
      ]);
    });

    it("lets only the claimer let it go, and a later claim takes it over", () => {
      const bens = applyCommand(listed, claim(true), as(BEN));
      expect(applyCommand(bens, claim(false), context()).shopping).toMatchObject([
        { claimed_by: BEN },
      ]);
      expect(applyCommand(bens, claim(true), context()).shopping).toMatchObject([
        { claimed_by: ANNA },
      ]);
    });

    it("clears the claim when the entry goes in the basket, and skips a claim on the basket", () => {
      const check: Command = { type: "shopping_check", id: "c", occurred_at: at, text: "Brot" };
      const checked = applyAll(listed, [claim(true), check], as(BEN));
      expect(checked.shopping).toMatchObject([{ checked_by: BEN, claimed_by: null }]);
      expect(applyCommand(checked, claim(true), context()).shopping).toMatchObject([
        { claimed_by: null },
      ]);
    });

    it("leaves an entry that is not on the list off it", () => {
      expect(applyCommand(listed, claim(true, "Milch"), context()).shopping).toEqual(
        listed.shopping,
      );
    });

    it("is undone from its snapshot", () => {
      const claimed = applyCommand(listed, claim(true), context());
      const saved = new Map([["claim-true", snapshot(listed, claimed)]]);
      const undo: Command = { type: "undo", id: "u", occurred_at: at, event_id: "claim-true" };
      expect(applyCommand(claimed, undo, context(saved))).toEqual(listed);
    });
  });

  describe("shopping variants", () => {
    it.each(merges)("merges $name", ({ target, source, expected, conflict }) => {
      const shopper = (who: string | null) => (who === "anna" ? ANNA : who === "ben" ? BEN : null);
      const addMilk = { type: "shopping_add", occurred_at: at, food_id: "milk" } as const;
      const two = applyAll(
        { lots: [], shopping: [], trips: [] },
        [
          { ...addMilk, id: "target" },
          { ...addMilk, id: "source", variant: "Bio" },
        ],
        context(),
      );
      two.shopping = two.shopping.map((item) => ({
        ...item,
        claimed_by: shopper(item.variant ? source : target),
      }));
      const merged = applyCommand(
        two,
        {
          type: "shopping_set_variant",
          id: "merge",
          occurred_at: at,
          food_id: "milk",
          variant: "Bio",
          new_variant: null,
        },
        context(),
      );
      if (conflict) expect(merged.shopping).toEqual(two.shopping);
      else expect(merged.shopping).toMatchObject([{ quantity: 2, claimed_by: shopper(expected) }]);
    });

    it("keeps a manual request when its variant merges into an automatic entry", () => {
      const result = applyAll(
        { lots: [], shopping: [], trips: [] },
        [
          { type: "set_min_quantity", id: "1", occurred_at: at, food_id: "milk", min_quantity: 2 },
          {
            type: "shopping_add",
            id: "2",
            occurred_at: at,
            food_id: "milk",
            variant: "Bio",
            quantity: 3,
          },
          {
            type: "shopping_set_variant",
            id: "3",
            occurred_at: at,
            food_id: "milk",
            variant: "Bio",
            new_variant: null,
          },
        ],
        context(),
      );
      expect(result.shopping).toMatchObject([{ quantity: 5, auto: false }]);
    });
    it("keeps different variants separate, merges on set_variant, and restores on undo", () => {
      const empty: ApiStock = { lots: [], shopping: [], trips: [] };
      const two = applyAll(
        empty,
        [
          {
            type: "shopping_add",
            id: "s1",
            occurred_at: at,
            food_id: "milk",
            variant: "Vollmilch",
          },
          {
            type: "shopping_add",
            id: "s2",
            occurred_at: at,
            food_id: "milk",
            variant: "Hafer",
            quantity: 2,
          },
        ],
        context(),
      );
      expect(two.shopping).toHaveLength(2);

      const merge: Command = {
        type: "shopping_set_variant",
        id: "sv",
        occurred_at: at,
        food_id: "milk",
        variant: "Vollmilch",
        new_variant: "Hafer",
      };
      const merged = applyCommand(two, merge, context());
      const saved = new Map([["sv", snapshot(two, merged)]]);
      expect(merged.shopping).toMatchObject([{ food_id: "milk", variant: "Hafer", quantity: 3 }]);

      const undone = applyCommand(
        merged,
        { type: "undo", id: "u", occurred_at: at, event_id: "sv" },
        context(saved),
      );
      expect(undone.shopping).toHaveLength(2);
    });

    it("fulfils counted packs and exact-then-generic variants without touching unrelated entries", () => {
      const stock: ApiStock = { lots: [], shopping: [], trips: [] };
      const listed = applyAll(
        stock,
        [
          { type: "shopping_add", id: "s1", occurred_at: at, food_id: "eggs", quantity: 2 },
          {
            type: "shopping_add",
            id: "s2",
            occurred_at: at,
            food_id: "milk",
            variant: "Hafer",
            quantity: 1,
          },
          { type: "shopping_add", id: "s3", occurred_at: at, food_id: "milk", quantity: 2 },
        ],
        context(),
      );
      const afterEggs = applyCommand(
        listed,
        { ...add, id: "a1", food_id: "eggs", units: 10, pack_size: 10 },
        context(),
      );
      expect(afterEggs.shopping.find((e) => e.food_id === "eggs")?.quantity).toBe(1);

      const addOat: Command = { ...add, id: "a2", food_id: "milk", variant: "Hafer", units: 1 };
      const afterOat = applyCommand(afterEggs, addOat, context());
      const saved = snapshot(afterEggs, afterOat);
      expect(saved.shopping).toHaveLength(1);
      expect(afterOat.shopping.filter((e) => e.food_id === "milk")).toMatchObject([
        { variant: null, quantity: 2 },
      ]);
    });

    it("rejects optimistic check_stock recount when expected_units does not match live stock", () => {
      // 10 units originally; 2 moved away concurrently so 8 remain in fridge.
      const movedAway: ApiStock = { lots: [{ ...lot, units: 8 }], shopping: [], trips: [] };
      const staleRecount: Command = {
        type: "check_stock",
        id: "stale-recount",
        occurred_at: at,
        food_id: "milk",
        edits: [{ lot: key, gone: 6, expected_units: 10 }],
      };
      expect(applyCommand(movedAway, staleRecount, context())).toBe(movedAway);

      const freshRecount: Command = {
        type: "check_stock",
        id: "fresh-recount",
        occurred_at: at,
        food_id: "milk",
        edits: [{ lot: key, gone: 4, expected_units: 8 }],
      };
      const applied = applyCommand(movedAway, freshRecount, context());
      expect(applied.lots).toMatchObject([{ units: 4 }]);
    });
  });
});
