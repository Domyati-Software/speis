import { useSyncExternalStore } from "react";
import { firstReceiptSeen } from "../data/device";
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
  const added = entries.filter((entry) => !entry.undone && !entry.staged);
  const places = new Map<string, { id: string; name: string; count: number }>();
  let first: ReceiptRecap["first"] = null;
  for (const entry of added) {
    const place = places.get(entry.location.id) ?? { ...entry.location, count: 0 };
    places.set(entry.location.id, {
      id: place.id,
      name: place.name,
      count: place.count + entry.units,
    });
    if (entry.expiresOn && (!first || entry.expiresOn < first.expiresOn)) {
      first = { entry, expiresOn: entry.expiresOn };
    }
  }
  return {
    count: added.reduce((sum, entry) => sum + entry.units, 0),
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

export function showFirstReceiptRecap(householdId: string, recap: ReceiptRecap) {
  if (recap.count > 0) set({ householdId, recap });
}

export function hideFirstReceiptRecap() {
  if (pending) set(null);
}

/** The recap waiting to be shown for this household, or null. */
export function useFirstReceiptRecap(householdId: string): ReceiptRecap | null {
  const current = useSyncExternalStore(subscribe, () => pending);
  return current?.householdId === householdId ? current.recap : null;
}
