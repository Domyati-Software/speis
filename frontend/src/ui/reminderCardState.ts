import type { PushState } from "../pwa/push";
import type { IsoDate, StockItem } from "./model";

/** What the person did with the card on this visit. */
export type Attempt = "idle" | "registering" | "failed" | "done" | "closed";

export type ReminderCardInputs = {
  /** This browser's push state, undefined while it is being read. */
  push: PushState | undefined;
  /** The browsers that receive this account's pushes, on any device. */
  accountDevices: number;
  /** The person closed the card for their account. */
  closed: boolean;
  /** This household sends this person expiry reminders, so signing up gets them some. */
  expiry: boolean;
  /** The person paused reminders, so signing up gets them none for now. */
  paused: boolean;
  stock: readonly StockItem[];
  today: IsoDate;
  attempt: Attempt;
};

/** The lot the first reminder would name: the soonest date from today on. */
export type Preview = { first: StockItem; on: IsoDate };

/**
 * Home's offer to remind this account, shown once it has food with a date and no browser that
 * receives its pushes. Taking the "offer" asks the browser for permission, unless it already
 * allowed them: then one tap signs it up without a prompt.
 */
export type ReminderCard =
  | { kind: "hidden" }
  | (Preview & { kind: "offer" })
  | (Preview & { kind: "registering" })
  | (Preview & { kind: "failed" })
  | (Preview & { kind: "ios-home-screen" })
  | (Preview & { kind: "done" });

const HIDDEN: ReminderCard = { kind: "hidden" };

export function firstDated(stock: readonly StockItem[], today: IsoDate): Preview | null {
  let preview: Preview | null = null;
  for (const first of stock) {
    const on = first.expiresOn;
    if (on !== null && on >= today && (!preview || on < preview.on)) preview = { first, on };
  }
  return preview;
}

/**
 * Whether the card may offer the check: only where reminders can come on from it. In Safari
 * outside the Home Screen they cannot, and the installed app would not know what was ticked.
 */
export function offersCheck(card: ReminderCard): boolean {
  return card.kind !== "hidden" && card.kind !== "ios-home-screen";
}

/** Whether the card answers a tap from this visit. It then stays until the person closes it. */
export function answersTap(card: ReminderCard): boolean {
  return card.kind === "registering" || card.kind === "failed" || card.kind === "done";
}

export function reminderCard(inputs: ReminderCardInputs): ReminderCard {
  const { attempt } = inputs;
  if (attempt === "closed") return HIDDEN;
  const preview = firstDated(inputs.stock, inputs.today);
  if (!preview) return HIDDEN;
  // What the person started on this visit stays on screen until they close it.
  if (attempt !== "idle") return { kind: attempt, ...preview };
  if (inputs.closed || !inputs.expiry || inputs.paused || inputs.accountDevices > 0) return HIDDEN;
  switch (inputs.push) {
    case "ask":
    // "on" with no device on the server: the server lost this browser, so one tap signs it up
    // again.
    case "not-signed-up":
    case "on":
      return { kind: "offer", ...preview };
    case "home-screen-only":
      return { kind: "ios-home-screen", ...preview };
    case undefined:
    case "blocked":
    case "unsupported":
      return HIDDEN;
  }
}
