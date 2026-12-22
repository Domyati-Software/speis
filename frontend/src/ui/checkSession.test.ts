import { describe, expect, it } from "vitest";
import {
  createCheckSession,
  hasSessionAnswer,
  isSlotResolvedLive,
  planAnswer,
  planCountedLess,
  planSkip,
  recap,
  reclassifySessionAnswer,
  resolveLessOutcome,
  resolveLiveCursor,
  stepBack,
  undoSessionAnswer,
} from "./checkSession";
import type { DriftAssessment, SmartCheckEntry, SnoozeChange } from "./drift";
import type { Location, StockItem } from "./model";

const fridge: Location = { id: "loc-fridge", name: "Kühlschrank", kind: "fridge" };
const pantry: Location = { id: "loc-pantry", name: "Vorrat", kind: "pantry" };

function makeLot(id: string, foodId: string, overrides: Partial<StockItem> = {}): StockItem {
  const location = overrides.location ?? fridge;
  const confirmedOn = overrides.confirmedOn ?? "2026-12-18";
  return {
    id,
    key: { food_id: foodId, location_id: location.id, expires_on: "2026-12-28", variant: null },
    foodId,
    names: { de: foodId, en: foodId },
    short: { de: "Xx", en: "Xx" },
    icon: null,
    variant: null,
    needsVariant: false,
    category: "dairy",
    tile: "cream",
    location,
    level: "full",
    units: 1,
    expiresOn: "2026-12-28",
    dateKind: "best_before",
    openedOn: null,
    needsReview: false,
    estimated: false,
    homemade: false,
    counted: false,
    predictions: {},
    openedDays: null,
    addedOn: "2026-12-10",
    addedBy: null,
    confirmedOn,
    confirmedAt: `${confirmedOn}T10:00:00+01:00`,
    source: null,
    ...overrides,
  };
}

function makeEntry(item: StockItem): SmartCheckEntry {
  const assessment: DriftAssessment = {
    horizon: 7,
    seenDays: 5,
    drift: 1,
    unsure: true,
    eligible: true,
    reason: { kind: "stale", horizon: 7, seenDays: 5 },
  };
  return { item, assessment };
}

