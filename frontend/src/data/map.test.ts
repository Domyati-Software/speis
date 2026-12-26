import { describe, expect, it } from "vitest";
import { type FoodChoice, householdShelfLives, type Location, predictionAt } from "../ui/model";
import type { Lot } from "./apply";
import {
  inOrder,
  piecesIn,
  shoppingId,
  toCategories,
  toFood,
  toFoods,
  toHistory,
  toHousehold,
  toPendingFood,
  toReceipt,
  toRememberedLinks,
  toScanResult,
  toShopping,
  toStockItems,
  withPendingLinks,
} from "./map";
import { prepareBatch } from "./optimistic";
import type {
  Alias,
  ApiCatalog,
  ApiEvent,
  ApiFood,
  ApiHousehold,
  Command,
  ReceiptLink,
} from "./speis";

const ANNA = "00000000-0000-4000-8000-00000000000a";
const BEN = "00000000-0000-4000-8000-00000000000b";
const FRIDGE = "loc-fridge";
const FREEZER = "loc-freezer";

function food(id: string, de: string, extra: Partial<ApiFood> = {}): ApiFood {
  return {
    id,
    key: id,
    custom: false,
    name: { de, en: `${de} (en)` },
    short: { de: de.slice(0, 2), en: de.slice(0, 2) },
    icon: "milk",
    default_icon: "milk",
    aliases: [],
    category: "dairy",
    location_kind: "fridge",
    shelf_life_days: { fridge: 7 },
    opened_days: 3,
    date_kind: "best_before",
    add_count: 0,
    min_quantity: 1,
    default_location_id: null,
    predictions: {
      [FRIDGE]: { fixed: null, learned: { days: 9, count: 2 }, built_in: 7 },
      [FREEZER]: { fixed: null, learned: null, built_in: 90 },
    },
    variants: [],
    needs_variant: false,
    pack_size: null,
    ...extra,
  };
}

const catalog: ApiCatalog = {
  categories: [
    {
      key: "dairy",
      name: { de: "Milchprodukte & Eier", en: "Dairy & eggs" },
      tile: "blue",
      icon: "milk",
      shelf_life_days: { fridge: 7 },
      opened_days: 3,
      date_kind: "best_before",
      location_kind: "fridge",
    },
    {
      key: "spreads",
      name: { de: "Aufstriche", en: "Spreads" },
      tile: "red",
      icon: "jar",
      shelf_life_days: { fridge: 30, pantry: 90 },
      opened_days: 21,
      date_kind: "best_before",
      location_kind: "fridge",
    },
  ],
  foods: [
    food("cream", "Sahne", { add_count: 9 }),
    food("milk", "Milch", { add_count: 3 }),
    food("butter", "Butter", { add_count: 20, category: "spreads" }),
  ],
  frequent: ["milk"],
};

const detail: ApiHousehold = {
  id: "h1",
  name: "Zuhause",
  timezone: "Europe/Berlin",
  receipt_mail_at: null,
  auto_add_ebons: false,
  needs_invite: false,
  role: "owner",
  locations: [
    { id: FREEZER, name: "Gefrierschrank", kind: "freezer", sort_order: 1 },
    { id: FRIDGE, name: "Kühlschrank", kind: "fridge", sort_order: 0 },
  ],
  members: [
    {
      user_id: BEN,
      display_name: "ben",
      avatar_url: null,
      role: "member",
      joined_at: "2026-11-02T10:00:00Z",
    },
    {
      user_id: ANNA,
      display_name: "Anna",
      avatar_url: null,
      role: "owner",
      joined_at: "2026-11-01T10:00:00Z",
    },
  ],
};

const household = toHousehold(
  detail,
  {
    rescued_this_week: 2,
    total_added: 14,
    this_month: { eaten: 4, frozen: 1, thrown_away: 1 },
    last_month: { eaten: 2, frozen: 0, thrown_away: 3 },
    last_month_start: "2026-11-01",
    week_streak: 5,
    week_kept: true,
  },
  BEN,
);
const foods = new Map(toFoods(catalog).map((f) => [f.id, f]));

