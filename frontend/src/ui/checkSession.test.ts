import { describe, expect, it } from "vitest";
import {
  canRestoreUndo,
  createCheckSession,
  isSlotResolvedLive,
  planAnswer,
  planCountedLess,
  planSkip,
  resolveLessOutcome,
  resolveLiveCursor,
  stepBack,
  undoSessionAnswer,
} from "./checkSession";
import type { DriftAssessment, SmartCheckEntry } from "./drift";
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
    expect(plan.next.corrected).toBe(0);
    expect(plan.next.gone).toHaveLength(1);
    expect(plan.next.gone[0]?.item.units).toBe(1);
    expect(plan.command).toMatchObject({
      type: "check_stock",
      food_id: "milk",
      edits: [{ gone: 1 }],
    });

    // Answering Gone / Eaten / Discarded on a refreshed 1-unit lot requests 1 unit, not the stale 2
    const gonePlan = planAnswer(session, cursor.done, cursor.current.item, "gone", 2000);
    expect(gonePlan.command).toMatchObject({ type: "gone", units: 1 });
    expect(gonePlan.effect).toEqual({ kind: "gone", outcome: "gone" });
    expect(gonePlan.next.gone[0]?.outcome).toBe("gone");

    const eatenPlan = planAnswer(session, cursor.done, cursor.current.item, "eaten", 2000);
    expect(eatenPlan.command).toMatchObject({ type: "use_up", units: 1 });
    expect(eatenPlan.effect).toEqual({ kind: "gone", outcome: "eaten" });
    expect(eatenPlan.next.gone[0]?.outcome).toBe("eaten");

    const discardedPlan = planAnswer(session, cursor.done, cursor.current.item, "discarded", 2000);
    expect(discardedPlan.command).toMatchObject({ type: "discard", units: 1 });
    expect(discardedPlan.effect).toEqual({ kind: "gone", outcome: "discarded" });
    expect(discardedPlan.next.gone[0]?.outcome).toBe("discarded");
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

