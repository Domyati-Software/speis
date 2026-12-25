import { describe, expect, it } from "vitest";
import { variantFrom } from "../data/apply";
import { createFoodCommand } from "../data/commands";
import { toPendingFood, toReceipt } from "../data/map";
import {
  bagLine,
  context,
  cream,
  creamLine,
  food,
  locations,
  milk,
  milkLine,
  review,
  water,
  waterLine,
} from "../test/receipt";
import type { FoodChoice, Location, ReceiptItem } from "../ui/model";
import {
  commitReceipt,
  hintedFood,
  linePrice,
  linksToSave,
  printedHint,
  type ReceiptEvent,
  type ReceiptReview,
  receipt,
  receiptReview,
  receiptSums,
  reviewedLines,
  stillMissing,
} from "./receipt";
import { type UnpackState, unpack } from "./unpack";

/** The commands Add sends, as short strings. */
function added(state: ReceiptReview): string[] {
  return commitReceipt(state, context()).send.map((c) =>
    c.type === "add"
      ? `add ${c.food_id}×${c.units} ${c.location_id}${c.variant ? ` ${c.variant}` : ""}`
      : c.type === "link_receipt_text"
        ? `link ${c.text}=${c.food_id ?? "not food"}${c.variant ? ` ${c.variant}` : ""}`
        : c.type,
  );
}

