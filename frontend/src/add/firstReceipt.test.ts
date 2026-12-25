import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { firstReceiptMark, receiptStepsMark } from "../data/device";
import { foodChoice } from "../test/fixtures";
import type { Location } from "../ui/model";
import {
  awaitsFirstReceipt,
  hideFirstReceiptRecap,
  receiptRecap,
  recordFirstReceipt,
} from "./firstReceipt";
import type { SessionEntry } from "./unpack";

const fridge: Location = { id: "fridge", name: "Kühlschrank", kind: "fridge" };
const freezer: Location = { id: "freezer", name: "Gefrierfach", kind: "freezer" };
const pantry: Location = { id: "pantry", name: "Vorratskammer", kind: "pantry" };

function entry(id: string, more: Partial<SessionEntry> = {}): SessionEntry {
  return {
    id,
    commands: [id],
    food: foodChoice(id),
    variant: null,
    location: fridge,
    barcode: null,
    receiptText: null,
    remembered: false,
    expiresOn: "2026-12-20",
    dateKind: "best_before",
    estimated: true,
    units: 1,
    packSize: null,
    fromList: false,
    undone: false,
    ...more,
  };
}

describe("receiptRecap", () => {
  it("counts packs per place, the fullest place first, and names what goes first", () => {
    const recap = receiptRecap([
      entry("rice", { location: pantry, expiresOn: "2027-06-01" }),
      entry("milk", { units: 2, expiresOn: "2026-12-14" }),
      entry("mince", { expiresOn: "2026-12-09" }),
      entry("peas", { location: freezer, units: 3, expiresOn: "2027-03-01" }),
      entry("salt", { location: pantry, expiresOn: null }),
    ]);

    expect(recap.count).toBe(8);
    expect(recap.places.map(({ name, count }) => [name, count])).toEqual([
      ["Gefrierfach", 3],
      ["Kühlschrank", 3],
      ["Vorratskammer", 2],
    ]);
    expect(recap.first).toMatchObject({ entry: { id: "mince" }, expiresOn: "2026-12-09" });
  });

  it("leaves out what was taken back or only waits in the basket", () => {
    const recap = receiptRecap([
      entry("milk"),
      entry("mince", { undone: true, expiresOn: "2026-12-09" }),
      entry("rice", { staged: true, location: pantry }),
    ]);

    expect(recap).toMatchObject({ count: 1, places: [{ name: "Kühlschrank", count: 1 }] });
    expect(recap.first?.entry.id).toBe("milk");
  });

  it("names nothing to go first when nothing has a date", () => {
    expect(receiptRecap([entry("salt", { expiresOn: null })]).first).toBeNull();
  });
});

describe("awaitsFirstReceipt", () => {
  beforeEach(() => {
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    [0, true],
    [49, true],
    [50, false],
    [null, false],
    [undefined, false],
  ])("a household with %s items behind it: %s", (totalAdded, recaps) => {
    expect(awaitsFirstReceipt("home", totalAdded)).toBe(recaps);
  });

  it("recaps once per household on a device", () => {
    firstReceiptMark("home").set();

    expect(awaitsFirstReceipt("home", 3)).toBe(false);
    expect(awaitsFirstReceipt("other", 3)).toBe(true);
  });

  it("stays quiet on a device that cannot remember having shown it", () => {
    vi.unstubAllGlobals();

    expect(awaitsFirstReceipt("home", 0)).toBe(false);
  });
});

describe("recordFirstReceipt", () => {
  beforeEach(() => {
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    });
  });
  afterEach(() => {
    hideFirstReceiptRecap();
    vi.unstubAllGlobals();
  });

  it("remembers the household and returns an undo callback that rolls both back", () => {
    const undo = recordFirstReceipt("home", [entry("milk")], 0, true);

    expect(undo).not.toBeNull();
    expect(firstReceiptMark("home").isSet()).toBe(true);
    expect(recordFirstReceipt("home", [entry("milk")], 1, true)).toBeNull();

    undo?.();
    expect(firstReceiptMark("home").isSet()).toBe(false);
    expect(awaitsFirstReceipt("home", 0)).toBe(true);
  });

  it("does not mark the household seen when totalAdded is unknown or no packs were added", () => {
    expect(recordFirstReceipt("home", [entry("milk")], undefined, true)).toBeNull();
    expect(recordFirstReceipt("home", [entry("milk", { staged: true })], 0, true)).toBeNull();
    expect(firstReceiptMark("home").isSet()).toBe(false);
  });

  it("only ends the steps for a member who stays, and undo brings them back", () => {
    const undo = recordFirstReceipt("home", [entry("milk")], 0, false);

    expect(receiptStepsMark("home").isSet()).toBe(true);
    // No recap was shown, so the next receipt still gets one.
    expect(awaitsFirstReceipt("home", 1)).toBe(true);

    undo?.();
    expect(receiptStepsMark("home").isSet()).toBe(false);
  });

  it("leaves steps alone that the member closed, and that a later household does not get", () => {
    receiptStepsMark("home").set();

    expect(recordFirstReceipt("home", [entry("milk")], 0, false)).toBeNull();
    expect(receiptStepsMark("home").isSet()).toBe(true);
    expect(recordFirstReceipt("old", [entry("milk")], 50, false)).toBeNull();
    expect(receiptStepsMark("old").isSet()).toBe(false);
  });
});
