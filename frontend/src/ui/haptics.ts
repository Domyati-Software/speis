import { prefersReducedMotion } from "./motion";

/** `tap` answers a touch that changed something small. `confirm` marks an action that is done. */
export type Haptic = "tap" | "confirm";

const MILLISECONDS: Record<Haptic, number> = { tap: 10, confirm: 15 };

/**
 * A short buzz under the finger where the phone can give one. iPhones cannot, so nothing may
 * depend on it. Silent for people who asked their device for less motion.
 */
export function haptic(kind: Haptic = "tap") {
  try {
    if (prefersReducedMotion()) return;
    globalThis.navigator?.vibrate?.(MILLISECONDS[kind]);
  } catch {
    // A browser that refuses to vibrate changes nothing.
  }
}
