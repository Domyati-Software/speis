import { describe, expect, it } from "vitest";
import { lotId } from "../data/apply";
import type { ApiCheckOptions, ApiFirstCheck } from "../data/speis";
import { stockItem } from "../test/fixtures";
import {
  answersFor,
  type CheckViewInputs,
  checkIsDue,
  checkView,
  lotOf,
  slotLabel,
} from "./firstCheckState";
import { homeBanners } from "./homeBanner";
import type { StockItem } from "./model";
import { offersCheck, reminderCard } from "./reminderCardState";

const skyr = { food_id: "skyr", location_id: "fridge", expires_on: "2027-01-07", variant: null };
const bread = { food_id: "bread", location_id: "pantry", expires_on: "2027-01-20", variant: null };
const OPTIONS: ApiCheckOptions = {
  lots: [skyr, bread],
  days: ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24"],
  times: ["12:00", "18:00"],
};
const booking = { lot: bread, day: "2026-12-23", time: "18:00" };
const NONE: ApiFirstCheck = {
  status: "none",
  options: null,
  booking: null,
  booked_by: null,
  stale: false,
};
const OFFERED: ApiFirstCheck = { ...NONE, status: "offered", options: OPTIONS };
const BOOKED: ApiFirstCheck = { ...NONE, status: "booked", booking };
const TAKEN: ApiFirstCheck = { ...BOOKED, status: "taken", booked_by: "Leon" };
// While the offer is open, a booking comes with the choices to change it to.
const CHANGEABLE: ApiFirstCheck = { ...BOOKED, options: OPTIONS };

const inputs = (more: Partial<CheckViewInputs>): CheckViewInputs => ({
  check: OFFERED,
  unticked: null,
  picked: null,
  waiting: null,
  place: "card",
  pushOn: false,
  pausedUntil: null,
  expiry: true,
  fridgeCheck: true,
  closed: false,
  ...more,
});

