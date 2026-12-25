import type { TFunction } from "i18next";
import { afterEach, describe, expect, it } from "vitest";
import { foodChoice, stockItem } from "../test/fixtures";
import type { FoodChoice, StockItem } from "../ui/model";
import {
  afterShop,
  forgetAnswer,
  forgetShop,
  formatBookedAt,
  formatQuickDelay,
  hostedImportIds,
  nextReminderClock,
  parseCustomReminderTime,
  rememberAnswer,
  rememberImports,
  rememberShop,
  toDatetimeLocal,
  todaysShop,
  todaysShopState,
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
    answered: new Set(),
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
      total: 1,
      check: 0,
      coversCheck: true,
      canRemind: false,
      bookedAt: null,
    });
  });

  describe("with four foods bought again", () => {
    const old = ["milk", "butter", "cheese", "cream"].map((food) =>
      stockItem(`old-${food}`, food, {
        addedOn: "2026-12-11",
        confirmedOn: "2026-12-11",
        openedOn: "2026-12-12",
        expiresOn: "2026-12-19",
      }),
    );
    const bought = old.map((item) =>
      stockItem(`new-${item.foodId}`, item.foodId, {
        addedOn: today,
        confirmedOn: today,
        expiresOn: "2026-12-25",
      }),
    );
    const receipt = {
      shop: bought.map((item) => ({ id: item.id, lot: item.key })),
      foods: new Map([...foods, ["cream", foodChoice("cream", { kindDays: { fridge: 7 } })]]),
    };
    const ids = (...items: StockItem[]) => new Set(items.map((item) => item.id));
    const [milk, butter, cheese, cream] = old as [StockItem, StockItem, StockItem, StockItem];

    it("asks three at most, and an answer makes no room for the fourth", () => {
      const first = view({ ...receipt, stock: [...old, ...bought] });
      expect(first).toMatchObject({ questions: [milk, butter, cheese], total: 3 });

      const stock = [butter, cheese, cream, ...bought];
      const second = view({ ...receipt, stock, answered: ids(milk) });
      expect(second).toMatchObject({ questions: [butter, cheese], total: 3 });

      const last = view({
        ...receipt,
        stock: [cream, ...bought],
        answered: ids(...old.slice(0, 3)),
      });
      expect(last).toMatchObject({ questions: [], total: 3 });
    });

    it("asks nothing more once more than three were answered", () => {
      const answered = new Set(["one", "two", "three", "four"]);
      const shown = view({ ...receipt, stock: [milk, butter, ...bought], answered });
      expect(shown?.questions).toEqual([]);
    });

    it("leaves out of the count what was settled outside the card", () => {
      const stock = [milk, cheese, ...bought];
      expect(view({ ...receipt, stock })).toMatchObject({ questions: [milk, cheese], total: 2 });
    });

    it("gives the places of settled questions back once a late stock arrives", () => {
      const late = view({ ...receipt, stock: [...old, ...bought] });
      expect(late).toMatchObject({ questions: [milk, butter, cheese], total: 3 });

      const current = view({ ...receipt, stock: [cream, ...bought] });
      expect(current).toMatchObject({ questions: [cream], total: 1 });
    });

    it("counts an answered lot once while the stock still asks about it", () => {
      const stock = [...old, ...bought];
      const shown = view({ ...receipt, stock, answered: ids(milk) });
      expect(shown).toMatchObject({ questions: [milk, butter, cheese], total: 3 });
    });
  });

  it("covers the fridge check unless that would ask about more", () => {
    expect(view({ stock: [oldMilk, newMilk, oldButter] })?.coversCheck).toBe(true);
    expect(view({ stock: [oldMilk, newMilk, cheese] })).toMatchObject({
      check: 0,
      coversCheck: false,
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
      total: 0,
      check: 0,
      coversCheck: false,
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

describe("what a receipt added", () => {
  afterEach(() => {
    forgetShop("home");
    forgetShop("auto");
  });

  const milkRow: Bought = { id: "milk-row", lot: newMilk.key };
  const butterRow: Bought = { id: "butter-row", lot: oldButter.key };
  const ebon = {
    id: "ebon",
    items: [{ event_id: "event", name: "Milch", units: 1, ...newMilk.key, variant: null }],
  };

  it("is kept for the day, and a second receipt joins the first", () => {
    rememberShop("home", [milkRow], today);
    rememberShop("home", [butterRow], today);

    expect(todaysShop("home", today)).toEqual([butterRow, milkRow]);
    expect(todaysShop("home", "2026-12-19")).toBeNull();
    expect(todaysShop("other", today)).toBeNull();
  });

  it("keeps the answers until they are undone or a new receipt starts over", () => {
    const answered = () => [...(todaysShopState("home", today)?.answered ?? [])];
    rememberShop("home", [milkRow], today);
    rememberAnswer("home", oldMilk.id);
    rememberAnswer("home", oldButter.id);
    expect(answered()).toEqual([oldMilk.id, oldButter.id]);

    forgetAnswer("home", oldMilk.id);
    expect(answered()).toEqual([oldButter.id]);

    rememberShop("home", [butterRow], today);
    expect(answered()).toEqual([]);
  });

  it("starts over on a new day", () => {
    rememberShop("home", [milkRow], today);
    rememberShop("home", [butterRow], "2026-12-19");

    expect(todaysShop("home", "2026-12-19")).toEqual([butterRow]);
  });

  it("offers an automatic receipt once, so a closed card stays closed", () => {
    rememberImports("auto", [ebon], today);
    expect(todaysShop("auto", today)).toEqual([{ id: "event", lot: newMilk.key }]);
    expect(todaysShopState("auto", today)?.importIds).toEqual(["ebon"]);

    forgetShop("auto");
    rememberImports("auto", [ebon], today);

    expect(todaysShop("auto", today)).toBeNull();
  });

  it("preserves automatic import IDs across same-day manual receipts", () => {
    const secondEbon = {
      id: "ebon-2",
      items: [{ event_id: "event-2", name: "Milch", units: 1, ...newMilk.key, variant: null }],
    };
    rememberImports("home", [secondEbon], today);
    rememberShop("home", [butterRow], today);

    expect(todaysShopState("home", today)?.importIds).toEqual(["ebon-2"]);
  });
});

describe("hostedImportIds", () => {
  const shopState = {
    bought: [{ id: "event", lot: newMilk.key }],
    importIds: ["ebon-1", "ebon-2"],
    answered: new Set<string>(),
    day: today,
  };
  const imports = [
    { id: "ebon-1", seen: false, undone: false },
    { id: "ebon-2", seen: true, undone: false },
    { id: "ebon-3", seen: false, undone: false },
  ];

  it("hosts fresh unseen and un-undone imports when the card has questions or a check", () => {
    const withQuestion = {
      questions: [oldMilk],
      total: 1,
      check: 0,
      coversCheck: true,
      canRemind: false,
      bookedAt: null,
    };
    const withCheck = {
      questions: [],
      total: 0,
      check: 2,
      coversCheck: true,
      canRemind: true,
      bookedAt: null,
    };

    expect([...hostedImportIds(shopState, withQuestion, imports)]).toEqual(["ebon-1"]);
    expect([...hostedImportIds(shopState, withCheck, imports)]).toEqual(["ebon-1"]);
  });

  it("hosts nothing when the card is hidden, disabled, or only shows a booked reminder", () => {
    const bookedOnly = {
      questions: [],
      total: 0,
      check: 0,
      coversCheck: false,
      canRemind: false,
      bookedAt: "2026-12-18T19:00:00",
    };

    expect(hostedImportIds(null, bookedOnly, imports).size).toBe(0);
    expect(hostedImportIds(shopState, null, imports).size).toBe(0);
    expect(hostedImportIds(shopState, bookedOnly, imports).size).toBe(0);
    expect(
      hostedImportIds(
        shopState,
        {
          questions: [oldMilk],
          total: 1,
          check: 0,
          coversCheck: true,
          canRemind: false,
          bookedAt: null,
        },
        [{ id: "ebon-1", seen: false, undone: true }],
      ).size,
    ).toBe(0);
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