describe("receipt review list", () => {
  it("reuses a saved or queued food only for the same name and category", () => {
    const pending = toPendingFood(
      createFoodCommand("Bizzl", {
        category: "drinks",
        location_kind: "pantry",
        date_kind: "best_before",
      }),
    );
    const choices = [milk, pending];
    expect(hintedFood(choices, "MILK", "dairy")).toBe(milk);
    expect(hintedFood(choices, "BIZZL", "drinks")).toBe(pending);
    expect(hintedFood(choices, "Bizzl", "sweets")).toBeUndefined();
    expect(hintedFood(choices, "Bizz", "drinks")).toBeUndefined();
  });

  it("checks every line with a food and leaves the others out", () => {
    const state = review([milkLine, creamLine, waterLine, bagLine]);

    expect(state.rows.map((row) => [row.text, row.units, row.line.kind])).toEqual([
      ["H-MILCH", 2, "food"],
      ["SAHNE", 1, "food"],
      ["NATURELLE", 2, "needs_food"],
      ["TRAGETASCHE", 1, "not_food"],
    ]);
    expect([...state.linked]).toEqual([
      ["H-MILCH", { foodId: "milk", variant: "H-MILCH" }],
      ["TRAGETASCHE", { foodId: null, variant: null }],
    ]);
    expect(state.rows[0]?.line).toMatchObject({
      checked: true,
      suggested: false,
      draft: { units: 2 },
    });
    expect(state.rows[1]?.line).toMatchObject({ checked: true, suggested: true });
    expect(added(state)).toEqual([
      "add milk×2 fridge H-MILCH",
      "add cream×1 fridge SAHNE",
      "link SAHNE=cream SAHNE",
    ]);
  });

  it("shows the printed name and links by the key", () => {
    const aldi: ReceiptItem = {
      text: "ALDI 665935",
      name: "SCHMAND LF 24%",
      units: 1,
      offered: { kind: "suggested", foodId: cream.id, variant: null, units: 1 },
      match: { kind: "suggested", food: cream, variant: null },
    };
    const state = receiptReview(
      {
        items: [aldi],
        missing: { type: "items_missing", count: 2 },
        store: "aldi",
        captureId: null,
        waitingId: null,
      },
      context(),
    );

    expect(state.rows[0]).toMatchObject({ text: "ALDI 665935", name: "SCHMAND LF 24%" });
    expect(state.missing).toEqual({ type: "items_missing", count: 2 });
    expect(added(state)).toEqual([
      "add cream×1 fridge SCHMAND LF 24%",
      "link ALDI 665935=cream SCHMAND LF 24%",
    ]);
  });

  it("adds nothing for an unchecked line and does not remember its suggestion", () => {
    const state = review([milkLine, creamLine], [{ type: "toggle", index: 1 }]);

    expect(added(state)).toEqual(["add milk×2 fridge H-MILCH"]);
  });

  it("checks a line once it gets a food and remembers the food", () => {
    const state = review([waterLine], [{ type: "pick", index: 0, food: water }]);

    expect(state.rows[0]?.line).toMatchObject({ kind: "food", checked: true, suggested: false });
    expect(added(state)).toEqual([
      "add water×2 pantry NATURELLE",
      "link NATURELLE=water NATURELLE",
    ]);
  });

  it("gives every line with the same text the picked food and links the text once", () => {
    const twice: ReceiptItem = { ...creamLine, units: 3 };
    const state = review([creamLine, milkLine, twice], [{ type: "pick", index: 0, food: milk }]);

    expect(added(state)).toEqual([
      "add milk×1 fridge SAHNE",
      "add milk×2 fridge H-MILCH",
      "add milk×3 fridge SAHNE",
      "link SAHNE=milk SAHNE",
    ]);
  });

  it("links nothing for a line without a key and picks its food for it alone", () => {
    const meat: ReceiptItem = {
      text: null,
      name: "BELEG FRISCHFLEISCH + GEFLÜGEL",
      units: 1,
      offered: { kind: "unknown", foodId: null, variant: null, units: 1 },
      match: { kind: "unknown" },
    };
    const sausage: ReceiptItem = { ...meat, name: "BELEG WURST/SCHINKEN" };
    const state = review(
      [meat, sausage],
      [
        { type: "pick", index: 0, food: milk },
        { type: "not_food", index: 1 },
      ],
    );

    expect(state.rows.map((row) => row.line.kind)).toEqual(["food", "not_food"]);
    expect(added(state)).toEqual(["add milk×1 fridge"]);
  });

  it("does not link a line again to the food it is linked to", () => {
    const state = review([milkLine], [{ type: "pick", index: 0, food: milk }]);

    expect(added(state)).toEqual(["add milk×2 fridge H-MILCH"]);
  });

  it("keeps the edits of a line to itself", () => {
    const state = review(
      [milkLine, milkLine],
      [
        { type: "set_units", index: 1, units: 5 },
        { type: "set_location", index: 1, location: locations[1] as Location },
      ],
    );

    expect(state.rows.map((row) => row.units)).toEqual([2, 5]);
    expect(added(state)).toEqual(["add milk×2 fridge H-MILCH", "add milk×5 pantry H-MILCH"]);
  });

  it("leaves out and remembers every line with the text marked as not food", () => {
    const state = review([creamLine, milkLine, creamLine], [{ type: "not_food", index: 2 }]);

    expect(state.rows.map((row) => row.line.kind)).toEqual(["not_food", "food", "not_food"]);
    expect(added(state)).toEqual(["add milk×2 fridge H-MILCH", "link SAHNE=not food"]);
  });

  it("does not link a line again as not food", () => {
    expect(added(review([bagLine]))).toEqual([]);
  });

  it("takes a not food line back as a line that needs a food", () => {
    const state = review([bagLine], [{ type: "is_food", index: 0 }]);

    expect(state.rows[0]).toEqual({
      edits: { choice: "needs_food" },
      text: "TRAGETASCHE",
      name: "TRAGETASCHE",
      units: 1,
      offered: { kind: "not_food", foodId: null, variant: null, units: 1 },
      line: { kind: "needs_food" },
    });
    expect(added(state)).toEqual([]);
    expect(
      added(
        review(
          [bagLine],
          [
            { type: "is_food", index: 0 },
            { type: "pick", index: 0, food: water },
          ],
        ),
      ),
    ).toEqual(["add water×1 pantry TRAGETASCHE", "link TRAGETASCHE=water TRAGETASCHE"]);
  });

  it("does not check a line without a food", () => {
    const state = review(
      [waterLine, bagLine],
      [
        { type: "toggle", index: 0 },
        { type: "toggle", index: 1 },
      ],
    );

    expect(state.rows.map((row) => row.line.kind)).toEqual(["needs_food", "not_food"]);
    expect(added(state)).toEqual([]);
  });

  it("fills in the printed name as the variety of a line that remembers none", () => {
    const paste: ReceiptItem = {
      text: "ALDI 4711",
      name: "TOMATENMARK  3-FACH",
      units: 1,
      offered: { kind: "known", foodId: milk.id, variant: null, units: 1 },
      match: { kind: "known", food: milk, variant: null },
    };

    expect(added(review([paste]))).toEqual([
      "add milk×1 fridge TOMATENMARK 3-FACH",
      "link ALDI 4711=milk TOMATENMARK 3-FACH",
    ]);
    expect(added(review([paste], [{ type: "set_variant", index: 0, variant: "" }]))).toEqual([
      "add milk×1 fridge",
    ]);
  });

  it("fills in no variety for a food named like the line", () => {
    const own = { ...water, names: { de: "NATURELLE", en: "NATURELLE" } };
    const line: ReceiptItem = {
      ...waterLine,
      match: { kind: "suggested", food: own, variant: null },
    };

    expect(added(review([line]))).toEqual(["add water×2 pantry", "link NATURELLE=water"]);
  });

  it("fills in the variety a line was linked with, and links a new one", () => {
    const pudding: ReceiptItem = {
      text: "PROTEINPUDD. SCH",
      name: "PROTEINPUDD. SCH",
      units: 1,
      offered: { kind: "known", foodId: milk.id, variant: "Schoko", units: 1 },
      match: { kind: "known", food: milk, variant: "Schoko" },
    };

    expect(added(review([pudding]))).toEqual(["add milk×1 fridge Schoko"]);
    expect(
      added(review([pudding], [{ type: "set_variant", index: 0, variant: "Vanille" }])),
    ).toEqual(["add milk×1 fridge Vanille", "link PROTEINPUDD. SCH=milk Vanille"]);
    expect(added(review([creamLine], [{ type: "set_variant", index: 0, variant: "Bio" }]))).toEqual(
      ["add cream×1 fridge Bio", "link SAHNE=cream Bio"],
    );
  });

  it("adds each lot with the line it came from, so the lot can be fixed later", () => {
    const sent = commitReceipt(review([milkLine, waterLine]), context()).send;

    expect(sent.flatMap((c) => (c.type === "add" ? [c.receipt_text] : []))).toEqual(["H-MILCH"]);
  });

  it("links a kept guess as Speis's and a picked food as the member's, with store and name", () => {
    const aldi: ReceiptItem = { ...creamLine, text: "ALDI 665935", name: "SCHMAND LF 24%" };
    const links = (state: ReceiptReview) =>
      commitReceipt(state, context()).send.flatMap((c) =>
        c.type === "link_receipt_text" ? [[c.text, c.food_id, c.picked, c.store, c.name]] : [],
      );

    expect(links(review([aldi]))).toEqual([
      ["ALDI 665935", "cream", false, "rewe", "SCHMAND LF 24%"],
    ]);
    expect(links(review([aldi], [{ type: "pick", index: 0, food: milk }]))).toEqual([
      ["ALDI 665935", "milk", true, "rewe", "SCHMAND LF 24%"],
    ]);
    expect(
      links(review([aldi, aldi], [{ type: "set_variant", index: 1, variant: "24 %" }])),
    ).toEqual([["ALDI 665935", "cream", true, "rewe", "SCHMAND LF 24%"]]);
    expect(
      added(review([aldi, aldi], [{ type: "set_variant", index: 1, variant: "24 %" }])),
    ).toEqual([
      "add cream×1 fridge 24 %",
      "add cream×1 fridge 24 %",
      "link ALDI 665935=cream 24 %",
    ]);
    expect(links(review([creamLine], [{ type: "not_food", index: 0 }]))).toEqual([
      ["SAHNE", null, true, "rewe", "SAHNE"],
    ]);
  });

  it("defers create_food until commit and applies location and expiry to all matching lines", () => {
    const oatMilk = { ...milk, id: "oat-milk", names: { de: "Hafermilch", en: "Oat milk" } };
    const createCmd = {
      type: "create_food" as const,
      id: "oat-milk",
      occurred_at: "2026-12-05T10:00:00Z",
      name: "Hafermilch",
      category: "new-category",
      location_kind: "pantry" as const,
      date_kind: "best_before" as const,
    };
    const createCategory = {
      type: "create_category" as const,
      id: createCmd.category,
      name: "Plant drinks",
      occurred_at: createCmd.occurred_at,
    };
    const state = review(
      [waterLine, waterLine],
      [
        {
          type: "pick",
          index: 0,
          food: oatMilk,
          createCategory,
          create: createCmd,
          location: locations[1] as Location,
          expiry: { expiresOn: "2027-01-10", dateKind: "best_before" },
        },
      ],
    );
    const sent = commitReceipt(state, context()).send;
    expect(sent.slice(0, 2)).toEqual([createCategory, createCmd]);
    expect(
      state.rows.map((r) =>
        r.line.kind === "food" ? [r.line.draft.location.id, r.line.draft.expiresOn] : null,
      ),
    ).toEqual([
      ["pantry", "2027-01-10"],
      ["pantry", "2027-01-10"],
    ]);
    // Unchecking all rows using the created food omits create_food from commit.
    const unchecked = review(
      [waterLine],
      [
        { type: "pick", index: 0, food: oatMilk, create: createCmd, createCategory },
        { type: "toggle", index: 0 },
      ],
    );
    expect(commitReceipt(unchecked, context()).send).toEqual([]);
  });

  it("forwards unknown hints to needs_food rows and supports quick-create pick with explicit variant", () => {
    const hintedLine: ReceiptItem = {
      text: "COCA-COLA ZERO 1L",
      name: "COCA-COLA ZERO 1L",
      units: 2,
      offered: { kind: "unknown", foodId: null, variant: null, units: 2 },
      match: {
        kind: "unknown",
        suggestedCategory: "beverages",
        suggestedName: "Coca-Cola",
        suggestedVariant: "Zero",
      },
    };

    const initial = review([hintedLine]);
    expect(initial.rows[0]?.line).toEqual({
      kind: "needs_food",
      suggestedCategory: "beverages",
      suggestedName: "Coca-Cola",
      suggestedVariant: "Zero",
    });

    const create = createFoodCommand("Coca-Cola", {
      category: "beverages",
      location_kind: "pantry",
      date_kind: "best_before",
    });
    const createdFood = toPendingFood(create, [
      { key: "beverages", tile: "blue", shelf_life_days: { pantry: 180 } },
    ]);

    const picked = review(
      [hintedLine],
      [
        {
          type: "pick",
          index: 0,
          food: createdFood,
          create,
          location: locations[1] as Location,
          variant: "Zero",
        },
      ],
    );
    expect(picked.rows[0]?.line).toMatchObject({
      kind: "food",
      checked: true,
      suggested: false,
      draft: {
        food: { id: create.id },
        variant: "Zero",
        location: { id: "pantry" },
        expiresOn: "2027-06-02",
      },
    });
    const sent = commitReceipt(picked, context()).send;
    expect(sent[0]).toEqual(create);
    expect(sent[1]).toMatchObject({
      type: "add",
      food_id: create.id,
      units: 2,
      variant: "Zero",
      location_id: "pantry",
    });
    expect(sent[2]).toMatchObject({
      type: "link_receipt_text",
      text: "COCA-COLA ZERO 1L",
      food_id: create.id,
      variant: "Zero",
      picked: true,
    });
  });

  it("lets an explicit null variant on pick clear the printed product description", () => {
    const state = review([waterLine], [{ type: "pick", index: 0, food: water, variant: null }]);
    expect(added(state)).toEqual(["add water×2 pantry", "link NATURELLE=water"]);
  });

  it("keeps the original server offer through a missing food, pending link and draft defaults", () => {
    const read = toReceipt(
      {
        store: "rewe",
        missing: null,
        capture_id: "capture",
        items: [
          {
            text: "A",
            name: "A",
            units: 1,
            match: { type: "known", food_id: "gone", variant: "Bio" },
          },
          {
            text: "B",
            name: "B",
            units: 2,
            match: { type: "suggested", food_ids: ["cream"], product: null },
          },
          {
            text: "SAHNE",
            name: "SAHNE",
            units: 1,
            unit_price_cents: 129,
            match: { type: "suggested", food_ids: ["cream"], product: null },
          },
        ],
      },
      new Map([
        [milk.id, milk],
        [cream.id, cream],
      ]),
      [
        {
          type: "link_receipt_text",
          text: "B",
          food_id: "milk",
          id: "1",
          occurred_at: "2026-12-01T10:00:00Z",
        },
      ],
    );
    const state = receiptReview(read, context());
    expect(reviewedLines(state)).toMatchObject([
      { offered: "known", offered_food_id: "gone", offered_variant: "Bio", outcome: "no_food" },
      { offered: "suggested", offered_food_id: "cream", food_id: "milk", outcome: "added" },
      { offered: "suggested", offered_variant: null, variant: "SAHNE" },
    ]);
    const line = state.rows[2]?.line;
    if (line?.kind !== "food") throw Error("missing cream draft");
    expect(line.draft.unitPriceCents).toBe(129);
    expect(line.draft).not.toHaveProperty("offered");
  });

  it("reviews each line as Speis offered it and as the member left it", () => {
    const state = review(
      [milkLine, creamLine, creamLine, waterLine, bagLine],
      [
        { type: "set_units", index: 0, units: 3 },
        { type: "pick", index: 1, food: water, variant: null },
        { type: "toggle", index: 2 },
      ],
    );
    const line = (text: string, units: number) => ({ text, name: text, read_units: units });

    expect(reviewedLines(state)).toEqual([
      {
        ...line("H-MILCH", 2),
        units: 3,
        offered: "known",
        offered_food_id: "milk",
        offered_variant: "H-MILCH",
        outcome: "added",
        food_id: "milk",
        food_name: "milk",
        variant: "H-MILCH",
      },
      {
        ...line("SAHNE", 1),
        units: 1,
        offered: "suggested",
        offered_food_id: "cream",
        offered_variant: null,
        outcome: "added",
        food_id: "water",
        food_name: "water",
        variant: null,
      },
      {
        ...line("SAHNE", 1),
        units: 1,
        offered: "suggested",
        offered_food_id: "cream",
        offered_variant: null,
        outcome: "unchecked",
        food_id: "water",
        food_name: "water",
        variant: null,
      },
      {
        ...line("NATURELLE", 2),
        units: 2,
        offered: "unknown",
        offered_food_id: null,
        offered_variant: null,
        outcome: "no_food",
        food_id: null,
        food_name: null,
        variant: null,
      },
      {
        ...line("TRAGETASCHE", 1),
        units: 1,
        offered: "not_food",
        offered_food_id: null,
        offered_variant: null,
        outcome: "not_food",
        food_id: null,
        food_name: null,
        variant: null,
      },
    ]);
  });

  it("keeps the capture of a collected photo for its review", () => {
    const ctx = context();
    const read = {
      items: [milkLine],
      missing: null,
      store: "rewe",
      captureId: "capture-1",
      waitingId: null,
    };

    expect(receiptReview(read, ctx).captureId).toBe("capture-1");
  });

  it("takes pack size from printed piece counts like 10stk or 6er-Pack for piece-counted foods", () => {
    const eggs = { ...food("eggs"), packSize: 10 };
    const rolls = { ...food("rolls", "pantry"), packSize: 1 };
    const sixEggs: ReceiptItem = {
      text: "REWE BIO EIER 6ER-PACK",
      name: "REWE Bio Eier 6er-Pack",
      units: 2,
      offered: { kind: "suggested", foodId: eggs.id, variant: null, units: 2 },
      match: { kind: "suggested", food: eggs, variant: null },
    };
    const tenRolls: ReceiptItem = {
      text: "AUFBACKBROETCHEN 10STK",
      name: "Aufbackbrötchen 10stk",
      units: 1,
      offered: { kind: "unknown", foodId: null, variant: null, units: 1 },
      match: { kind: "unknown" },
    };
    const containerItem: ReceiptItem = {
      text: "KINDER RIEGEL 10 STK.",
      name: "Kinder Riegel 10 Stk.",
      units: 1,
      offered: { kind: "suggested", foodId: milk.id, variant: null, units: 1 },
      match: { kind: "suggested", food: milk, variant: null },
    };

    const state = review(
      [sixEggs, tenRolls, containerItem],
      [{ type: "pick", index: 1, food: rolls }],
    );

    expect(state.rows[0]?.line).toMatchObject({
      kind: "food",
      draft: { units: 2, packSize: 6 },
    });
    expect(state.rows[1]?.line).toMatchObject({
      kind: "food",
      draft: { units: 1, packSize: 10 },
    });
    expect(state.rows[2]?.line).toMatchObject({
      kind: "food",
      draft: { units: 1, packSize: null },
    });

    const adds = commitReceipt(state, context()).send.filter((c) => c.type === "add");
    expect(adds).toMatchObject([
      { food_id: "eggs", units: 12, pack_size: 6 },
      { food_id: "rolls", units: 10, pack_size: 10 },
      { food_id: "milk", units: 1 },
    ]);
  });

  it("unpacks bulk water multipacks (6x1,5L / 12x0,75L) according to tracking mode", () => {
    const waterBottles = { ...food("water", "pantry"), category: "drinks", packSize: 6 };
    const waterPacks = { ...food("water", "pantry"), category: "drinks", packSize: null };
    const sixPack: ReceiptItem = {
      text: "MINERALWASSER 6X1,5L",
      name: "Mineralwasser 6x1,5L",
      units: 2,
      offered: { kind: "suggested", foodId: waterBottles.id, variant: null, units: 2 },
      match: { kind: "suggested", food: waterBottles, variant: null },
    };
    const crate12: ReceiptItem = {
      text: "GEROLSTEINER 12X0,75L",
      name: "Gerolsteiner 12x0,75L",
      units: 1,
      offered: { kind: "suggested", foodId: waterBottles.id, variant: null, units: 1 },
      match: { kind: "suggested", food: waterBottles, variant: null },
    };

    const bottleState = review([sixPack, crate12]);
    const bottleAdds = commitReceipt(bottleState, context()).send.filter((c) => c.type === "add");
    expect(bottleAdds).toMatchObject([
      { food_id: "water", units: 12, pack_size: 6 },
      { food_id: "water", units: 12, pack_size: 12 },
    ]);

    const packState = review([
      { ...sixPack, match: { kind: "suggested", food: waterPacks, variant: null } },
      { ...crate12, match: { kind: "suggested", food: waterPacks, variant: null } },
    ]);
    const packAdds = commitReceipt(packState, context()).send.filter((c) => c.type === "add");
    expect(packAdds).toMatchObject([
      { food_id: "water", units: 2 },
      { food_id: "water", units: 1 },
    ]);
    expect(packAdds[0]).not.toHaveProperty("pack_size");
  });

  it("defaults frozen receipt lines to the freezer with freezer shelf life", () => {
    const withFreezer: Location[] = [
      ...locations,
      { id: "freezer", name: "Gefrierfach", kind: "freezer" },
    ];
    const broccoli: FoodChoice = {
      ...food("broccoli", "fridge"),
      predictions: {
        fridge: { fixed: null, learned: null, built_in: 5 },
        freezer: { fixed: null, learned: null, built_in: 240 },
      },
    };
    const frozenBroccoli: ReceiptItem = {
      text: "JA BROCCOLI ROESCHEN TIEFGEFROREN 1KG",
      name: "ja! Broccoli Röschen tiefgefroren 1kg",
      units: 1,
      offered: { kind: "suggested", foodId: broccoli.id, variant: null, units: 1 },
      match: { kind: "suggested", food: broccoli, variant: null },
    };
    const freshBroccoli: ReceiptItem = {
      text: "BROCCOLI 500G ST.",
      name: "BROCCOLI 500G ST.",
      units: 1,
      offered: { kind: "suggested", foodId: broccoli.id, variant: null, units: 1 },
      match: { kind: "suggested", food: broccoli, variant: null },
    };
    const unknownTk: ReceiptItem = {
      text: "BIO TK KAISERG.",
      name: "BIO TK KAISERG.",
      units: 1,
      offered: { kind: "unknown", foodId: null, variant: null, units: 1 },
      match: { kind: "unknown" },
    };

    const ctx = { ...context(), locations: withFreezer };
    const start = receiptReview(
      {
        items: [frozenBroccoli, freshBroccoli, unknownTk],
        missing: null,
        store: "rewe",
        captureId: null,
        waitingId: null,
      },
      ctx,
    );
    const picked = receipt(start, { type: "pick", index: 2, food: broccoli }, ctx);

    expect(picked.rows[0]?.line).toMatchObject({
      kind: "food",
      draft: { location: { id: "freezer" }, expiresOn: "2027-08-01" },
    });
    expect(picked.rows[1]?.line).toMatchObject({
      kind: "food",
      draft: { location: { id: "fridge" }, expiresOn: "2026-12-09" },
    });
    expect(picked.rows[2]?.line).toMatchObject({
      kind: "food",
      draft: { location: { id: "freezer" }, expiresOn: "2027-08-01" },
    });

    const withoutFreezer = receiptReview(
      { items: [frozenBroccoli], missing: null, store: "rewe", captureId: null, waitingId: null },
      context(),
    );
    expect(withoutFreezer.rows[0]?.line).toMatchObject({
      kind: "food",
      draft: { location: { id: "fridge" }, expiresOn: "2026-12-09" },
    });
  });
});