describe("the check's offer", () => {
  it("starts unticked on the soonest lot, the first day and the first reminder time", () => {
    expect(checkView(inputs({}))).toEqual({
      kind: "offer",
      options: OPTIONS,
      choice: { lot: skyr, day: "2026-12-21", time: "12:00" },
      checked: false,
      waiting: false,
      dropped: null,
    });
  });

  it("shows on Home in the reminder card's place only once reminders are on", () => {
    expect(checkView(inputs({ place: "home" })).kind).toBe("hidden");
    expect(checkView(inputs({ place: "home", pushOn: true })).kind).toBe("offer");
    expect(checkView(inputs({ place: "settings", pushOn: true })).kind).toBe("hidden");
  });

  it("keeps the pickers ticked while the booking can change, and unticked after unticking", () => {
    const booked = checkView(inputs({ check: CHANGEABLE }));
    expect(booked).toMatchObject({ kind: "offer", options: OPTIONS, checked: true });
    expect(booked.kind === "offer" && booked.choice).toEqual({
      lot: bread,
      day: "2026-12-23",
      time: "18:00",
    });

    const picked = { lot: bread, day: "2026-12-24", time: "12:00" };
    const cancelled = checkView(inputs({ check: NONE, unticked: OPTIONS, picked }));
    expect(cancelled).toEqual({
      kind: "offer",
      options: OPTIONS,
      choice: picked,
      checked: false,
      waiting: false,
      dropped: null,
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
      options: OPTIONS,
      choice: waiting,
      checked: true,
      waiting: true,
      dropped: null,
    });
  });

  it("shows a change to a booking that waits for reminders to come on", () => {
    const waiting = { ...booking, time: "12:00" };
    expect(checkView(inputs({ check: CHANGEABLE, waiting }))).toMatchObject({
      choice: waiting,
      waiting: true,
      dropped: null,
    });
  });

  it("shows a booking without choices left with only a way to cancel it", () => {
    for (const place of ["card", "home", "settings"] as const) {
      expect(checkView(inputs({ check: BOOKED, place, pushOn: true }))).toEqual({
        kind: "booked",
        booking,
        dropped: null,
      });
    }
    expect(checkView(inputs({ check: CHANGEABLE, place: "settings" })).kind).toBe("booked");
  });

  it("tells the others who booked it, but not on Home", () => {
    expect(checkView(inputs({ check: TAKEN, unticked: OPTIONS }))).toMatchObject({
      kind: "taken",
      by: "Leon",
    });
    expect(checkView(inputs({ check: TAKEN, place: "settings" })).kind).toBe("taken");
    expect(checkView(inputs({ check: TAKEN, place: "home", pushOn: true })).kind).toBe("hidden");
  });

  it("flags a booking whose time is no longer a reminder time", () => {
    // The person replaced 18:00 with noon: the booking stays, and asks for a new time.
    const moved = { ...CHANGEABLE, options: { ...OPTIONS, times: ["12:00"] }, stale: true };
    expect(checkView(inputs({ check: moved }))).toMatchObject({
      kind: "offer",
      checked: true,
      dropped: "time",
      choice: { time: "18:00" },
    });
    expect(checkView(inputs({ check: { ...BOOKED, stale: true }, place: "settings" }))).toEqual({
      kind: "booked",
      booking: { lot: bread, day: "2026-12-23", time: "18:00" },
      dropped: "time",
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
  return stockItem(lotId(skyr), skyr.food_id, { expiresOn: skyr.expires_on, ...more });
}

describe("the landing", () => {
  it("finds the booked lot by its key", () => {
    expect(lotOf([item()], skyr)?.foodId).toBe("skyr");
    expect(lotOf([item()], bread)).toBeUndefined();
  });

  it("offers less only when some would be left", () => {
    expect(answersFor(item())).toEqual(["still", "less", "gone"]);
    expect(answersFor(item({ counted: true, units: 2 }))).toEqual(["still", "less", "gone"]);
    expect(answersFor(item({ counted: true, units: 1 }))).toEqual(["still", "gone"]);
    expect(answersFor(item({ level: "low", units: 1 }))).toEqual(["still", "gone"]);
  });
});

describe("a booking the server would drop", () => {
  const dropped = (more: Partial<CheckViewInputs>) => {
    const view = checkView(inputs({ check: BOOKED, place: "home", pushOn: true, ...more }));
    return view.kind === "booked" || view.kind === "offer" ? view.dropped : undefined;
  };

  it("says why, the time first", () => {
    expect(dropped({})).toBeNull();
    expect(dropped({ pushOn: false })).toBe("device");
    expect(dropped({ expiry: false, pushOn: false })).toBe("expiry");
    expect(dropped({ fridgeCheck: false, pushOn: false })).toBe("fridgeCheck");
    expect(dropped({ pausedUntil: booking.day })).toBe("paused");
    expect(dropped({ pausedUntil: "2026-12-22" })).toBeNull();
    expect(dropped({ check: { ...BOOKED, stale: true }, pushOn: false })).toBe("time");
  });

  it("says so while it can still be changed, but not of an offer nobody booked", () => {
    expect(dropped({ check: CHANGEABLE, place: "card", pushOn: false })).toBe("device");
    expect(dropped({ check: OFFERED, place: "card", pushOn: false })).toBeNull();
  });
});

describe("checkIsDue", () => {
  it("holds while the check can be booked or changed, and for a booking that would be dropped", () => {
    expect(checkIsDue(checkView(inputs({})))).toBe(true);
    expect(checkIsDue(checkView(inputs({ check: CHANGEABLE, pushOn: true })))).toBe(true);
    expect(checkIsDue(checkView(inputs({ check: { ...BOOKED, stale: true } })))).toBe(true);
    const paused = { check: BOOKED, pushOn: true, pausedUntil: booking.day };
    expect(checkIsDue(checkView(inputs(paused)))).toBe(true);
  });

  it("ends once the booking is settled, taken by someone else or closed", () => {
    expect(checkIsDue(checkView(inputs({ check: BOOKED, pushOn: true })))).toBe(false);
    expect(checkIsDue(checkView(inputs({ check: TAKEN })))).toBe(false);
    expect(checkIsDue(checkView(inputs({ closed: true })))).toBe(false);
  });

  it.each([
    { push: "ask", stale: false, card: "offer", dropped: "device" },
    { push: "home-screen-only", stale: true, card: "ios-home-screen", dropped: "time" },
  ] as const)(
    "shows a booking no device receives beside a waiting receipt: $card, stale $stale",
    (row) => {
      const reminders = reminderCard({
        push: row.push,
        accountDevices: 0,
        closed: false,
        expiry: true,
        paused: false,
        stock: [item()],
        today: "2026-12-20",
        attempt: "idle",
      });
      expect(reminders.kind).toBe(row.card);
      const place = offersCheck(reminders) ? "card" : "home";
      const view = checkView(inputs({ check: { ...BOOKED, stale: row.stale }, place }));
      // The reminder card draws every view but "hidden", with the reason as its warning.
      expect(view).toEqual({ kind: "booked", booking, dropped: row.dropped });
      const state = {
        waitingReceipts: true,
        monthlyRecap: false,
        reminders: true,
        invite: true,
        assistant: true,
      };
      expect(homeBanners(state, checkIsDue(view))).toEqual(["reminders", "waitingReceipts"]);
    },
  );
});
