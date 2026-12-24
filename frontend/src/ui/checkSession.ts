import {
  checkStockCommand,
  confirmCommand,
  lotEdit,
  setLevelCommand,
  takeOutCommand,
} from "../data/commands";
import type { Command } from "../data/speis";
import type { DriftReason, SmartCheckEntry, SnoozeChange } from "./drift";
import type { Level, StockItem } from "./model";

export type Outcome = "gone" | "eaten" | "discarded";
export type AnswerChoice = "still" | "less" | Outcome;
export type GoneLot = { item: StockItem; commandId: string; outcome: Outcome };

export type CheckStep =
  | { kind: "skip"; slotIndex: number; snooze: SnoozeChange | null }
  | { kind: "confirmed" | "corrected"; slotIndex: number; commandId: string }
  | ({ kind: "gone"; slotIndex: number } & GoneLot);

export type CheckRecap = {
  confirmed: number;
  corrected: number;
  skipped: number;
  gone: GoneLot[];
};

export type CheckQueueSlot = {
  id: string;
  baselineConfirmedAt: string;
  reason: DriftReason;
};

/** One run through the fridge. It survives a detour to the add screen for something missing. */
export type CheckSession = {
  runId: string;
  slots: CheckQueueSlot[];
  before: ReadonlySet<string>;
  done: number;
  history: readonly CheckStep[];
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
  | { kind: "gone"; outcome: Outcome };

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
    slots,
    before: new Set(allStockIds),
    done: 0,
    history: [],
    startedAt: now,
    finishedAt: slots.length === 0 ? now : null,
  };
}

/** Derives recap totals and gone rows directly from history so counts can never drift. */
export function recap(history: readonly CheckStep[]): CheckRecap {
  const totals: CheckRecap = { confirmed: 0, corrected: 0, skipped: 0, gone: [] };
  for (const step of history) {
    if (step.kind === "gone") totals.gone.push(step);
    else if (step.kind === "skip") totals.skipped += 1;
    else totals[step.kind] += 1;
  }
  return totals;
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

function appendStep(session: CheckSession, step: CheckStep, now: number): CheckSession {
  const done = step.slotIndex + 1;
  return {
    ...session,
    done,
    history: [...session.history, step],
    finishedAt: done >= session.slots.length ? now : null,
  };
}

function answerStep(
  slotIndex: number,
  item: StockItem,
  commandId: string,
  effect: AnswerEffect,
): CheckStep {
  if (effect.kind === "still") return { kind: "confirmed", slotIndex, commandId };
  if (effect.kind === "gone") {
    return { kind: "gone", slotIndex, item, commandId, outcome: effect.outcome };
  }
  if (effect.outcome.kind === "gone") {
    return { kind: "gone", slotIndex, item, commandId, outcome: "gone" };
  }
  return { kind: "corrected", slotIndex, commandId };
}

/** The one stock command an answer about a lot sends. */
export function answerCommand(
  item: StockItem,
  kind: AnswerChoice,
): Pick<AnswerPlan, "command" | "effect"> {
  let command: Command;
  let effect: AnswerEffect;

  if (kind === "still") {
    command = confirmCommand(item);
    effect = { kind: "still" };
  } else if (kind === "less") {
    const outcome = resolveLessOutcome(item);
    effect = { kind: "less", outcome };
    if (outcome.kind === "level") {
      command = setLevelCommand(item, outcome.next);
    } else if (outcome.kind === "remaining") {
      command = checkStockCommand(item.foodId, [lotEdit(item, outcome.left)]);
    } else {
      command = checkStockCommand(item.foodId, [lotEdit(item, 0)]);
    }
  } else {
    command = takeOutCommand(item, kind, item.units);
    effect = { kind: "gone", outcome: kind };
  }
  return { command, effect };
}

export function planAnswer(
  session: CheckSession,
  done: number,
  item: StockItem,
  kind: AnswerChoice,
  now = Date.now(),
): AnswerPlan {
  const { command, effect } = answerCommand(item, kind);
  return {
    command,
    effect,
    next: appendStep(session, answerStep(done, item, command.id, effect), now),
  };
}

export function planCountedLess(
  session: CheckSession,
  done: number,
  item: StockItem,
  remaining: number,
  now = Date.now(),
): AnswerPlan {
  if (!Number.isInteger(remaining) || remaining < 0 || remaining >= item.units) {
    throw new RangeError(`Invalid remaining count ${remaining} for lot with ${item.units} units`);
  }
  const command = checkStockCommand(item.foodId, [
    lotEdit(item, remaining, "gone", { expectedUnits: item.units }),
  ]);
  const effect: AnswerEffect =
    remaining === 0
      ? { kind: "less", outcome: { kind: "gone" } }
      : { kind: "less", outcome: { kind: "remaining", left: remaining } };
  return {
    command,
    effect,
    next: appendStep(session, answerStep(done, item, command.id, effect), now),
  };
}

export function planSkip(
  session: CheckSession,
  done: number,
  snooze: SnoozeChange | null,
  now = Date.now(),
): CheckSession {
  return appendStep(session, { kind: "skip", slotIndex: done, snooze }, now);
}

/** Steps back to the most recent card acted on in this run. */
export function stepBack(session: CheckSession): { step: CheckStep; next: CheckSession } | null {
  const step = session.history[session.history.length - 1];
  if (!step) return null;
  return {
    step,
    next: {
      ...session,
      done: step.slotIndex,
      history: session.history.slice(0, -1),
      finishedAt: null,
    },
  };
}

export function hasSessionAnswer(session: CheckSession, commandId: string): boolean {
  return session.history.some((step) => step.kind !== "skip" && step.commandId === commandId);
}

/**
 * Removes a single recorded answer by commandId. If it was the tail step, reopens its slot and
 * clears `finishedAt`; otherwise leaves later steps and cursor intact.
 */
export function undoSessionAnswer(session: CheckSession, commandId: string): CheckSession {
  const index = session.history.findIndex(
    (step) => step.kind !== "skip" && step.commandId === commandId,
  );
  if (index === -1) return session;
  const step = session.history[index];
  if (!step) return session;
  const history = [...session.history.slice(0, index), ...session.history.slice(index + 1)];
  if (index === session.history.length - 1) {
    return { ...session, done: step.slotIndex, history, finishedAt: null };
  }
  return { ...session, history };
}

/** Replaces a gone answer's commandId and outcome in place when reclassified on Done. */
export function reclassifySessionAnswer(
  session: CheckSession,
  oldCommandId: string,
  newCommandId: string,
  outcome: "eaten" | "discarded",
): CheckSession {
  const index = session.history.findIndex(
    (step) => step.kind === "gone" && step.commandId === oldCommandId,
  );
  if (index === -1) return session;
  const step = session.history[index];
  if (step?.kind !== "gone") return session;
  const history = [...session.history];
  history[index] = { ...step, commandId: newCommandId, outcome };
  return { ...session, history };
}
