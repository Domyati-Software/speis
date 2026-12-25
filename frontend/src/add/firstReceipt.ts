import { useState, useSyncExternalStore } from "react";
import {
  firstReceiptSeen,
  forgetFirstReceipt,
  receiptStepsClosed,
  rememberFirstReceipt,
  rememberReceiptStepsClosed,
} from "../data/device";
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
 * Whether this device should recap the receipt: once per household, and only while the
 * household is new. A kitchen with `totalAdded` items behind it knows what a receipt does.
 */
export function recapsFirstReceipt(
  householdId: string,
  totalAdded: number | null | undefined,
): boolean {
  return (
    !firstReceiptSeen(householdId) &&
    totalAdded !== null &&
    totalAdded !== undefined &&
    totalAdded < NEW_HOUSEHOLD_ITEMS
  );
}

/** Whether a review explains its steps, by the same rule as the recap, and how to close that. */
export function useReceiptSteps(
  householdId: string,
  totalAdded: number | null | undefined,
): { onClose: () => void } | undefined {
  const [closed, setClosed] = useState(() => receiptStepsClosed(householdId));
  if (closed || !recapsFirstReceipt(householdId, totalAdded)) return undefined;
  return {
    onClose: () => {
      rememberReceiptStepsClosed(householdId);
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
 * Stages the one-time recap for a household's first receipt and marks it seen on this device.
 * Returns an undo callback that rolls both back, or null when this receipt does not recap.
 */
export function recordFirstReceipt(
  householdId: string,
  entries: readonly SessionEntry[],
  totalAdded: number | null | undefined,
): (() => void) | null {
  if (!recapsFirstReceipt(householdId, totalAdded)) return null;
  const recap = receiptRecap(entries);
  if (recap.count === 0) return null;
  rememberFirstReceipt(householdId);
  set({ householdId, recap });
  return () => {
    if (pending?.householdId === householdId) set(null);
    forgetFirstReceipt(householdId);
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