describe("toHousehold", () => {
  it("uses the confirmed household auto-add preference", () => {
    expect(household.autoAddEbons).toBe(false);
    expect(toHousehold({ ...detail, auto_add_ebons: true }, undefined, BEN).autoAddEbons).toBe(
      true,
    );
  });
  it("orders members by joining and locations by sort order, and marks you", () => {
    expect(household.members.map((m) => [m.name, m.initial, m.hue, m.isYou])).toEqual([
      ["Anna", "A", "blue", false],
      ["ben", "B", "peach", true],
    ]);
    expect(household.locations.map((l) => l.kind)).toEqual(["fridge", "freezer"]);
    expect(household.thisMonth).toEqual({ eaten: 4, frozen: 1, discarded: 1 });
    expect(household.lastMonth).toEqual({ eaten: 2, frozen: 0, discarded: 3 });
    expect([household.weekStreak, household.weekKept]).toEqual([5, true]);
  });
});

describe("inOrder", () => {
  const places = ["fridge", "pantry", "new"].map((id) => ({ id }));

  it("keeps a place that was added since, after the ordered ones", () => {
    expect(inOrder(places, ["pantry", "fridge"]).map(({ id }) => id)).toEqual([
      "pantry",
      "fridge",
      "new",
    ]);
  });

  it("does not bring back a place that is gone, and changes nothing the second time", () => {
    const once = inOrder(places, ["gone", "new", "pantry", "fridge"]);
    expect(once.map(({ id }) => id)).toEqual(["new", "pantry", "fridge"]);
    expect(inOrder(once, ["gone", "new", "pantry", "fridge"])).toEqual(once);
  });
});

