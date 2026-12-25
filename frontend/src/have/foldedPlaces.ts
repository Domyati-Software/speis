import { useState } from "react";

const keyFor = (householdId: string) => `speis.inventory.folded.${householdId}`;

function read(householdId: string): ReadonlySet<string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(keyFor(householdId)) ?? "[]");
    return new Set(Array.isArray(saved) ? saved.filter((id) => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

/**
 * The places folded away in Inventory, remembered on this device: opening a food and coming back
 * must not unfold them, and a shelf nobody browses stays out of the way.
 */
export function useFoldedPlaces(householdId: string) {
  const [state, setState] = useState(() => ({ householdId, folded: read(householdId) }));
  const folded = state.householdId === householdId ? state.folded : read(householdId);
  const toggle = (placeId: string) => {
    const next = new Set(folded);
    if (!next.delete(placeId)) next.add(placeId);
    setState({ householdId, folded: next });
    try {
      localStorage.setItem(keyFor(householdId), JSON.stringify([...next]));
    } catch {
      // Without storage every place is open again on the next visit, which is harmless.
    }
  };
  return { folded, toggle };
}
