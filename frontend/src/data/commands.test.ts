import { describe, expect, it } from "vitest";
import type { FoodChoice, Location, RememberedLink, StockItem } from "../ui/model";
import { canOpen, commandFor } from "../ui/StockCard";
import {
  createCategoryCommand,
  goneCommand,
  lotEdit,
  moveCommand,
  relinkCommand,
  shoppingTarget,
  takeOutCommand,
} from "./commands";

const fridge: Location = { id: "fridge", name: "Kühlschrank", kind: "fridge" };
const freezer: Location = { id: "freezer", name: "Gefrierschrank", kind: "freezer" };
const pantry: Location = { id: "pantry", name: "Vorratsschrank", kind: "pantry" };
const today = "2026-12-05";

describe("shoppingTarget", () => {
  const milk = { id: "milk", names: { de: "Milch", en: "Fresh milk" }, aliases: ["Milk"] };
  const oat = { id: "oat", names: { de: "Haferdrink", en: "Oat milk" }, aliases: ["Milk"] };

  it("uses a unique exact alias but leaves partial and ambiguous terms as notes", () => {
    expect(shoppingTarget(" mILk ", [milk])).toEqual({ food_id: "milk" });
    expect(shoppingTarget(" Mil ", [milk])).toEqual({ text: "Mil" });
    expect(shoppingTarget("Milk", [milk, oat])).toEqual({ text: "Milk" });
  });

  it("prefers an exact name to aliases and leaves duplicate names unresolved", () => {
    const custom = { id: "custom", names: { de: "Milk", en: "Milk" }, aliases: [] };
    expect(shoppingTarget("Milk", [oat, milk, custom])).toEqual({ food_id: "custom" });
    expect(shoppingTarget("Milk", [custom, { ...custom, id: "other" }])).toEqual({ text: "Milk" });
  });

  it("keeps Paprika and Paprikapulver distinct targets", () => {
    const bellPepper = {
      id: "bell_pepper",
      names: { de: "Paprika", en: "Bell pepper" },
      aliases: ["Paprika rot", "Paprika gelb", "Paprika grün", "Paprika Mix"],
    };
    const paprikaPowder = {
      id: "paprika_powder",
      names: { de: "Paprikapulver", en: "Paprika powder" },
      aliases: ["Paprika edelsüß", "Paprika rosenscharf", "Paprika geräuchert"],
    };
    const catalog = [bellPepper, paprikaPowder];
    expect(shoppingTarget("Paprika", catalog)).toEqual({ food_id: "bell_pepper" });
    expect(shoppingTarget("Paprika rot", catalog)).toEqual({ food_id: "bell_pepper" });
    expect(shoppingTarget("Paprikapulver", catalog)).toEqual({ food_id: "paprika_powder" });
    expect(shoppingTarget("Paprika Pulver", catalog)).toEqual({ food_id: "paprika_powder" });
    expect(shoppingTarget("Paprika edelsüß", catalog)).toEqual({ food_id: "paprika_powder" });
    expect(shoppingTarget("Paprika rosenscharf", catalog)).toEqual({ food_id: "paprika_powder" });
    expect(shoppingTarget("Paprika geräuchert", catalog)).toEqual({ food_id: "paprika_powder" });
  });

  it("matches spaced compound names without needing manual aliases", () => {
    const catalog = [
      { id: "chili", names: { de: "Chili", en: "Chili" }, aliases: [] },
      { id: "chili_powder", names: { de: "Chilipulver", en: "Chili powder" }, aliases: [] },
      { id: "garlic_powder", names: { de: "Knoblauchpulver", en: "Garlic powder" }, aliases: [] },
      { id: "onion_powder", names: { de: "Zwiebelpulver", en: "Onion powder" }, aliases: [] },
    ];
    expect(shoppingTarget("Chili Pulver", catalog)).toEqual({ food_id: "chili_powder" });
    expect(shoppingTarget("Knoblauch-Pulver", catalog)).toEqual({ food_id: "garlic_powder" });
    expect(shoppingTarget("Zwiebel Pulver", catalog)).toEqual({ food_id: "onion_powder" });
  });
});

function lot(location: Location, units: number): StockItem {
  return {
    id: "lot",
    key: { food_id: "butter", location_id: location.id, expires_on: "2026-12-20", variant: null },
    foodId: "butter",
    names: { de: "Butter", en: "Butter" },
    short: { de: "Bu", en: "Bu" },
    icon: null,
    variant: null,
    needsVariant: false,
    category: "dairy",
    tile: "cream",
    location,
    level: "full",
    units,
    expiresOn: "2026-12-20",
    dateKind: "best_before",
    openedOn: null,
    needsReview: false,
    estimated: false,
    homemade: false,
    counted: false,
    predictions: { freezer: { fixed: null, learned: null, built_in: 180 } },
    openedDays: null,
    addedOn: today,
    addedBy: null,
    confirmedOn: today,
    confirmedAt: `${today}T12:00:00Z`,
    source: null,
  };
}