describe("toFoods", () => {
  it("puts the household's frequent foods first, then the most added", () => {
    expect(toFoods(catalog).map((f) => f.id)).toEqual(["milk", "butter", "cream"]);
  });

  it("includes a custom food that only exists in the outbox", () => {
    const pending = toFoods(catalog, [
      {
        type: "create_food",
        id: "new",
        occurred_at: "2026-12-04T18:00:00+01:00",
        name: "Hummus",
        category: "pantry",
        location_kind: "fridge",
      },
    ]);
    expect(pending[0]).toMatchObject({ id: "new", names: { de: "Hummus", en: "Hummus" } });
  });

  describe("shelf lives the outbox changes", () => {
    const occurred_at = "2026-12-04T18:00:00+01:00";
    const fridge = household.locations[0] as Location;
    const change = (id: string, days?: number | null): Command =>
      days === undefined
        ? { type: "forget_shelf_life", id, occurred_at, food_id: "butter", location_id: FRIDGE }
        : { type: "set_shelf_life", id, occurred_at, food_id: "butter", location_id: FRIDGE, days };
    const butterAfter = (...pending: Command[]) =>
      toFoods(catalog, pending).find((f) => f.id === "butter") as FoodChoice;
    const fridgeAfter = (...pending: Command[]) => predictionAt(butterAfter(...pending), fridge);

    it("estimates as at first once the learned dates are forgotten", () => {
      const listed = (...pending: Command[]) =>
        householdShelfLives([butterAfter(...pending)], household.locations).length;

      expect([listed(), listed(change("a"))]).toEqual([1, 0]);
      expect(fridgeAfter(change("a"))).toEqual({ days: 7, source: "built_in", learnedFrom: 0 });
    });

    it("uses fixed days, and what is under them once unfixed", () => {
      expect(fridgeAfter(change("a", 10))).toEqual({ days: 10, source: "fixed", learnedFrom: 2 });
      expect(fridgeAfter(change("a", 10), change("b", null))).toEqual({
        days: 9,
        source: "learned",
        learnedFrom: 2,
      });
      expect(fridgeAfter(change("a", 10), change("b"))).toEqual({
        days: 10,
        source: "fixed",
        learnedFrom: 0,
      });
      expect(fridgeAfter(change("a", 10), change("b"), change("c", null))).toEqual({
        days: 7,
        source: "built_in",
        learnedFrom: 0,
      });
    });
  });

  it("shows a rename and a new minimum the outbox still holds", () => {
    const at = "2026-12-04T18:00:00+01:00";
    const pending = toFoods(catalog, [
      {
        type: "create_food",
        id: "new",
        occurred_at: at,
        name: "Hummus",
        category: "pantry",
        location_kind: "fridge",
      },
      { type: "rename_food", id: "r", occurred_at: at, food_id: "new", name: " Humus " },
      { type: "set_min_quantity", id: "s", occurred_at: at, food_id: "milk", min_quantity: 4 },
      { type: "set_pack_size", id: "p", occurred_at: at, food_id: "new", pack_size: 4 },
      {
        type: "set_expiry",
        id: "d",
        occurred_at: at,
        lot: { food_id: "milk", location_id: "fridge", expires_on: "2026-12-10" },
        expires_on: "2026-12-10",
        date_kind: "use_by",
        estimated: true,
        confirm_date_kind: true,
      },
    ]);
    expect(pending.find((f) => f.id === "new")).toMatchObject({
      names: { de: "Humus", en: "Humus" },
      short: { de: "Hu", en: "Hu" },
      custom: true,
      packSize: 4,
    });
    expect(pending.find((f) => f.id === "milk")).toMatchObject({
      minQuantity: 4,
      dateKind: "use_by",
    });
  });

  it("gives pending custom spices the spice icon and applies pending icon changes", () => {
    const at = "2026-12-04T18:00:00+01:00";
    const pending = toFoods(catalog, [
      {
        type: "create_food",
        id: "spice-default",
        occurred_at: at,
        name: "Za'atar",
        category: "spices",
        location_kind: "pantry",
      },
      {
        type: "create_food",
        id: "spice-custom",
        occurred_at: at,
        name: "Rauchsalz",
        category: "spices",
        location_kind: "pantry",
        icon: "salt-shaker",
      },
      {
        type: "set_food_icon",
        id: "i1",
        occurred_at: at,
        food_id: "milk",
        icon: "jug",
      },
      {
        type: "set_food_icon",
        id: "i2",
        occurred_at: at,
        food_id: "spice-custom",
        icon: null,
      },
    ]);
    expect(pending.find((f) => f.id === "spice-default")?.icon).toBe("mortar-pestle");
    expect(pending.find((f) => f.id === "spice-custom")?.icon).toBe("mortar-pestle");
    expect(pending.find((f) => f.id === "milk")?.icon).toBe("jug");

    const catalogWithOverride = {
      ...catalog,
      foods: catalog.foods.map((f) =>
        f.id === "milk" ? { ...f, icon: "jug", default_icon: "milk" } : f,
      ),
    };
    const reset = toFoods(catalogWithOverride, [
      { type: "set_food_icon", id: "i3", occurred_at: at, food_id: "milk", icon: null },
    ]);
    expect(reset.find((f) => f.id === "milk")?.icon).toBe("milk");
  });

  it("shows the previous minimum while an undo is waiting to sync", () => {
    const occurred_at = "2026-12-04T18:00:00+01:00";
    const batch = prepareBatch(
      { lots: [], shopping: [], trips: [] },
      [{ type: "set_min_quantity", id: "s", occurred_at, food_id: "milk", min_quantity: 1 }],
      {
        actor: ANNA,
        foods: new Map([["milk", { minQuantity: 0, packSize: null, predictions: {} }]]),
        snapshots: new Map(),
      },
    );
    const foods = toFoods(
      catalog,
      [{ type: "undo", id: "u", event_id: "s", occurred_at }],
      new Map(batch.map(({ command, before }) => [command.id, before])),
    );
    expect(foods.find((f) => f.id === "milk")?.minQuantity).toBe(0);
  });

  it("keeps the tile letters the catalog gives, so look-alike names stay apart", () => {
    const protein = toFoods({
      ...catalog,
      foods: [
        food("protein_pudding", "Proteinpudding", { short: { de: "PP", en: "PP" } }),
        food("protein_yogurt", "Proteinjoghurt", { short: { de: "PJ", en: "PY" } }),
      ],
    });
    expect(Object.fromEntries(protein.map((f) => [f.id, f.short]))).toEqual({
      protein_pudding: { de: "PP", en: "PP" },
      protein_yogurt: { de: "PJ", en: "PY" },
    });
  });

  it("keys predictions by location id and picks a tile colour per category", () => {
    expect(foods.get("butter")).toMatchObject({
      predictions: {
        [FRIDGE]: { fixed: null, learned: { days: 9, count: 2 }, built_in: 7 },
        [FREEZER]: { fixed: null, learned: null, built_in: 90 },
      },
      openedDays: 3,
      tile: "red",
    });
  });
});

