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

const WELCOMED = "speis.welcomed";

/** Whether this device went through the Home Screen and reminder steps. */
export function deviceWelcomed(): boolean {
  try {
    return localStorage.getItem(WELCOMED) !== null;
  } catch {
    return true;
  }
}

export function rememberDeviceWelcomed() {
  try {
    localStorage.setItem(WELCOMED, new Date().toISOString());
  } catch {
    return;
  }
}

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

const FIRST_RECEIPT_PREFIX = "speis.firstReceipt.";

/** Whether this device has added a receipt to the household before. */
export function firstReceiptSeen(householdId: string): boolean {
  try {
    return localStorage.getItem(`${FIRST_RECEIPT_PREFIX}${householdId}`) !== null;
  } catch {
    // Without storage the recap would come back after every receipt.
    return true;
  }
}

export function rememberFirstReceipt(householdId: string) {
  try {
    localStorage.setItem(`${FIRST_RECEIPT_PREFIX}${householdId}`, new Date().toISOString());
  } catch {
    return;
  }
}

/** Taking a first receipt back makes the next one the first again. */
export function forgetFirstReceipt(householdId: string) {
  try {
    localStorage.removeItem(`${FIRST_RECEIPT_PREFIX}${householdId}`);
  } catch {
    return;
  }
}

const RECEIPT_STEPS_PREFIX = "speis.receiptStepsClosed.";

/** Whether this device closed the "how this works" block on the household's receipt review. */
export function receiptStepsClosed(householdId: string): boolean {
  try {
    return localStorage.getItem(`${RECEIPT_STEPS_PREFIX}${householdId}`) !== null;
  } catch {
    return true;
  }
}

export function rememberReceiptStepsClosed(householdId: string) {
  try {
    localStorage.setItem(`${RECEIPT_STEPS_PREFIX}${householdId}`, new Date().toISOString());
  } catch {
    return;
  }
}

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
