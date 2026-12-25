import { currentDevice, isIosDevice } from "../pwa/install";

const KEY = "speis.lastHousehold";

export function lastHousehold(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function rememberHousehold(householdId: string) {
  try {
    localStorage.setItem(KEY, householdId);
  } catch {
    return;
  }
}

/**
 * A mark this device keeps under a key, as the time it was set. Without storage it reads as set,
 * so what it guards does not come back every time.
 */
function mark(key: string) {
  return {
    isSet(): boolean {
      try {
        return localStorage.getItem(key) !== null;
      } catch {
        return true;
      }
    },
    set() {
      try {
        localStorage.setItem(key, new Date().toISOString());
      } catch {
        return;
      }
    },
    clear() {
      try {
        localStorage.removeItem(key);
      } catch {
        return;
      }
    },
  };
}

const welcomed = mark("speis.welcomed");

/** Whether this device went through the Home Screen and reminder steps. */
export const deviceWelcomed = welcomed.isSet;
export const rememberDeviceWelcomed = welcomed.set;

const MILESTONE_PREFIX = "speis.milestone.";

export function celebratedMilestone(householdId: string): number | null {
  try {
    const raw = localStorage.getItem(`${MILESTONE_PREFIX}${householdId}`);
    if (raw === null) return null;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function rememberCelebratedMilestone(householdId: string, milestone: number) {
  try {
    localStorage.setItem(`${MILESTONE_PREFIX}${householdId}`, String(milestone));
  } catch {
    return;
  }
}

/**
 * Set once this device has added a receipt to the household. Taking that receipt back clears it,
 * which makes the next one the first again.
 */
export const firstReceiptMark = (householdId: string) => mark(`speis.firstReceipt.${householdId}`);

/** Set once this device is done with the "how this works" block of the household's receipt review. */
export const receiptStepsMark = (householdId: string) =>
  mark(`speis.receiptStepsClosed.${householdId}`);

export const WELCOME_STEPS = ["intro", "demo", "home", "notify", "household"] as const;
export type WelcomeStep = (typeof WELCOME_STEPS)[number];
/**
 * Where a signed in person has to start the welcome steps, or null when there is nothing to show.
 * An iPhone gets the device steps again: Safari and the Home Screen app keep separate storage, and
 * reminders only work from the Home Screen.
 */
export function welcomeStep(me: { onboarded: boolean }): WelcomeStep | null {
  if (!me.onboarded) return "intro";
  const device = currentDevice();
  if (isIosDevice(device) && !deviceWelcomed()) return device.standalone ? "notify" : "home";
  return null;
}