describe("toStockItems", () => {
  const lot: Lot = {
    food_id: "milk",
    location_id: FRIDGE,
    expires_on: "2026-12-08",
    units: 2,
    level: "half",
    date_kind: "best_before",
    opened_on: "2026-12-03",
    needs_review: false,
    estimated: false,
    added_by: ANNA,
    // Noon on the phone's own clock: the app shows the day it was there, in any time zone.
    added_at: new Date(2026, 11, 1, 12).toISOString(),
    last_confirmed_at: new Date(2026, 11, 3, 12).toISOString(),
    last_confirmed_by: BEN,
  };

  it("joins a lot with its food, location and member", () => {
    const [item] = toStockItems([lot], foods, household);
    expect(item).toMatchObject({
      key: { food_id: "milk", location_id: FRIDGE, expires_on: "2026-12-08" },
      names: { de: "Milch" },
      location: { name: "Kühlschrank", kind: "fridge" },
      units: 2,
      level: "half",
      openedOn: "2026-12-03",
      addedOn: "2026-12-01",
      confirmedOn: "2026-12-03",
      addedBy: { name: "Anna", initial: "A" },
    });
  });

  it("does not say who added a lot where one person lives alone", () => {
    const alone = toHousehold(
      { ...detail, members: detail.members.filter((member) => member.user_id === ANNA) },
      undefined,
      ANNA,
    );
    expect(toStockItems([lot], foods, alone)[0]?.addedBy).toBeNull();
  });

  it("gives two lots of one food in two places different ids", () => {
    const items = toStockItems([lot, { ...lot, location_id: FREEZER }], foods, household);
    expect(new Set(items.map((i) => i.id)).size).toBe(2);
  });

  it("counts the pieces of a food counted by the piece, and of a dish", () => {
    const eggs = { ...(foods.get("milk") as FoodChoice), id: "eggs", packSize: 10 };
    const counted = new Map([...foods, ["eggs", eggs]]);
    const [milk, egg] = toStockItems([lot, { ...lot, food_id: "eggs" }], counted, household);
    expect([milk?.counted, egg?.counted]).toEqual([false, true]);
    expect([milk?.packSize, egg?.packSize]).toEqual([null, 10]);
  });

  it("leaves out a lot whose food is not known yet", () => {
    expect(toStockItems([{ ...lot, food_id: "gone" }], foods, household)).toEqual([]);
  });

  it("knows the code or receipt line a lot came from", () => {
    const items = toStockItems(
      [
        { ...lot, barcode: "4001513000613" },
        { ...lot, location_id: FREEZER, receipt_text: "MEERSALZSCHINKEN" },
        { ...lot, food_id: "cream" },
      ],
      foods,
      household,
    );
    expect(items.map((i) => i.source)).toEqual([
      { source: "barcode", key: "4001513000613" },
      { source: "receipt_line", key: "MEERSALZSCHINKEN" },
      null,
    ]);
  });
});

describe("remembered links", () => {
  const code: Alias = {
    barcode: "4001513000613",
    food_id: "cream",
    variant: null,
    pack_size: null,
    linked_by: ANNA,
    linked_at: "2026-12-01T10:00:00Z",
    picked: true,
  };
  const line: ReceiptLink = {
    text: "ALDI 317329",
    name: "MEERSALZSCHINKEN",
    store: "aldi",
    food_id: "milk",
    variant: null,
    linked_by: "someone-who-left",
    linked_at: "2026-12-03T10:00:00Z",
    picked: false,
  };

  it("lists codes and lines newest first, by the printed name or the end of the code", () => {
    const links = toRememberedLinks(
      [{ ...code, picked: false }],
      [line, { ...line, text: "TASCHE", name: "TASCHE", food_id: null }],
      foods,
      household,
    );
    expect(
      links.map((l) => [l.source, l.name, l.food?.id ?? null, l.linkedBy?.name ?? null, l.picked]),
    ).toEqual([
      ["receipt_line", "MEERSALZSCHINKEN", "milk", null, false],
      ["receipt_line", "TASCHE", null, null, false],
      ["barcode", "…0613", "cream", "Anna", true],
    ]);
  });

  it("shows a fix and a forgotten link before the server has them", () => {
    const pending = withPendingLinks(
      [code],
      [line],
      [
        {
          type: "link_receipt_text",
          id: "c1",
          occurred_at: "2026-12-04T10:00:00Z",
          text: "ALDI 317329",
          food_id: "cream",
          variant: null,
          picked: true,
        },
        {
          type: "forget_link",
          id: "c2",
          occurred_at: "2026-12-04T10:00:00Z",
          source: "barcode",
          key: "4001513000613",
        },
      ],
      BEN,
    );
    expect(pending).toEqual({
      barcodes: [],
      lines: [
        {
          ...line,
          food_id: "cream",
          picked: true,
          linked_by: BEN,
          linked_at: "2026-12-04T10:00:00Z",
        },
      ],
    });
  });
});

