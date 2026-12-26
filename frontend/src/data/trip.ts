/** After "Nein", the basket does not ask about a trip again for this long. */
export const ASK_AGAIN_MS = 2 * 60 * 60 * 1000;

const key = (householdId: string) => `speis.tripAsk.${householdId}`;

/**
 * Whether putting an entry in the basket asks "Bist du gerade einkaufen?": only for a member
 * with no trip of their own, online, since starting one needs the server, and not within two
 * hours of a "Nein" on this phone.
 */
export function asksAboutTrip({
  hasTrip,
  online,
  declinedAt,
  now,
}: {
  hasTrip: boolean;
  online: boolean;
  declinedAt: number | null;
  now: number;
}): boolean {
  return !hasTrip && online && (declinedAt === null || now - declinedAt >= ASK_AGAIN_MS);
}

/** When this phone last said "Nein" for the household. Without storage it never did. */
export function tripDeclinedAt(householdId: string): number | null {
  try {
    const saved = Number(localStorage.getItem(key(householdId)));
    return saved > 0 ? saved : null;
  } catch {
    return null;
  }
}

/**
 * Households whose question about a trip was not answered yet. It waits here while a toast is on
 * the screen, also when the person looks at another page meanwhile.
 */
export const openTripQuestions = new Set<string>();

export function declineTrip(householdId: string, now = Date.now()) {
  try {
    localStorage.setItem(key(householdId), String(now));
  } catch {
    // Without storage the question comes back with the next entry, which is harmless.
  }
}
