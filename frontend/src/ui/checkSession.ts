import {
  checkStockCommand,
  confirmCommand,
  goneCommand,
  lotEdit,
  setLevelCommand,
} from "../data/commands";
import type { Command } from "../data/speis";
import type { DriftReason, SmartCheckEntry } from "./drift";
import type { Level, StockItem } from "./model";

export type Outcome = "gone" | "eaten" | "discarded";
export type GoneLot = { item: StockItem; commandId: string; outcome: Outcome };

export type CheckQueueSlot = {
  id: string;
  baselineConfirmedAt: string;
  reason: DriftReason;
};

/** One run through the fridge. It survives a detour to the add screen for something missing. */
export type CheckSession = {
  runId: string;
  transition: number;
  slots: CheckQueueSlot[];
  before: ReadonlySet<string>;
  done: number;
  confirmed: number;
  corrected: number;
  skipped: number;
  gone: GoneLot[];
  startedAt: number;
  finishedAt: number | null;
};

export type LessOutcome =
  | { kind: "level"; next: Level }
  | { kind: "remaining"; left: number }
  | { kind: "gone" };

export type AnswerEffect =
  | { kind: "still" }
  | { kind: "less"; outcome: LessOutcome }
  | { kind: "gone" };

export type AnswerPlan = {
  command: Command;
  next: CheckSession;
  effect: AnswerEffect;
};

export type LiveCheckCursor = {
  done: number;
  current: { item: StockItem; reason: DriftReason } | null;
  locationRemaining: number;
};

const LOWER: Record<Level, Level | null> = { full: "half", half: "low", low: null };

let nextRunSeq = 1;

function instantMs(iso: string): number {
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function createCheckSession(
  entries: readonly SmartCheckEntry[],
  allStockIds: readonly string[],
  now = Date.now(),
): CheckSession {
  const slots: CheckQueueSlot[] = entries.map(({ item, assessment }) => ({
    id: item.id,
    baselineConfirmedAt: item.confirmedAt,
    reason: assessment.reason,
  }));
  return {
    runId: `run-${nextRunSeq++}`,
    transition: 0,
    slots,
    before: new Set(allStockIds),
    done: 0,
    confirmed: 0,
    corrected: 0,
    skipped: 0,
    gone: [],
    startedAt: now,
    finishedAt: slots.length === 0 ? now : null,
  };
}

/** True when a queued lot disappeared or received a newer sighting instant since the run started. */
export function isSlotResolvedLive(
  slot: CheckQueueSlot,
  liveStock: ReadonlyMap<string, StockItem>,
): boolean {
  const live = liveStock.get(slot.id);
  if (!live) return true;
  return instantMs(live.confirmedAt) > instantMs(slot.baselineConfirmedAt);
}

/**
 * Resolves the next active card and remaining location count against live stock in one pass,
 * skipping lots removed or confirmed by another member while keeping live quantities/levels.
 */
export function resolveLiveCursor(
  slots: readonly CheckQueueSlot[],
  from: number,
  liveStock: ReadonlyMap<string, StockItem>,
): LiveCheckCursor {
  let index = from;
  while (index < slots.length) {
    const slot = slots[index];
    if (!slot || !isSlotResolvedLive(slot, liveStock)) break;
    index += 1;
  }
  const activeSlot = slots[index];
  const activeItem = activeSlot ? liveStock.get(activeSlot.id) : undefined;
  if (!activeSlot || !activeItem) {
    return { done: index, current: null, locationRemaining: 0 };
  }
  let locationRemaining = 0;
  for (let i = index; i < slots.length; i++) {
    const slot = slots[i];
    if (!slot) break;
    if (isSlotResolvedLive(slot, liveStock)) continue;
    const item = liveStock.get(slot.id);
    if (!item || item.location.id !== activeItem.location.id) break;
    locationRemaining += 1;
  }
  return {
    done: index,
    current: { item: activeItem, reason: activeSlot.reason },
    locationRemaining,
  };
}

/** Single discriminated outcome for the Less button so command, toast, and recap always agree. */
export function resolveLessOutcome(item: StockItem): LessOutcome {
  const lower = item.counted ? null : LOWER[item.level];
  if (lower) return { kind: "level", next: lower };
  const left = item.units - 1;
  return left <= 0 ? { kind: "gone" } : { kind: "remaining", left };
}

export function planAnswer(
  session: CheckSession,
  done: number,
  item: StockItem,
  kind: "still" | "less" | "gone",
  now = Date.now(),
): AnswerPlan {
  const next: CheckSession = {
    ...session,
    transition: session.transition + 1,
    done: done + 1,
  };
  let command: Command;
  let effect: AnswerEffect;

  if (kind === "still") {
    command = confirmCommand(item);
    next.confirmed += 1;
    effect = { kind: "still" };
  } else if (kind === "less") {
    const outcome = resolveLessOutcome(item);
    effect = { kind: "less", outcome };
    if (outcome.kind === "level") {
      command = setLevelCommand(item, outcome.next);
      next.corrected += 1;
    } else if (outcome.kind === "remaining") {
      command = checkStockCommand(item.foodId, [lotEdit(item, outcome.left)]);
      next.corrected += 1;
    } else {
      command = checkStockCommand(item.foodId, [lotEdit(item, 0)]);
      next.gone = [...session.gone, { item, commandId: command.id, outcome: "gone" }];
    }
  } else {
    command = goneCommand(item);
    next.gone = [...session.gone, { item, commandId: command.id, outcome: "gone" }];
    effect = { kind: "gone" };
  }

  if (next.done >= next.slots.length) next.finishedAt = now;
  return { command, next, effect };
}

export function planCountedLess(
  session: CheckSession,
  done: number,
  item: StockItem,
  remaining: number,
  now = Date.now(),
): AnswerPlan {
  const clamped = Math.min(Math.max(0, item.units - 1), Math.max(0, remaining));
  const next: CheckSession = {
    ...session,
    transition: session.transition + 1,
    done: done + 1,
  };
  const command = checkStockCommand(item.foodId, [lotEdit(item, clamped)]);
  let effect: AnswerEffect;
  if (clamped <= 0) {
    next.gone = [...session.gone, { item, commandId: command.id, outcome: "gone" }];
    effect = { kind: "less", outcome: { kind: "gone" } };
  } else {
    next.corrected += 1;
    effect = { kind: "less", outcome: { kind: "remaining", left: clamped } };
  }
  if (next.done >= next.slots.length) next.finishedAt = now;
  return { command, next, effect };
}

export function canRestoreUndo(
  active: CheckSession | null,
  runId: string,
  expectedTransition: number,
): boolean {
  return active !== null && active.runId === runId && active.transition === expectedTransition;
}