describe("toShopping", () => {
  const milk = {
    id: "1",
    food_id: "milk",
    text: null,
    quantity: 2,
    auto: true,
    added_by: null,
    added_at: "2026-12-04T10:00:00Z",
    checked_at: null,
    checked_by: null,
  };

  it("keeps a restored row in time order across UTC offsets", () => {
    const butter = { ...milk, id: "2", food_id: "butter" };
    const restored = { ...milk, added_at: "2026-12-04T10:30:00+01:00" };
    const entries = [butter, restored];
    expect(toShopping(entries, foods, household, "de").map((item) => item.id)).toEqual([
      "food:milk",
      "food:butter",
    ]);
    expect(entries).toEqual([butter, restored]);
  });

  it("keeps simultaneous variants in the same order when sync replaces their row IDs", () => {
    const oat = { ...milk, id: "2", variant: "Oat" };
    const almond = { ...milk, variant: "almond" };
    const pending = toShopping([almond, oat], foods, household, "en");
    const synced = toShopping(
      [
        { ...oat, id: "3" },
        { ...almond, id: "4" },
      ],
      foods,
      household,
      "en",
    );
    expect(pending.map((item) => item.variant)).toEqual(["Oat", "almond"]);
    expect(synced).toEqual(pending);
  });

  it("names food entries in the language and keys entries by food or text", () => {
    const items = toShopping(
      [
        milk,
        {
          id: "2",
          food_id: null,
          text: "Kerzen",
          quantity: 1,
          auto: false,
          added_by: ANNA,
          added_at: "2026-12-04T10:00:00Z",
          checked_at: "2026-12-04T11:00:00Z",
          checked_by: ANNA,
        },
      ],
      foods,
      household,
      "en",
    );
    expect(items).toMatchObject([
      { id: "food:milk", name: "Milch (en)", units: 2, source: "auto", checked: false },
      {
        id: "text:kerzen",
        name: "Kerzen",
        text: "Kerzen",
        source: "manual",
        checked: true,
        addedBy: { name: "Anna" },
      },
    ]);
    expect(shoppingId({ text: "KERZEN" })).toBe("text:kerzen");
  });
});

describe("toHistory", () => {
  const event = (
    kind: ApiEvent["kind"],
    command: ApiEvent["command"],
    undone = false,
  ): ApiEvent => ({
    id: command.id,
    kind,
    user_id: ANNA,
    occurred_at: command.occurred_at,
    recorded_at: command.occurred_at,
    food_id: "milk",
    units: 1,
    undone,
    command,
  });
  const lot = { food_id: "milk", location_id: FRIDGE, expires_on: "2026-12-08" };

  it("shows stock events with where they happened and skips undone ones", () => {
    const entries = toHistory(
      [
        event("freeze", {
          type: "freeze",
          id: "e3",
          occurred_at: "2026-12-04T09:00:00+01:00",
          lot,
          to_location_id: FREEZER,
          expires_on: null,
        }),
        event("set_level", {
          type: "set_level",
          id: "e2",
          occurred_at: "2026-12-03T09:00:00+01:00",
          lot,
          level: "low",
        }),
        event(
          "use_up",
          { type: "use_up", id: "e1", occurred_at: "2026-12-02T09:00:00+01:00", lot },
          true,
        ),
      ],
      household,
    );
    expect(entries).toMatchObject([
      { kind: "frozen", location: "Gefrierschrank", by: { name: "Anna" } },
      { kind: "level_set", location: "Kühlschrank", level: "low" },
    ]);
  });
});