describe("resolveLessOutcome & Undo scoping", () => {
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

  it("allows Undo restoration only for the exact originating run and transition", () => {
    const milk = makeLot("milk-1", "milk", { level: "low", units: 2 });
    const run1 = createCheckSession([makeEntry(milk)], ["milk-1"], 1000);
    const { next } = planAnswer(run1, 0, milk, "less", 2000);

    // Same run, exact transition -> can restore
    expect(canRestoreUndo(next, run1.runId, next.transition)).toBe(true);
    // Later transition in the same run (e.g. Skip) -> must not clobber
    expect(
      canRestoreUndo({ ...next, transition: next.transition + 1 }, run1.runId, next.transition),
    ).toBe(false);
    // Different run (e.g. switched scope or reopened) -> must not clobber
    const run2 = createCheckSession([makeEntry(milk)], ["milk-1"], 3000);
    expect(canRestoreUndo(run2, run1.runId, next.transition)).toBe(false);
    // Closed / deleted run -> must not resurrect
    expect(canRestoreUndo(null, run1.runId, next.transition)).toBe(false);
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
    expect(partial.next.corrected).toBe(1);
    expect(partial.next.gone).toHaveLength(0);

    const noneLeft = planCountedLess(session, 0, eggs, 0, 2000);
    expect(noneLeft.command).toMatchObject({
      type: "check_stock",
      food_id: "eggs",
      edits: [{ gone: 10, expected_units: 10 }],
    });
    expect(noneLeft.effect).toEqual({ kind: "less", outcome: { kind: "gone" } });
    expect(noneLeft.next.corrected).toBe(0);
    expect(noneLeft.next.gone).toHaveLength(1);
  });

  it("rejects out-of-range counted remaining values instead of silently converting to gone", () => {
    const oneEgg = makeLot("eggs-1", "eggs", { counted: true, units: 1 });
    const session = createCheckSession([makeEntry(oneEgg)], ["eggs-1"], 1000);

    expect(() => planCountedLess(session, 0, oneEgg, 4, 2000)).toThrow(RangeError);
    expect(() => planCountedLess(session, 0, oneEgg, 1, 2000)).toThrow(RangeError);
    expect(() => planCountedLess(session, 0, oneEgg, -1, 2000)).toThrow(RangeError);
  });

  it("undoes an earlier answer by commandId without losing later skips", () => {
    const eggs = makeLot("eggs-1", "eggs", { counted: true, units: 10 });
    const milk = makeLot("milk-1", "milk", { units: 1 });
    const session = createCheckSession(
      [makeEntry(eggs), makeEntry(milk)],
      ["eggs-1", "milk-1"],
      1000,
    );

    const first = planCountedLess(session, 0, eggs, 4, 2000);
    const afterSkip = planSkip(first.next, 1, milk.id, null, 3000);

    const undone = undoSessionAnswer(afterSkip, first.command.id);
    expect(undone.corrected).toBe(0);
    expect(undone.skipped).toBe(1);
    expect(undone.gone).toHaveLength(0);
    expect(undone.history).toHaveLength(1);
    expect(undone.history[0]).toMatchObject({ kind: "skip", lotId: "milk-1" });
  });

  it.each(["less", "eaten", "discarded", "gone"] as const)(
    "steps back from %s on Done and records the replacement exactly once",
    (choice) => {
      const item = makeLot("milk-1", "milk");
      const session = createCheckSession([makeEntry(item)], [item.id], 1000);
      const answer = planAnswer(session, 0, item, choice, 2000);
      const back = stepBack(answer.next);
      if (!back) throw new Error("expected an answer to undo");
      expect(back.step).toMatchObject({ kind: "answer", commandId: answer.command.id });
      expect(back.next).toEqual({ ...session, transition: 2 });
      expect(canRestoreUndo(back.next, session.runId, answer.next.transition)).toBe(false);

      const replacement = planAnswer(back.next, back.next.done, item, "still", 3000);
      expect(replacement.next).toMatchObject({
        confirmed: 1,
        corrected: 0,
        gone: [],
        finishedAt: 3000,
      });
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
    const s2 = planSkip(s1.next, 1, cheese.id, "2026-12-20", 3000);
    const s3 = planAnswer(s2, 2, apple, "gone", 4000);
    expect(s3.next.finishedAt).toBe(4000);
    expect(s3.next.confirmed).toBe(1);
    expect(s3.next.skipped).toBe(1);
    expect(s3.next.gone).toHaveLength(1);

    // Step back from Done -> restores apple (gone)
    const back1 = stepBack(s3.next);
    expect(back1?.step).toEqual({
      kind: "answer",
      slotIndex: 2,
      lotId: "apple-1",
      commandId: s3.command.id,
      outcome: "gone",
    });
    expect(back1?.next.done).toBe(2);
    expect(back1?.next.finishedAt).toBeNull();
    expect(back1?.next.gone).toHaveLength(0);

    // Step back again -> restores cheese (skip with prior snooze date)
    const back2 = back1 ? stepBack(back1.next) : null;
    expect(back2?.step).toEqual({
      kind: "skip",
      slotIndex: 1,
      lotId: "cheese-1",
      previousSnoozeUntil: "2026-12-20",
    });
    expect(back2?.next.done).toBe(1);
    expect(back2?.next.skipped).toBe(0);

    // Step back again -> restores milk (still)
    const back3 = back2 ? stepBack(back2.next) : null;
    expect(back3?.step).toEqual({
      kind: "answer",
      slotIndex: 0,
      lotId: "milk-1",
      commandId: s1.command.id,
      outcome: "confirmed",
    });
    expect(back3?.next.done).toBe(0);
    expect(back3?.next.confirmed).toBe(0);
    expect(back3?.next.history).toHaveLength(0);
    expect(back3 ? stepBack(back3.next) : "unexpected").toBeNull();
  });
});