describe("confirming a package for an unresolved receipt line", () => {
  const scan = {
    type: "confirm_scan",
    index: 0,
    result: {
      kind: "suggested",
      barcode: "4006381333931",
      food: water,
      variant: null,
      productName: "Sprudel",
      packSize: null,
    },
  } as const;

  it("adds the printed quantity and price, linking the barcode and original text together", () => {
    const row = { ...waterLine, name: "NAT.", unitPriceCents: 65 };
    const { send } = commitReceipt(review([row], [scan]), context());
    expect(send).toEqual([
      expect.objectContaining({
        type: "add",
        food_id: water.id,
        units: 2,
        variant: "Sprudel",
        unit_price_cents: 65,
        barcode: scan.result.barcode,
        receipt_text: row.text,
      }),
      expect.objectContaining({
        type: "link_barcode",
        food_id: water.id,
        barcode: scan.result.barcode,
        variant: "Sprudel",
        picked: true,
      }),
      expect.objectContaining({
        type: "link_receipt_text",
        store: "rewe",
        text: row.text,
        name: row.name,
        food_id: water.id,
        variant: "Sprudel",
        picked: true,
      }),
    ]);
  });

  it("applies the food to repeated lines but links the scanned package once", () => {
    const { entries, send } = commitReceipt(
      review(
        [
          { ...waterLine, unitPriceCents: 65 },
          { ...waterLine, units: 1, unitPriceCents: 55 },
        ],
        [{ ...scan, index: 1 }],
      ),
      context(),
    );
    expect(entries.map((entry) => [entry.barcode, entry.units, entry.unitPriceCents])).toEqual([
      [null, 2, 65],
      [scan.result.barcode, 1, 55],
    ]);
    expect(send.filter((c) => c.type === "link_barcode")).toHaveLength(1);
    expect(send.filter((c) => c.type === "link_receipt_text")).toHaveLength(1);
  });

  it("ignores a late confirmation after another choice resolved the row", () => {
    const picked = review([waterLine], [{ type: "pick", index: 0, food: cream }]);
    expect(receipt(picked, scan, context())).toBe(picked);
  });

  it("keeps a known package's variety without rewriting its link", () => {
    const known = { ...scan.result, kind: "known", variant: "Still", productName: null } as const;
    expect(added(review([waterLine], [{ ...scan, result: known }]))).toEqual([
      "add water×2 pantry Still",
      "link NATURELLE=water Still",
    ]);
  });

  it("does not teach an unchecked, replaced, or unlinked line", () => {
    expect(added(review([waterLine], [scan, { type: "toggle", index: 0 }]))).toEqual([]);
    const changed = review([waterLine], [scan, { type: "pick", index: 0, food: cream }]);
    expect(commitReceipt(changed, context()).send).toEqual([
      expect.not.objectContaining({ barcode: scan.result.barcode }),
      expect.objectContaining({ type: "link_receipt_text", food_id: cream.id }),
    ]);
    expect(added(review([{ ...waterLine, text: null }], [scan]))).toEqual([]);
  });
});