describe("toScanResult", () => {
  it("fits suggested variants into the stock command limit at a word boundary", () => {
    const result = toScanResult(
      {
        type: "unknown",
        product: null,
        suggested_variant: "Orange with extra vitamins and natural flavouring",
      },
      "7",
      foods,
    );
    expect(result).toMatchObject({ suggestedVariant: "Orange with extra vitamins and natural" });
  });

  it("turns known and suggested codes into foods, and anything else into unknown", () => {
    expect(
      toScanResult({ type: "known", food_id: "milk", variant: null }, "1", foods),
    ).toMatchObject({
      kind: "known",
      food: { id: "milk" },
    });
    expect(
      toScanResult(
        {
          type: "suggested",
          food_ids: ["cream"],
          product: { name: "Schlagsahne", quantity: null },
        },
        "2",
        foods,
      ),
    ).toMatchObject({ kind: "suggested", food: { id: "cream" }, productName: "Schlagsahne" });
    expect(
      toScanResult({ type: "known", food_id: "milk", variant: null, pack_size: 6 }, "4", foods),
    ).toMatchObject({ packSize: 6 });
    expect(
      toScanResult(
        { type: "suggested", food_ids: ["cream"], product: { name: null, quantity: "6 Stück" } },
        "5",
        foods,
      ),
    ).toMatchObject({ packSize: 6 });
    expect(toScanResult({ type: "unknown", product: null }, "3", foods)).toEqual({
      kind: "unknown",
      barcode: "3",
      productName: null,
      suggestedCategory: null,
      suggestedName: null,
      suggestedVariant: null,
    });
    expect(
      toScanResult(
        {
          type: "unknown",
          product: { name: "Coca-Cola Zero 1L", quantity: null },
          suggested_category: "beverages",
          suggested_name: "Coca-Cola",
          suggested_variant: "Zero",
        },
        "6",
        foods,
      ),
    ).toEqual({
      kind: "unknown",
      barcode: "6",
      productName: "Coca-Cola Zero 1L",
      suggestedCategory: "beverages",
      suggestedName: "Coca-Cola",
      suggestedVariant: "Zero",
    });
  });
});

