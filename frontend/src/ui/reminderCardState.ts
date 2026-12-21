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
  stock: readonly StockItem[];
  today: IsoDate;
  attempt: Attempt;
};

/** The lot the first reminder would name: the soonest date from today on. */
export type Preview = { first: StockItem; on: IsoDate };

/**
 * Home's offer to remind this account, shown once it has food with a date and no browser that
 * receives its pushes. "offer" asks the browser for permission when `prompts` is true; a browser
 * that already allowed them signs up in one tap without a prompt.
 */
export type ReminderCard =
  | { kind: "hidden" }
  | (Preview & { kind: "offer"; prompts: boolean })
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

export function reminderCard(inputs: ReminderCardInputs): ReminderCard {
  const { attempt } = inputs;
  if (attempt === "closed") return HIDDEN;
  const preview = firstDated(inputs.stock, inputs.today);
  if (!preview) return HIDDEN;
  // What the person started on this visit stays on screen until they close it.
  if (attempt !== "idle") return { kind: attempt, ...preview };
  if (inputs.closed || inputs.accountDevices > 0) return HIDDEN;
  switch (inputs.push) {
    case "ask":
      return { kind: "offer", prompts: true, ...preview };
    case "not-signed-up":
      return { kind: "offer", prompts: false, ...preview };
    case "home-screen-only":
      return { kind: "ios-home-screen", ...preview };
    case undefined:
    case "on":
    case "blocked":
    case "unsupported":
      return HIDDEN;
  }
}
