import { QueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Command, SpeisData } from "../data/speis";
import { createSync } from "../data/sync";
import { foodChoice, stockItem } from "../test/fixtures";
import type { FoodChoice, StockItem } from "../ui/model";
import {
  afterShop,
  answeredLots,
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

  it("asks nothing more once more than three were answered", () => {
    const answered = new Set(["one", "two", "three", "four"]);
    const newButter = { ...newMilk, id: "new-butter", foodId: "butter" };
    const butter = { ...oldMilk, id: "old-butter", foodId: "butter" };
    const at = (item: StockItem) => ({ ...item, key: { ...item.key, food_id: item.foodId } });
    const stock = [oldMilk, newMilk, at(butter), at(newButter)];
    const both = [...shop, { id: "butter-row", lot: at(newButter).key }];
    expect(view({ stock, shop: both })?.questions).toHaveLength(2);
    expect(view({ stock, shop: both, answered })?.questions ?? []).toEqual([]);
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

// Every row of the table on the count in docs/design.md, with the outbox the answers go through.
describe("the count on the card", () => {
  const [milk, butter, cream, yogurt] = ["milk", "butter", "cream", "yogurt"].map((food) =>
    stockItem(`old-${food}`, food, {
      addedOn: "2026-12-11",
      confirmedOn: "2026-12-11",
      openedOn: "2026-12-12",
      expiresOn: "2026-12-19",
    }),
  ) as [StockItem, StockItem, StockItem, StockItem];
  const opened = [milk, butter, cream];
  const bought = [milk, butter, cream, yogurt].map((item) =>
    stockItem(`new-${item.foodId}`, item.foodId, {
      addedOn: today,
      confirmedOn: today,
      expiresOn: "2026-12-25",
    }),
  );
  const kinds = new Map(
    bought.map(({ foodId }) => [foodId, foodChoice(foodId, { kindDays: { fridge: 7 } })]),
  );

  /** A phone that just added a receipt with `count` of the foods, and the server it talks to. */
  function phone(count = 3) {
    const server = { online: true, refuses: false };
    const data = {
      stock: async () => ({ lots: [], shopping: [], trips: [] }),
      foods: async () => ({ categories: [], foods: [], frequent: [] }),
      send: async (_: string, commands: Command[]) => {
        if (!server.online) throw new TypeError("offline");
        return commands.map(({ id }) =>
          server.refuses
            ? { id, status: "rejected", reason: "stock_changed" }
            : { id, status: "applied", reason: null },
        );
      },
    } as Partial<SpeisData> as SpeisData;
    const sync = createSync(data, new QueryClient(), null);
    const receipt = () =>
      rememberShop(
        "home",
        bought.slice(0, count).map((item) => ({ id: item.id, lot: item.key })),
        today,
      );
    receipt();
    let sent = 0;
    return {
      server,
      sync,
      receipt,
      answer(item: StockItem) {
        const commandId = `answer-${++sent}`;
        const occurred_at = now.toISOString();
        sync.enqueue("home", [
          { command: { type: "confirm", id: commandId, occurred_at, lot: item.key } },
        ]);
        rememberAnswer("home", item.id, commandId);
        return commandId;
      },
      /** What the card shows while the stock lists these older lots as not seen since. */
      count(...open: StockItem[]) {
        const state = todaysShopState("home", today);
        const shown = view({
          shop: state?.bought ?? null,
          answered: answeredLots(state, sync.stands),
          stock: [...open, ...bought],
          foods: kinds,
        });
        if (!shown?.questions.length) return "no question";
        const step = shown.total - shown.questions.length + 1;
        return `${shown.questions[0]?.foodId} ${step} / ${shown.total}`;
      },
    };
  }

  afterEach(() => {
    forgetShop("home");
    vi.restoreAllMocks();
  });
  const refusal = () => vi.spyOn(console, "warn").mockImplementation(() => undefined);

  it("counts an answer at the tap, also offline", async () => {
    const { server, sync, answer, count } = phone();
    expect(count(...opened)).toBe("milk 1 / 3");
    server.online = false;
    answer(milk);
    expect(count(butter, cream)).toBe("butter 2 / 3");
    await sync.settled();
    expect(count(butter, cream)).toBe("butter 2 / 3");
  });

  it("stays when the server takes the answer", async () => {
    const { sync, answer, count } = phone();
    answer(milk);
    await sync.settled();
    expect(sync.entries()).toEqual([]);
    expect(count(butter, cream)).toBe("butter 2 / 3");
  });

  it("drops an answer the server refused, also once its food is settled elsewhere", async () => {
    refusal();
    const { server, sync, answer, count } = phone();
    server.refuses = true;
    answer(milk);
    expect(count(butter, cream)).toBe("butter 2 / 3");
    await sync.settled();
    expect(count(...opened)).toBe("milk 1 / 3");
    expect(count(butter, cream)).toBe("butter 1 / 2");
  });

  it("counts the second answer after the first was refused", async () => {
    refusal();
    const { server, sync, answer, count } = phone();
    server.refuses = true;
    answer(milk);
    await sync.settled();
    server.refuses = false;
    answer(milk);
    await sync.settled();
    expect(count(butter, cream)).toBe("butter 2 / 3");
  });

  it("drops an answer when its undo is tapped, before and after it was saved", async () => {
    const { server, sync, answer, count } = phone();
    server.online = false;
    const waiting = answer(milk);
    await sync.settled();
    await sync.undo("home", waiting);
    expect(count(...opened)).toBe("milk 1 / 3");
    expect(count(butter, cream)).toBe("butter 1 / 2");

    server.online = true;
    const saved = answer(milk);
    await sync.settled();
    void sync.undo("home", saved);
    expect(count(...opened)).toBe("milk 1 / 3");
    expect(count(butter, cream)).toBe("butter 1 / 2");
  });

  it("leaves the answer out when the server takes the undo", async () => {
    const { sync, answer, count } = phone();
    const id = answer(milk);
    await sync.settled();
    void sync.undo("home", id);
    await sync.settled();
    expect(count(...opened)).toBe("milk 1 / 3");
    expect(count(butter, cream)).toBe("butter 1 / 2");
  });

  it("counts the answer again when the server refuses the undo", async () => {
    refusal();
    const { server, sync, answer, count } = phone(4);
    const id = answer(milk);
    await sync.settled();
    server.refuses = true;
    void sync.undo("home", id);
    expect(count(...opened, yogurt)).toBe("milk 1 / 3");
    await sync.settled();
    expect(count(butter, cream, yogurt)).toBe("butter 2 / 3");
  });

  it("leaves out a question settled outside the card, and keeps the step", () => {
    const { count } = phone();
    expect(count(milk, cream)).toBe("milk 1 / 2");
    expect(count(butter, cream)).toBe("butter 1 / 2");
  });

  it("asks again, and counts once, what another phone undid", async () => {
    const { sync, answer, count } = phone();
    answer(milk);
    await sync.settled();
    expect(count(...opened)).toBe("milk 1 / 3");
    expect(count(butter, cream)).toBe("butter 2 / 3");
  });

  it("grows when a second open pack of the same food comes up", () => {
    const { answer, count } = phone(2);
    const second = { ...milk, id: "second-milk", key: { ...milk.key, expires_on: "2026-12-20" } };
    expect(count(milk, second, butter)).toBe("milk 1 / 2");
    answer(milk);
    expect(count(second, butter)).toBe("milk 2 / 3");
  });

  it("asks three at most: an answer makes no room for a fourth, a food settled elsewhere does", () => {
    const { answer, count } = phone(4);
    expect(count(...opened, yogurt)).toBe("milk 1 / 3");
    expect(count(butter, cream, yogurt)).toBe("butter 1 / 3");
    expect(count(yogurt)).toBe("yogurt 1 / 1");
    answer(milk);
    expect(count(butter, cream, yogurt)).toBe("butter 2 / 3");
    answer(butter);
    answer(cream);
    expect(count(yogurt)).toBe("no question");
  });

  it("starts over with a new receipt, whatever becomes of the earlier answers", async () => {
    refusal();
    const { server, sync, receipt, answer, count } = phone();
    const id = answer(milk);
    await sync.settled();
    receipt();
    expect(count(butter, cream)).toBe("butter 1 / 2");
    server.refuses = true;
    void sync.undo("home", id);
    await sync.settled();
    expect(count(butter, cream)).toBe("butter 1 / 2");
  });

  it("is forgotten by a reload, and a mailed receipt comes back with what is still open", async () => {
    phone().answer(milk);
    vi.resetModules();
    const reloaded = await import("./afterShop");
    expect(reloaded.todaysShopState("home", today)).toBeNull();
    const items = bought.slice(0, 3).map((item) => ({
      event_id: item.id,
      name: item.foodId,
      units: 1,
      ...item.key,
      variant: null,
    }));
    reloaded.rememberImports("home", [{ id: "ebon", items }], today);
    expect(reloaded.todaysShopState("home", today)?.answers).toEqual([]);
  });

  it("is forgotten when the card is closed", () => {
    const { answer, count } = phone();
    answer(milk);
    forgetShop("home");
    expect(count(butter, cream)).toBe("no question");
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
    answers: [],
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