describe("checkSession live resolution", () => {
  it("uses live quantities when a partial transfer lowers units without changing confirmedAt", () => {
    const milkBefore = makeLot("milk-1", "milk", { level: "low", units: 2 });
    const apple = makeLot("apple-1", "apple", { units: 1 });
    const session = createCheckSession(
      [makeEntry(milkBefore), makeEntry(apple)],
      ["milk-1", "apple-1"],
      1000,
    );

    // Another member moved 1 unit away: same id & confirmedAt, now units: 1
    const milkLive = { ...milkBefore, units: 1 };
    const liveStock = new Map([
      [milkLive.id, milkLive],
      [apple.id, apple],
    ]);

    const cursor = resolveLiveCursor(session.slots, session.done, liveStock);
    expect(cursor.done).toBe(0);
    expect(cursor.current?.item.units).toBe(1);
    expect(cursor.locationRemaining).toBe(2);
    if (!cursor.current) throw new Error("expected an active card");

    // Answering Less on the refreshed 1-unit low lot removes the last unit and records it as gone
    const plan = planAnswer(session, cursor.done, cursor.current.item, "less", 2000);
    expect(plan.effect).toEqual({ kind: "less", outcome: { kind: "gone" } });
    expect(recap(plan.next.history)).toMatchObject({
      corrected: 0,
      gone: [{ item: expect.objectContaining({ units: 1 }), outcome: "gone" }],
    });
    expect(plan.command).toMatchObject({
      type: "check_stock",
      food_id: "milk",
      edits: [{ gone: 1 }],
    });

    // Answering Gone / Eaten / Discarded on a refreshed 1-unit lot requests 1 unit, not the stale 2
    const gonePlan = planAnswer(session, cursor.done, cursor.current.item, "gone", 2000);
    expect(gonePlan.command).toMatchObject({ type: "gone", units: 1 });
    expect(gonePlan.effect).toEqual({ kind: "gone", outcome: "gone" });
    expect(recap(gonePlan.next.history).gone[0]?.outcome).toBe("gone");

    const eatenPlan = planAnswer(session, cursor.done, cursor.current.item, "eaten", 2000);
    expect(eatenPlan.command).toMatchObject({ type: "use_up", units: 1 });
    expect(eatenPlan.effect).toEqual({ kind: "gone", outcome: "eaten" });
    expect(recap(eatenPlan.next.history).gone[0]?.outcome).toBe("eaten");

    const discardedPlan = planAnswer(session, cursor.done, cursor.current.item, "discarded", 2000);
    expect(discardedPlan.command).toMatchObject({ type: "discard", units: 1 });
    expect(discardedPlan.effect).toEqual({ kind: "gone", outcome: "discarded" });
    expect(recap(discardedPlan.next.history).gone[0]?.outcome).toBe("discarded");
  });

  it("detects same-day sightings by timestamp instant (including UTC offsets)", () => {
    const milk = makeLot("milk-1", "milk", {
      confirmedOn: "2026-12-18",
      confirmedAt: "2026-12-18T10:00:00+01:00",
    });
    const cheese = makeLot("cheese-1", "cheese", {
      confirmedOn: "2026-12-18",
      confirmedAt: "2026-12-18T10:00:00+01:00",
    });
    const oats = makeLot("oats-1", "oats", { location: pantry });
    const session = createCheckSession(
      [makeEntry(milk), makeEntry(cheese), makeEntry(oats)],
      ["milk-1", "cheese-1", "oats-1"],
      1000,
    );

    // Ben confirmed milk 30 minutes later on the same day (expressed in UTC: 09:30Z = 10:30+01:00)
    const milkConfirmedLater = { ...milk, confirmedAt: "2026-12-18T09:30:00Z" };
    const liveStock = new Map([
      [milkConfirmedLater.id, milkConfirmedLater],
      [cheese.id, cheese],
      [oats.id, oats],
    ]);

    const [firstSlot, secondSlot] = session.slots;
    if (!firstSlot || !secondSlot) throw new Error("expected queued slots");
    expect(isSlotResolvedLive(firstSlot, liveStock)).toBe(true);
    expect(isSlotResolvedLive(secondSlot, liveStock)).toBe(false);

    const cursor = resolveLiveCursor(session.slots, 0, liveStock);
    expect(cursor.done).toBe(1);
    expect(cursor.current?.item.id).toBe("cheese-1");
    expect(cursor.locationRemaining).toBe(1);
  });
});

