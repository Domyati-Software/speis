import { describe, expect, it } from "vitest";
import { lotId } from "../data/apply";
import type { ApiFirstCheck } from "../data/speis";
import {
  answerCommands,
  answersFor,
  type CheckViewInputs,
  checkView,
  lotOf,
  saysListed,
  slotLabel,
} from "./firstCheckState";
import type { StockItem } from "./model";

const skyr = { food_id: "skyr", location_id: "fridge", expires_on: "2027-01-07", variant: null };
const bread = { food_id: "bread", location_id: "pantry", expires_on: "2027-01-20", variant: null };
const NONE: ApiFirstCheck = {
  status: "none",
  lots: [],
  days: [],
  times: [],
  lot: null,
  day: null,
  time: null,
  booked_by: null,
};
const OFFERED: ApiFirstCheck = {
  ...NONE,
  status: "offered",
  lots: [skyr, bread],
  days: ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24"],
  times: ["12:00", "18:00"],
};
const BOOKED: ApiFirstCheck = {
  ...NONE,
  status: "booked",
  lot: bread,
  day: "2026-12-23",
  time: "18:00",
};
const TAKEN: ApiFirstCheck = { ...BOOKED, status: "taken", booked_by: "Leon" };
// While the offer is open, a booking comes with the choices to change it to.
const CHANGEABLE: ApiFirstCheck = { ...OFFERED, ...BOOKED, lots: OFFERED.lots };

const inputs = (more: Partial<CheckViewInputs>): CheckViewInputs => ({
  check: OFFERED,
  unticked: null,
  picked: null,
  waiting: null,
  place: "card",
  pushOn: false,
  closed: false,
  ...more,
});

describe("the check's offer", () => {
  it("starts unticked on the soonest lot, the first day and the first reminder time", () => {
    expect(checkView(inputs({}))).toEqual({
      kind: "offer",
      offered: OFFERED,
      choice: { lot: skyr, day: "2026-12-21", time: "12:00" },
      checked: false,
      waiting: false,
      stale: false,
    });
  });

  it("shows on Home in the reminder card's place only once reminders are on", () => {
    expect(checkView(inputs({ place: "home" })).kind).toBe("hidden");
    expect(checkView(inputs({ place: "home", pushOn: true })).kind).toBe("offer");
    expect(checkView(inputs({ place: "settings", pushOn: true })).kind).toBe("hidden");
  });

  it("keeps the pickers ticked while the booking can change, and unticked after unticking", () => {
    const booked = checkView(inputs({ check: CHANGEABLE }));
    expect(booked).toMatchObject({ kind: "offer", offered: CHANGEABLE, checked: true });
    expect(booked.kind === "offer" && booked.choice).toEqual({
      lot: bread,
      day: "2026-12-23",
      time: "18:00",
    });

    const picked = { lot: bread, day: "2026-12-24", time: "12:00" };
    const cancelled = checkView(inputs({ check: NONE, unticked: OFFERED, picked }));
    expect(cancelled).toEqual({
      kind: "offer",
      offered: OFFERED,
      choice: picked,
      checked: false,
      waiting: false,
      stale: false,
    });
  });

  it("follows the server once nothing is offered, unless the person unticked it here", () => {
    // Paused, closed elsewhere or out of lots: the offer from before is gone.
    expect(checkView(inputs({ check: NONE })).kind).toBe("hidden");
  });

  it("keeps a tick before reminders are on to itself until they are", () => {
    const waiting = { lot: bread, day: "2026-12-22", time: "18:00" };
    expect(checkView(inputs({ waiting }))).toEqual({
      kind: "offer",
      offered: OFFERED,
      choice: waiting,
      checked: true,
      waiting: true,
      stale: false,
    });
  });

  it("shows a booking without choices left with only a way to cancel it", () => {
    const booking = { lot: bread, day: "2026-12-23", time: "18:00" };
    for (const place of ["card", "home", "settings"] as const) {
      expect(checkView(inputs({ check: BOOKED, place }))).toEqual({
        kind: "booked",
        booking,
        stale: false,
      });
    }
    expect(checkView(inputs({ check: CHANGEABLE, place: "settings" })).kind).toBe("booked");
  });

  it("tells the others who booked it, but not on Home", () => {
    expect(checkView(inputs({ check: TAKEN, unticked: OFFERED }))).toMatchObject({
      kind: "taken",
      by: "Leon",
    });
    expect(checkView(inputs({ check: TAKEN, place: "settings" })).kind).toBe("taken");
    expect(checkView(inputs({ check: TAKEN, place: "home", pushOn: true })).kind).toBe("hidden");
  });

  it("flags a booking whose time is no longer a reminder time", () => {
    // The person replaced 18:00 with noon: the booking stays, and asks for a new time.
    const moved = { ...CHANGEABLE, times: ["12:00"], stale: true };
    expect(checkView(inputs({ check: moved }))).toMatchObject({
      kind: "offer",
      checked: true,
      stale: true,
      choice: { time: "18:00" },
    });
    expect(checkView(inputs({ check: { ...BOOKED, stale: true }, place: "settings" }))).toEqual({
      kind: "booked",
      booking: { lot: bread, day: "2026-12-23", time: "18:00" },
      stale: true,
    });
  });

  it("goes away when closed, while loading, and when there is nothing to offer", () => {
    expect(checkView(inputs({ closed: true })).kind).toBe("hidden");
    expect(checkView(inputs({ check: undefined })).kind).toBe("hidden");
    expect(checkView(inputs({ check: NONE })).kind).toBe("hidden");
  });
});