describe("printedHint", () => {
  it("keeps a line whose end the variety cut off", () => {
    const printed = "HAEHNCHENBRUSTFILET GESCHNETZELT (GYROS-ART)";

    expect(printedHint(variantFrom(printed), printed)).toBe(printed);
    expect(printedHint(printed, printed)).toBeNull();
    expect(printedHint(null, printed)).toBe(printed);
  });
});

describe("commitReceipt for a waiting receipt", () => {
  it("sends one take first and names it in every other command", () => {
    const ctx = context();
    const waiting = receiptReview(
      {
        items: [milkLine, creamLine],
        missing: null,
        store: "rewe",
        captureId: null,
        waitingId: "waiting-1",
      },
      ctx,
    );

    const [take, ...rest] = commitReceipt(waiting, ctx).send;

    expect(take).toMatchObject({ type: "take_receipt", receipt_id: "waiting-1" });
    expect(rest.map((command) => command.type)).toContain("add");
    for (const command of rest) expect(command).toMatchObject({ receipt: take?.id });
  });

  it("keeps naming the take when an added line is edited, re-added or given another food", () => {
    const ctx = context();
    const waiting = receiptReview(
      { items: [milkLine], missing: null, store: "rewe", captureId: null, waitingId: "waiting-1" },
      ctx,
    );
    const {
      entries: [entry],
      send: [take],
    } = commitReceipt(waiting, ctx);
    if (!entry || !take) throw new Error("nothing added");
    const state: UnpackState = { sheet: { kind: "empty" }, session: [entry] };
    const named = (send: object[]) => {
      expect(send.length).toBeGreaterThan(0);
      for (const command of send) expect(command).toMatchObject({ receipt: take.id });
    };

    named(unpack(state, { type: "re_add", entry }, ctx).send);
    const editing = unpack(state, { type: "edit_entry", entryId: entry.id }, ctx).state;
    named(unpack(editing, { type: "commit" }, ctx).send);
    const other = unpack(editing, { type: "pick", food: cream }, ctx).state;
    named(unpack(other, { type: "commit" }, ctx).send);
  });

  it("never moves one receipt's units under the take of another", () => {
    const ctx = context();
    const bought = ["waiting-1", "waiting-2"].map((waitingId) => {
      const { entries, send } = commitReceipt(
        receiptReview(
          { items: [milkLine], missing: null, store: "rewe", captureId: null, waitingId },
          ctx,
        ),
        ctx,
      );
      const [entry] = entries;
      const [take] = send;
      if (!entry || !take) throw new Error("nothing added");
      return { entry, take: take.id };
    });
    const [first, second] = bought;
    if (!first || !second) throw new Error("nothing added");

    // Saving the second receipt's row again must not fold it into the first receipt's row.
    let state: UnpackState = { sheet: { kind: "empty" }, session: [first.entry, second.entry] };
    state = unpack(state, { type: "edit_entry", entryId: second.entry.id }, ctx).state;
    state = unpack(state, { type: "undo", entryId: second.entry.id }, ctx).state;
    state = unpack(state, { type: "commit" }, ctx).state;

    const live = state.session.filter((entry) => !entry.undone);
    expect(live.map(({ take, units }) => ({ take, units }))).toEqual([
      { take: first.take, units: first.entry.units },
      { take: second.take, units: second.entry.units },
    ]);
  });

  it("names the take when the package of an added line is scanned again", () => {
    const ctx = context();
    const waiting = receiptReview(
      { items: [milkLine], missing: null, store: "rewe", captureId: null, waitingId: "waiting-1" },
      ctx,
    );
    const {
      entries: [entry],
      send: [take],
    } = commitReceipt(waiting, ctx);
    if (!entry || !take) throw new Error("nothing added");
    const barcode = "4000000000006";
    const state: UnpackState = {
      sheet: { kind: "empty" },
      session: [{ ...entry, barcode }],
    };

    const { send } = unpack(state, { type: "read", barcode }, ctx);

    expect(send).toEqual([expect.objectContaining({ type: "add", receipt: take.id })]);
  });

  it("sends no take for a receipt that waits nowhere", () => {
    const { send } = commitReceipt(review([milkLine]), context());

    expect(send.map((command) => command.type)).not.toContain("take_receipt");
    for (const command of send) expect(command).not.toHaveProperty("receipt");
  });
});

