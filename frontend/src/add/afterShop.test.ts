import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";
import { foodChoice, stockItem } from "../test/fixtures";
import type { FoodChoice, StockItem } from "../ui/model";
import {
  afterShop,
  formatBookedAt,
  formatQuickDelay,
  nextReminderClock,
  parseCustomReminderTime,
  toDatetimeLocal,
} from "./afterShop";
import type { Bought } from "./overlap";

const today = "2026-12-18";
const now = new Date("2026-12-18T18:00:00");
const foods = new Map<string, FoodChoice>(
  ["milk", "butter", "cheese"].map((id) => [id, foodChoice(id, { kindDays: { fridge: 7 } })]),
);

/** An opened milk from a week ago, and the one the receipt just added. */
const oldMilk = stockItem("old-milk", "milk", {
  addedOn: "2026-12-11",
  confirmedOn: "2026-12-11",
  openedOn: "2026-12-12",
  expiresOn: "2026-12-19",
});
const newMilk = stockItem("new-milk", "milk", {
  addedOn: today,
  confirmedOn: today,
  expiresOn: "2026-12-25",
});
/** Nobody has seen it for nine days, and it keeps seven: in real doubt. */
const oldButter = stockItem("butter", "butter", {
  addedOn: "2026-12-09",
  confirmedOn: "2026-12-09",
});
/** Seen five days ago: the check would ask, but it is not in real doubt. */
const cheese = stockItem("cheese", "cheese", { addedOn: "2026-12-13", confirmedOn: "2026-12-13" });
const shop: Bought[] = [{ id: "row", lot: newMilk.key }];

function view(more: Partial<Parameters<typeof afterShop>[0]> & { stock: StockItem[] }) {
  return afterShop({
    shop,
    foods,
    today,
    now,
    skipped: new Set(),
    remindAt: null,
    reachable: true,
    ...more,
  });
}

describe("afterShop", () => {
  it("asks about the older lot the receipt replaced", () => {
    expect(view({ stock: [oldMilk, newMilk] })).toEqual({
      questions: [oldMilk],
      check: 0,
      canRemind: false,
      bookedAt: null,
    });
  });

  it("offers the check for the lots in doubt that the questions do not cover", () => {
    const shown = view({ stock: [oldMilk, newMilk, oldButter, cheese] });

    expect(shown).toMatchObject({ questions: [oldMilk], check: 2, canRemind: true });
  });

  it("does not offer a check while nothing is in real doubt", () => {
    expect(view({ stock: [newMilk, cheese] })).toBeNull();
  });

  it("leaves out the lots this phone skipped", () => {
    expect(view({ stock: [newMilk, oldButter], skipped: new Set(["butter"]) })).toBeNull();
  });

  it("offers the check without a reminder when no push can reach the member", () => {
    const shown = view({ stock: [newMilk, oldButter], reachable: false });

    expect(shown).toMatchObject({ check: 1, canRemind: false });
  });

  it("shows the booked reminder in place of the offer to book one", () => {
    const remindAt = "2026-12-18T19:00:00";

    const shown = view({ stock: [newMilk, oldButter], remindAt });

    expect(shown).toMatchObject({ check: 1, canRemind: false, bookedAt: remindAt });
  });

  it("keeps showing a booked reminder once the receipt's card is closed", () => {
    const remindAt = "2026-12-18T19:00:00";

    expect(view({ shop: null, stock: [oldMilk, newMilk, oldButter], remindAt })).toEqual({
      questions: [],
      check: 0,
      canRemind: false,
      bookedAt: remindAt,
    });
  });

  it("forgets a reminder whose time has passed", () => {
    expect(view({ shop: null, stock: [oldButter], remindAt: "2026-12-18T17:00:00" })).toBeNull();
  });

  it("asks nothing once the receipt was undone", () => {
    expect(view({ stock: [oldMilk, oldButter] })).toBeNull();
  });

  it("shows nothing without a receipt", () => {
    expect(view({ shop: null, stock: [oldMilk, newMilk, oldButter] })).toBeNull();
  });
});

describe("nextReminderClock", () => {
  it.each([
    [["08:00", "17:00"], "2026-12-18T07:59:00", "08:00"],
    [["17:00", "08:00"], "2026-12-18T08:00:00", "17:00"],
    [["08:00", "17:00"], "2026-12-18T18:00:00", "08:00"],
    [[], "2026-12-18T18:00:00", null],
  ])("after %j at %s is %s", (times, at, expected) => {
    expect(nextReminderClock(times, new Date(at))).toBe(expected);
  });
});

const fakeT = ((key: string, params?: Record<string, unknown>) =>
  `${key}:${JSON.stringify(params ?? {})}`) as unknown as TFunction;

describe("formatQuickDelay", () => {
  it.each([
    [30, 'afterShop.inMinutes:{"count":30}'],
    [60, 'afterShop.inHours:{"count":1}'],
    [120, 'afterShop.inHours:{"count":2}'],
    [90, 'afterShop.inHoursMinutes:{"hours":1,"minutes":30}'],
  ])("formats %d minutes", (minutes, expected) => {
    expect(formatQuickDelay(minutes, fakeT)).toBe(expected);
  });
});

describe("formatBookedAt", () => {
  it("uses clock-only format when booked for today", () => {
    const out = formatBookedAt("2026-12-18T19:30:00", today, "de", fakeT);
    expect(out).toMatch(/^afterShop\.booked:\{"time":"19:30"\}$/);
  });

  it("includes short day when booked for a later day", () => {
    const out = formatBookedAt("2026-12-20T09:15:00", today, "en", fakeT);
    expect(out).toContain("afterShop.bookedDay:");
    expect(out).toContain("09:15");
  });
});

describe("parseCustomReminderTime", () => {
  it("accepts times between +5 min and +7 days and rejects outside bounds", () => {
    const valid = toDatetimeLocal(new Date(now.getTime() + 2 * 60 * 60 * 1000));
    const sevenDays = toDatetimeLocal(new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000));
    const tooSoon = toDatetimeLocal(new Date(now.getTime() + 4 * 60 * 1000));
    const tooFar = toDatetimeLocal(new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000 + 60_000));

    expect(parseCustomReminderTime(valid, now)).not.toBeNull();
    expect(parseCustomReminderTime(sevenDays, now)).not.toBeNull();
    expect(parseCustomReminderTime(tooSoon, now)).toBeNull();
    expect(parseCustomReminderTime(tooFar, now)).toBeNull();
    expect(parseCustomReminderTime("", now)).toBeNull();
  });
});