describe("the check's slot", () => {
  it.each([
    ["2026-12-21", "12:00", "de", "Mo., 12 Uhr"],
    ["2026-12-21", "08:30", "de", "Mo., 8:30 Uhr"],
    ["2026-12-21", "12:00", "en", "Mon at noon"],
    ["2026-12-22", "08:00", "en", "Tue at 8 AM"],
    ["2026-12-22", "18:30", "en", "Tue at 6:30 PM"],
  ] as const)("%s %s reads %s %s", (day, time, language, label) => {
    expect(slotLabel(day, time, language)).toBe(label);
  });
});

function item(more: Partial<StockItem> = {}): StockItem {
  return {
    id: lotId(skyr),
    key: skyr,
    foodId: "skyr",
    names: { de: "Skyr", en: "Skyr" },
    short: { de: "SK", en: "SK" },
    icon: null,
    variant: null,
    needsVariant: false,
    category: "dairy",
    tile: "blue",
    location: { id: "fridge", name: "Kühlschrank", kind: "fridge" },
    level: "full",
    units: 1,
    expiresOn: skyr.expires_on,
    dateKind: "best_before",
    openedOn: null,
    needsReview: false,
    estimated: false,
    homemade: false,
    counted: false,
    predictions: {},
    openedDays: null,
    addedOn: "2026-12-18",
    addedBy: null,
    confirmedOn: "2026-12-18",
    source: null,
    ...more,
  };
}

describe("the landing", () => {
  it("finds the booked lot by its key", () => {
    expect(lotOf([item()], skyr)?.foodId).toBe("skyr");
    expect(lotOf([item()], bread)).toBeUndefined();
  });

  it("answers with the fridge check's commands", () => {
    const types = (answer: "still" | "less" | "gone", lot: StockItem) =>
      answerCommands(answer, lot).map((command) => command.type);
    expect(types("still", item())).toEqual(["confirm"]);
    expect(types("less", item())).toEqual(["set_level", "confirm"]);
    expect(types("less", item({ level: "low", units: 2 }))).toEqual(["use_up", "confirm"]);
    expect(types("less", item({ counted: true, units: 6 }))).toEqual(["use_up", "confirm"]);
    expect(types("gone", item({ units: 2 }))).toEqual(["gone"]);
  });

  it("says the food went on the list only for gone, and only from its own command", () => {
    const listing = new Set(["gone-1", "less-1"]);
    expect(saysListed("gone", ["gone-1"], listing)).toBe(true);
    // Less from half to low can restock too, but only gone shows the list and its Undo.
    expect(saysListed("less", ["less-1", "confirm-1"], listing)).toBe(false);
    expect(saysListed("gone", ["gone-2"], listing)).toBe(false);
  });

  it("offers less only when some would be left", () => {
    expect(answersFor(item())).toEqual(["still", "less", "gone"]);
    expect(answersFor(item({ counted: true, units: 2 }))).toEqual(["still", "less", "gone"]);
    expect(answersFor(item({ counted: true, units: 1 }))).toEqual(["still", "gone"]);
    expect(answersFor(item({ level: "low", units: 1 }))).toEqual(["still", "gone"]);
  });
});
