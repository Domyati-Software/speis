import { useState, useSyncExternalStore } from "react";
import { firstReceiptMark, receiptStepsMark } from "../data/device";
import type { IsoDate } from "../ui/model";
import type { SessionEntry } from "./unpack";

/** A household that has tracked fewer items than this is still new to Speis. */
export const NEW_HOUSEHOLD_ITEMS = 50;

export type ReceiptRecap = {
  /** Packs added. */
  count: number;
  /** Where they went, the place with the most first. */
  places: { id: string; name: string; count: number }[];
  /** What has to go first, if anything has a date. */
  first: { entry: SessionEntry; expiresOn: IsoDate } | null;
};

/** What a receipt put into the kitchen, for the recap after a household's first one. */
export function receiptRecap(entries: readonly SessionEntry[]): ReceiptRecap {
  const places = new Map<string, { id: string; name: string; count: number }>();
  let count = 0;
  let first: ReceiptRecap["first"] = null;
  for (const entry of entries) {
    if (entry.undone || entry.staged) continue;
    count += entry.units;
    const place = places.get(entry.location.id);
    if (place) place.count += entry.units;
    else
      places.set(entry.location.id, {
        id: entry.location.id,
        name: entry.location.name,
        count: entry.units,
      });
    if (entry.expiresOn && (!first || entry.expiresOn < first.expiresOn)) {
      first = { entry, expiresOn: entry.expiresOn };
    }
  }
  return {
    count,
    places: [...places.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    first,
  };
}

/**
 * Whether the household's next receipt is its first on this device: none was added here before,
 * and the household is new. A kitchen with `totalAdded` items behind it knows what a receipt does.
 */
export function awaitsFirstReceipt(
  householdId: string,
  totalAdded: number | null | undefined,
): boolean {
  return (
    !firstReceiptMark(householdId).isSet() &&
    totalAdded !== null &&
    totalAdded !== undefined &&
    totalAdded < NEW_HOUSEHOLD_ITEMS
  );
}

/** Whether the review of a first receipt explains its steps, and how to close that for good. */
export function useReceiptSteps(
  householdId: string,
  totalAdded: number | null | undefined,
): { onClose: () => void } | undefined {
  // The marks are read on every render: taking a first receipt back clears them while the next
  // review is open. The state only makes closing show at once.
  const [closed, setClosed] = useState(false);
  const steps = receiptStepsMark(householdId);
  if (closed || steps.isSet() || !awaitsFirstReceipt(householdId, totalAdded)) return undefined;
  return {
    onClose: () => {
      steps.set();
      setClosed(true);
    },
  };
}

// The receipt is added on the add screen, and Eat soon shows the recap.
let pending: { householdId: string; recap: ReceiptRecap } | null = null;
const listeners = new Set<() => void>();

function set(next: typeof pending) {
  pending = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Records on this device that the household's first receipt is in. A member who leaves for Eat
 * soon gets the one-time recap there. One who stays with a staged basket sees no recap, so only
 * the review's steps end and the next receipt still recaps. Returns what takes this back, or null
 * when nothing was recorded: no first receipt, or one that added nothing.
 */
export function recordFirstReceipt(
  householdId: string,
  entries: readonly SessionEntry[],
  totalAdded: number | null | undefined,
  leaving: boolean,
): (() => void) | null {
  if (!awaitsFirstReceipt(householdId, totalAdded)) return null;
  const recap = receiptRecap(entries);
  if (recap.count === 0) return null;
  if (!leaving) {
    const steps = receiptStepsMark(householdId);
    if (steps.isSet()) return null;
    steps.set();
    return steps.clear;
  }
  const seen = firstReceiptMark(householdId);
  seen.set();
  set({ householdId, recap });
  return () => {
    if (pending?.householdId === householdId) set(null);
    seen.clear();
  };
}

export function hideFirstReceiptRecap() {
  if (pending) set(null);
}

/** The recap waiting to be shown for this household, or null. */
export function useFirstReceiptRecap(householdId: string): ReceiptRecap | null {
  const current = useSyncExternalStore(subscribe, () => pending);
  return current?.householdId === householdId ? current.recap : null;
}