describe("resolveLessOutcome, derived recap, targeted undo & reclassification", () => {
  it("distinguishes level changes, remaining units (counted and low containers), and depletion", () => {
    expect(resolveLessOutcome(makeLot("a", "milk", { level: "full", units: 1 }))).toEqual({
      kind: "level",
      next: "half",
    });
    expect(resolveLessOutcome(makeLot("b", "milk", { level: "half", units: 2 }))).toEqual({
      kind: "level",
      next: "low",
    });
    expect(resolveLessOutcome(makeLot("c", "milk", { level: "low", units: 2 }))).toEqual({
      kind: "remaining",
      left: 1,
    });
    expect(resolveLessOutcome(makeLot("d", "milk", { level: "low", units: 1 }))).toEqual({
      kind: "gone",
    });
    expect(resolveLessOutcome(makeLot("e", "eggs", { counted: true, units: 3 }))).toEqual({
      kind: "remaining",
      left: 2,
    });
    expect(resolveLessOutcome(makeLot("f", "eggs", { counted: true, units: 1 }))).toEqual({
      kind: "gone",
    });
  });

  it("plans counted-lot remaining edits with honest recap for partial and zero remaining", () => {
    const eggs = makeLot("eggs-1", "eggs", { counted: true, units: 10 });
    const session = createCheckSession([makeEntry(eggs)], ["eggs-1"], 1000);

    const partial = planCountedLess(session, 0, eggs, 4, 2000);
    expect(partial.command).toMatchObject({
      type: "check_stock",
      food_id: "eggs",
      edits: [{ gone: 6, expected_units: 10 }],
    });
    expect(partial.effect).toEqual({ kind: "less", outcome: { kind: "remaining", left: 4 } });
    expect(recap(partial.next.history)).toEqual({
      confirmed: 0,
      corrected: 1,
      skipped: 0,
      gone: [],
    });

    const noneLeft = planCountedLess(session, 0, eggs, 0, 2000);
    expect(noneLeft.command).toMatchObject({
      type: "check_stock",
      food_id: "eggs",
      edits: [{ gone: 10, expected_units: 10 }],
    });
    expect(noneLeft.effect).toEqual({ kind: "less", outcome: { kind: "gone" } });
    expect(recap(noneLeft.next.history)).toMatchObject({
      confirmed: 0,
      corrected: 0,
      skipped: 0,
      gone: [{ item: eggs, commandId: noneLeft.command.id, outcome: "gone" }],
    });
  });

  it("rejects out-of-range counted remaining values instead of silently converting to gone", () => {
    const oneEgg = makeLot("eggs-1", "eggs", { counted: true, units: 1 });
    const session = createCheckSession([makeEntry(oneEgg)], ["eggs-1"], 1000);

    expect(() => planCountedLess(session, 0, oneEgg, 4, 2000)).toThrow(RangeError);
    expect(() => planCountedLess(session, 0, oneEgg, 1, 2000)).toThrow(RangeError);
    expect(() => planCountedLess(session, 0, oneEgg, -1, 2000)).toThrow(RangeError);
  });

  it("undoes an earlier answer by commandId without losing later skips or cursor", () => {
    const eggs = makeLot("eggs-1", "eggs", { counted: true, units: 10 });
    const milk = makeLot("milk-1", "milk", { units: 1 });
    const session = createCheckSession(
      [makeEntry(eggs), makeEntry(milk)],
      ["eggs-1", "milk-1"],
      1000,
    );

    const first = planCountedLess(session, 0, eggs, 4, 2000);
    const snooze: SnoozeChange = { lotId: milk.id, previous: null, written: "2026-12-21" };
    const afterSkip = planSkip(first.next, 1, snooze, 3000);

    const undone = undoSessionAnswer(afterSkip, first.command.id);
    expect(recap(undone.history)).toEqual({
      confirmed: 0,
      corrected: 0,
      skipped: 1,
      gone: [],
    });
    expect(undone.done).toBe(2);
    expect(undone.finishedAt).toBe(3000);
    expect(undone.history).toEqual([{ kind: "skip", slotIndex: 1, snooze }]);
  });

  it("reopens the slot and clears finishedAt when undoing the tail answer", () => {
    const milk = makeLot("milk-1", "milk");
    const cheese = makeLot("cheese-1", "cheese");
    const session = createCheckSession(
      [makeEntry(milk), makeEntry(cheese)],
      ["milk-1", "cheese-1"],
      1000,
    );

    const s1 = planAnswer(session, 0, milk, "eaten", 2000);
    const s2 = planAnswer(s1.next, 1, cheese, "eaten", 3000);
    const reclassified = reclassifySessionAnswer(
      s2.next,
      s1.command.id,
      "cmd-reclassified-milk",
      "discarded",
    );

    // Old commandId for milk is invalidated; new one is active
    expect(hasSessionAnswer(reclassified, s1.command.id)).toBe(false);
    expect(hasSessionAnswer(reclassified, "cmd-reclassified-milk")).toBe(true);
    expect(undoSessionAnswer(reclassified, s1.command.id)).toBe(reclassified);

    // Undoing tail answer (cheese) reopens slot 1 while keeping milk's reclassification intact
    const afterUndoB = undoSessionAnswer(reclassified, s2.command.id);
    expect(afterUndoB.done).toBe(1);
    expect(afterUndoB.finishedAt).toBeNull();
    expect(recap(afterUndoB.history).gone).toEqual([
      expect.objectContaining({
        item: milk,
        commandId: "cmd-reclassified-milk",
        outcome: "discarded",
      }),
    ]);
  });

  it.each(["less", "eaten", "discarded", "gone"] as const)(
    "steps back from %s on Done and records the replacement exactly once",
    (choice) => {
      const item = makeLot("milk-1", "milk");
      const session = createCheckSession([makeEntry(item)], [item.id], 1000);
      const answer = planAnswer(session, 0, item, choice, 2000);
      const back = stepBack(answer.next);
      if (!back) throw new Error("expected an answer to undo");
      expect(back.step).toMatchObject({ commandId: answer.command.id });
      expect(back.next).toEqual(session);
      expect(hasSessionAnswer(back.next, answer.command.id)).toBe(false);

      const replacement = planAnswer(back.next, back.next.done, item, "still", 3000);
      expect(recap(replacement.next.history)).toEqual({
        confirmed: 1,
        corrected: 0,
        skipped: 0,
        gone: [],
      });
      expect(replacement.next.finishedAt).toBe(3000);
      expect(replacement.next.history).toHaveLength(1);
      expect(undoSessionAnswer(replacement.next, answer.command.id)).toBe(replacement.next);
    },
  );

  it("steps back sequentially through answers and skips, including from Done", () => {
    const milk = makeLot("milk-1", "milk", { units: 1 });
    const cheese = makeLot("cheese-1", "cheese", { units: 1 });
    const apple = makeLot("apple-1", "apple", { units: 1 });
    const session = createCheckSession(
      [makeEntry(milk), makeEntry(cheese), makeEntry(apple)],
      ["milk-1", "cheese-1", "apple-1"],
      1000,
    );

    expect(stepBack(session)).toBeNull();

    const s1 = planAnswer(session, 0, milk, "still", 2000);
    const cheeseSnooze: SnoozeChange = {
      lotId: cheese.id,
      previous: "2026-12-20",
      written: "2026-12-21",
    };
    const s2 = planSkip(s1.next, 1, cheeseSnooze, 3000);
    const s3 = planAnswer(s2, 2, apple, "gone", 4000);
    expect(s3.next.finishedAt).toBe(4000);
    expect(recap(s3.next.history)).toMatchObject({
      confirmed: 1,
      corrected: 0,
      skipped: 1,
      gone: [{ item: apple, commandId: s3.command.id, outcome: "gone" }],
    });

    // Step back from Done -> restores apple (gone)
    const back1 = stepBack(s3.next);
    expect(back1?.step).toEqual({
      kind: "gone",
      slotIndex: 2,
      item: apple,
      commandId: s3.command.id,
      outcome: "gone",
    });
    expect(back1?.next.done).toBe(2);
    expect(back1?.next.finishedAt).toBeNull();
    expect(recap(back1?.next.history ?? []).gone).toHaveLength(0);

    // Step back again -> restores cheese (skip with SnoozeChange)
    const back2 = back1 ? stepBack(back1.next) : null;
    expect(back2?.step).toEqual({
      kind: "skip",
      slotIndex: 1,
      snooze: cheeseSnooze,
    });
    expect(back2?.next.done).toBe(1);
    expect(recap(back2?.next.history ?? []).skipped).toBe(0);

    // Step back again -> restores milk (still)
    const back3 = back2 ? stepBack(back2.next) : null;
    expect(back3?.step).toEqual({
      kind: "confirmed",
      slotIndex: 0,
      commandId: s1.command.id,
    });
    expect(back3?.next.done).toBe(0);
    expect(recap(back3?.next.history ?? []).confirmed).toBe(0);
    expect(back3?.next.history).toHaveLength(0);
    expect(back3 ? stepBack(back3.next) : "unexpected").toBeNull();
  });
});