describe("moveCommand", () => {
  it("moves the whole lot when every unit goes", () => {
    const command = moveCommand(lot(fridge, 3), pantry, today, 3);
    expect(command).toMatchObject({ type: "move", to_location_id: "pantry" });
    expect(command).not.toHaveProperty("units");
  });

  it("moves only the chosen units", () => {
    expect(moveCommand(lot(fridge, 3), pantry, today, 2)).toMatchObject({
      type: "move",
      units: 2,
    });
  });

  it("freezes with a freezer date when the target is a freezer", () => {
    expect(moveCommand(lot(fridge, 3), freezer, today, 1)).toMatchObject({
      type: "freeze",
      to_location_id: "freezer",
      expires_on: "2027-06-03",
      units: 1,
    });
  });

  it("only moves between freezers, keeping the freezer date", () => {
    const second: Location = { id: "chest", name: "Truhe", kind: "freezer" };
    expect(moveCommand(lot(freezer, 1), second, today)).toMatchObject({ type: "move" });
  });
});

describe("createCategoryCommand", () => {
  it("trims and collapses whitespace in the category name", () => {
    expect(createCategoryCommand("  Für   Gäste \t ")).toMatchObject({
      type: "create_category",
      name: "Für Gäste",
    });
  });
});

describe("lot counts", () => {
  it.each([998, 999, 1000])("can clear a lot of %i units in one command", (units) => {
    const item = lot(fridge, units);
    expect(lotEdit(item, 0, "discarded")).toEqual({ lot: item.key, discarded: units });
    expect(goneCommand(item)).toMatchObject(
      units > 999
        ? { type: "check_stock", edits: [{ lot: item.key, gone: units }] }
        : { type: "gone", units },
    );
    expect(takeOutCommand(item, "eaten", units)).toMatchObject(
      units > 999
        ? { type: "check_stock", edits: [{ lot: item.key, eaten: units }] }
        : { type: "use_up", units },
    );
  });

  it("rejects impossible counts and splits before dispatch", () => {
    const item = lot(fridge, 3);
    for (const remaining of [-1, 0.5, 1003])
      expect(() => lotEdit(item, remaining)).toThrow(RangeError);
    for (const eaten of [0, 0.5, 3]) expect(() => lotEdit(item, 0, { eaten })).toThrow(RangeError);
  });
});

describe("relinkCommand", () => {
  const milkFood: FoodChoice = {
    id: "milk",
    short: { de: "Mi", en: "Mi" },
    icon: "milk",
    tile: "blue",
    names: { de: "Milch", en: "Milk" },
    aliases: [],
    category: "dairy",
    locationKind: "fridge",
    defaultLocationId: null,
    dateKind: "best_before",
    kindDays: { fridge: 7 },
    predictions: {},
    packSize: null,
    minQuantity: 1,
    variants: ["1,5 %", "3,5 %"],
    needsVariant: false,
    homemade: false,
    openedDays: 4,
    custom: false,
    addCount: 0,
  };
  const receiptLink: RememberedLink = {
    source: "receipt_line",
    key: "BIO LEICHTMILCH",
    name: "BIO LEICHTMILCH",
    store: "rewe",
    food: milkFood,
    variant: "1,5 %",
    packSize: null,
    linkedBy: null,
    linkedAt: "2026-12-05T10:00:00Z",
    picked: false,
  };

  it("updates and clears a receipt line's variant while keeping it when omitted", () => {
    expect(relinkCommand(receiptLink, "milk", " 0,9 % ")).toMatchObject({
      type: "link_receipt_text",
      text: "BIO LEICHTMILCH",
      food_id: "milk",
      variant: "0,9 %",
      picked: true,
    });
    expect(relinkCommand(receiptLink, "milk", null)).toMatchObject({
      type: "link_receipt_text",
      food_id: "milk",
      variant: null,
      picked: true,
    });
    expect(relinkCommand(receiptLink, "milk")).toMatchObject({
      type: "link_receipt_text",
      food_id: "milk",
      variant: "1,5 %",
      picked: true,
    });
  });
});

describe("counted bottles", () => {
  it("opens individual units of counted foods", () => {
    const water: StockItem = { ...lot(pantry, 6), category: "drinks", counted: true, packSize: 6 };
    expect(canOpen(water)).toBe(true);
    expect(commandFor("open", water, today)).toMatchObject({ type: "open" });
    expect(canOpen({ ...water, openedOn: today })).toBe(false);
    expect(canOpen({ ...water, category: "dairy" })).toBe(true);
    expect(canOpen({ ...water, homemade: true })).toBe(false);
  });

  it("drinks a single bottle from a six-pack", () => {
    const water: StockItem = { ...lot(pantry, 6), category: "drinks", counted: true, packSize: 6 };
    expect(commandFor("eaten", water, today)).toMatchObject({
      type: "use_up",
      units: 1,
    });
  });
});
