export type ReadStep = {
  previous: string | null;
  accepted: string | null;
};

/** One frame can misread a barcode, so a code counts only when two frames in a row agree. */
export function confirmRead(previous: string | null, current: string | null): ReadStep {
  return {
    previous: current,
    accepted: current !== null && current === previous ? current : null,
  };
}

export type ReadGate = { previous: string | null; held: string | null; heldSeenAt: number };

export const openGate: ReadGate = { previous: null, held: null, heldSeenAt: 0 };

/**
 * Accepts a code once while it stays in view. The same code counts again only after it left the
 * frame for `gapMs`, so three yogurts with one barcode are three reads and one held yogurt is one.
 */
export function gateRead(
  gate: ReadGate,
  current: string | null,
  now: number,
  gapMs = 700,
): { gate: ReadGate; accepted: string | null } {
  // Only a frame without the code shows that it left. A slow phone may just look rarely.
  if (current !== null && current === gate.held) {
    return { gate: { previous: current, held: current, heldSeenAt: now }, accepted: null };
  }
  const held = gate.held !== null && now - gate.heldSeenAt > gapMs ? null : gate.held;
  const step = confirmRead(gate.previous, current);
  if (step.accepted !== null) {
    return {
      gate: { previous: step.previous, held: step.accepted, heldSeenAt: now },
      accepted: step.accepted,
    };
  }
  return { gate: { previous: step.previous, held, heldSeenAt: gate.heldSeenAt }, accepted: null };
}