describe("items added by hand", () => {
  const boxes = [
    {
      page: 0,
      corners: [
        [0.1, 0.25],
        [0.9, 0.26],
        [0.9, 0.3],
        [0.1, 0.29],
      ],
    },
  ];

  it("keeps a line's place on the photo whatever the member makes of it", () => {
    const state = review(
      [{ ...waterLine, boxes }],
      [
        { type: "pick", index: 0, food: water },
        { type: "toggle", index: 0 },
        { type: "not_food", index: 0 },
        { type: "is_food", index: 0 },
      ],
    );
    expect(state.rows[0]?.boxes).toEqual(boxes);
  });

  it("adds the food without a link and leaves it out of what the photo was read as", () => {
    const state = review([milkLine], [{ type: "add_manual", food: water, variant: "Still" }]);
    expect(added(state)).toEqual([
      "add milk×2 fridge H-MILCH",
      expect.stringMatching(/^add water×1 pantry/),
    ]);
    expect(linksToSave(state).size).toBe(0);
    expect(reviewedLines(state).map((line) => line.name)).toEqual(["H-MILCH"]);
  });

  it("changes like a line, and goes when it is removed", () => {
    const changed = review(
      [milkLine],
      [
        { type: "add_manual", food: water },
        { type: "set_units", index: 1, units: 3 },
        { type: "pick", index: 1, food: cream },
      ],
    );
    expect(changed.rows[1]).toMatchObject({
      name: cream.names.de,
      units: 3,
      manual: true,
      line: { kind: "food", draft: { food: cream, units: 3 } },
    });
    const removed = receipt(changed, { type: "not_food", index: 1 }, context());
    expect(removed.rows.map((row) => row.name)).toEqual(["H-MILCH"]);
  });

  it("counts missing items down by what was added and is still checked", () => {
    const missing = { type: "items_missing", count: 3 } as const;
    const left = (events: ReceiptEvent[]) =>
      stillMissing({ rows: review([milkLine], events).rows, missing });
    const add: ReceiptEvent = { type: "add_manual", food: water };
    expect(left([])).toEqual(missing);
    expect(left([add])).toEqual({ ...missing, count: 2 });
    expect(left([add, { type: "set_units", index: 1, units: 2 }])).toEqual({
      ...missing,
      count: 1,
    });
    expect(left([add, { type: "toggle", index: 1 }])).toEqual(missing);
    expect(left([add, add, add])).toBeNull();
    expect(left([add, add, add, add])).toBeNull();
  });

  it("settles a missing amount with the first item, as its price is unknown", () => {
    const missing = { type: "amount_missing", cents: 199 } as const;
    const { rows } = review([milkLine], [{ type: "add_manual", food: water }]);
    expect(stillMissing({ rows: rows.slice(0, 1), missing })).toEqual(missing);
    expect(stillMissing({ rows, missing })).toBeNull();
    expect(stillMissing({ rows, missing: null })).toBeNull();
  });
});