describe("piecesIn", () => {
  it("reads pieces from a package's quantity and ignores weights and volumes", () => {
    expect(
      [
        "10 Stück",
        "6 Stk.",
        "10stk",
        "6er",
        "6er-Pack",
        "6er Pack",
        "12 pcs",
        "4 x",
        "10 Eier",
        "REWE Bio Eier 6er-Pack",
        "Aufbackbrötchen 10 Stk.",
        "Mineralwasser 6x1,5L",
        "Gerolsteiner 12x0,75l",
        "Cola 6x500ml",
        "Bier 24x0,33L",
        "500 g",
        "1 l",
        "3,5er",
        "12x85g",
        "0 Stk",
        "",
        null,
      ].map(piecesIn),
    ).toEqual([
      10,
      6,
      10,
      6,
      6,
      6,
      12,
      4,
      10,
      6,
      10,
      6,
      12,
      6,
      24,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  it("reads packSize from product name when quantity is a weight", () => {
    expect(
      toScanResult(
        {
          type: "suggested",
          food_ids: ["milk"],
          product: { name: "REWE Bio Eier 6er-Pack", quantity: "350 g" },
        },
        "4",
        foods,
      ),
    ).toMatchObject({ packSize: 6 });
  });
});

describe("toReceipt", () => {
  it("keeps what is known of an incomplete receipt together, and nothing for a complete one", () => {
    const missing = { type: "amount_missing", cents: 40 } as const;
    const saved = { items: [], store: "spar", missing, waiting_id: "waiting-1" };
    expect(toReceipt({ ...saved, total_cents: 856, photos: ["page-1"] }, foods).incomplete).toEqual(
      {
        missing,
        totalCents: 856,
        photos: { kind: "saved", receiptId: "waiting-1", ids: ["page-1"] },
      },
    );
    expect(toReceipt(saved, foods).incomplete).toEqual({ missing, totalCents: null, photos: null });
    expect(toReceipt({ ...saved, missing: null, total_cents: 856 }, foods).incomplete).toBeNull();
  });

  it("keeps each line's key, name and units, takes its best match, and keeps what is missing", () => {
    expect(
      toReceipt(
        {
          items: [
            {
              text: "H-MILCH",
              name: "H-MILCH",
              units: 2,
              match: { type: "known", food_id: "milk", variant: null },
            },
            {
              text: "ALDI 665935",
              name: "SCHMAND LF 24%",
              units: 1,
              match: {
                type: "suggested",
                food_ids: ["cream", "milk"],
                product: null,
                variant: "Laktosefrei",
              },
            },
            {
              text: "NATURELLE",
              name: "NATURELLE",
              units: 1,
              match: {
                type: "unknown",
                product: null,
                suggested_category: "beverages",
                suggested_name: "Naturelle",
                suggested_variant: "Still",
              },
            },
            { text: "TRAGETASCHE", name: "TRAGETASCHE", units: 1, match: { type: "not_food" } },
          ],
          missing: { type: "items_missing", count: 1 },
          store: "aldi",
        },
        foods,
      ),
    ).toMatchObject({
      store: "aldi",
      items: [
        { text: "H-MILCH", units: 2, match: { kind: "known", food: { id: "milk" } } },
        {
          text: "ALDI 665935",
          name: "SCHMAND LF 24%",
          units: 1,
          match: { kind: "suggested", food: { id: "cream" }, variant: "Laktosefrei" },
        },
        {
          text: "NATURELLE",
          units: 1,
          match: {
            kind: "unknown",
            suggestedCategory: "beverages",
            suggestedName: "Naturelle",
            suggestedVariant: "Still",
          },
        },
        { text: "TRAGETASCHE", units: 1, match: { kind: "not_food" } },
      ],
      incomplete: { missing: { type: "items_missing", count: 1 } },
    });
  });

  it("keeps the variety empty that a link still waiting to be sent left empty", () => {
    const { items } = toReceipt(
      {
        items: [
          {
            text: "H-MILCH",
            name: "H-MILCH",
            units: 1,
            match: { type: "suggested", food_ids: ["cream"], product: null },
          },
        ],
        missing: null,
        store: "aldi",
      },
      foods,
      [
        {
          type: "link_receipt_text",
          id: "l1",
          occurred_at: "2026-12-04T18:00:00+01:00",
          text: "H-MILCH",
          food_id: "milk",
          variant: null,
          picked: true,
        },
      ],
    );
    // The review fills in the printed name for null only.
    expect(items[0]?.match).toMatchObject({ kind: "known", food: { id: "milk" }, variant: "" });
  });
});

describe("toFood", () => {
  it.each(["milk", "drink-carton", "new-carton", null])(
    "retains catalog suggestions with icon %s",
    (icon) => {
      const variants = ["1,5 %", "3,5 %"];
      const milk = toFood(food("milk", "Milch", { icon, variants }));
      expect(milk.variants).toEqual(variants);
    },
  );

  it("keeps an icon this build has and shows letters for any other", () => {
    expect(toFood(food("milk", "Milch", { icon: "milk" })).icon).toBe("milk");
    expect(toFood(food("kale", "Grünkohl", { icon: "kale-from-a-newer-server" })).icon).toBeNull();
    expect(toFood(food("own", "Omas Soße", { custom: true, icon: null })).icon).toBeNull();
  });

  it("falls back to grey tile for custom categories", () => {
    const customKey = "00000000-0000-4000-8000-000000000099";
    const pending = toPendingFood(
      {
        type: "create_food",
        id: "f1",
        occurred_at: "2026-12-04T18:00:00+01:00",
        name: "Olivenmix",
        category: customKey,
        location_kind: "pantry",
      },
      toCategories(catalog, []),
    );
    expect(pending.tile).toBe("grey");
    expect(pending.kindDays).toEqual({});
    expect(pending.openedDays).toBeNull();
  });

  it("keeps as long once opened as its category says, before the server has seen it", () => {
    const pending = toPendingFood(
      {
        type: "create_food",
        id: "f2",
        occurred_at: "2026-12-04T18:00:00+01:00",
        name: "Hofmilch",
        category: "dairy",
        location_kind: "fridge",
      },
      toCategories(catalog, []),
    );
    expect(pending.openedDays).toBe(3);
  });
});

describe("toCategories", () => {
  it("appends pending custom categories sorted by name and deduplicates synced ones", () => {
    const at = "2026-12-04T18:00:00+01:00";
    const categories = toCategories(catalog, [
      { type: "create_category", id: "c2", occurred_at: at, name: "  Vorrat   Gäste " },
      { type: "create_category", id: "c1", occurred_at: at, name: "apéro" },
      { type: "create_category", id: "dairy", occurred_at: at, name: "Duplicate" },
    ]);
    expect(categories.map((c) => [c.key, c.name.de, c.tile, c.icon])).toEqual([
      ["dairy", "Milchprodukte & Eier", "blue", "milk"],
      ["spreads", "Aufstriche", "red", "jar"],
      ["c1", "apéro", "grey", null],
      ["c2", "Vorrat Gäste", "grey", null],
    ]);
  });
});