describe("the sums of an incomplete receipt", () => {
  const cents = { type: "amount_missing", cents: 40 } as const;
  const items = { type: "items_missing", count: 2 } as const;
  const byHand: ReceiptEvent = { type: "add_manual", food: water };
  const sums = (
    missing: ReceiptReview["missing"],
    totalCents: number | null | undefined,
    events: ReceiptEvent[] = [],
  ) => receiptSums({ rows: review([milkLine], events).rows, missing, totalCents });

  it("has none when nothing is missing", () => {
    expect(sums(null, 856)).toBeNull();
    expect(sums(null, 856, [byHand])).toBeNull();
  });

  it("takes what was read from the printed total", () => {
    expect(sums(cents, 856)).toEqual({
      readCents: 816,
      totalCents: 856,
      missing: cents,
      byHand: 0,
    });
  });

  it("keeps the amounts once the missing item is added by hand", () => {
    expect(sums(cents, 856, [byHand])).toEqual({
      readCents: 816,
      totalCents: 856,
      missing: null,
      byHand: 1,
    });
  });

  it("says how many are left when only some were added", () => {
    expect(sums(items, 856, [byHand])).toMatchObject({
      missing: { ...items, count: 1 },
      byHand: 1,
    });
  });

  it("makes up no amount without a total, or when only a count is missing", () => {
    expect(sums(cents, null)).toMatchObject({ readCents: null, totalCents: null });
    expect(sums(cents, undefined)).toMatchObject({ readCents: null, totalCents: null });
    expect(sums(items, 856)).toMatchObject({ readCents: null, totalCents: 856 });
  });
});

describe("linePrice", () => {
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
