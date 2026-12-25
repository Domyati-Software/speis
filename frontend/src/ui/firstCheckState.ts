import { lotId } from "../data/apply";
import type { ApiBooking, ApiCheckOptions, ApiFirstCheck, ApiLotKey } from "../data/speis";
import { resolveLessOutcome } from "./checkSession";
import type { IsoDate, Language, StockItem } from "./model";

/** Where the check shows: in the reminder card, on Home in its place, or in Settings. */
export type Place = "card" | "home" | "settings";

/**
 * Why the server would drop a booking when its time comes, as far as the app can tell ahead: its
 * time is no longer one of the person's reminder times, reminders are paused past its day, the
 * household has expiry reminders or fridge checks off, which the check needs both, or no device
 * receives them. The server decides in `due_checks.py`.
 */
export type DropReason = "time" | "paused" | "expiry" | "fridgeCheck" | "device";

/**
 * What to show of the household's check. "offer" is the opt-in, from the lots, days and times of
 * `options`, with its pickers once `checked`; `waiting` while it is ticked and waits for
 * reminders to come on before it is booked. "booked" is the person's own booking, which they can
 * only cancel; "taken" another member's booking. `dropped` says why a
 * booking would not go out as things are, null when it would.
 */
export type CheckView =
  | { kind: "hidden" }
  | {
      kind: "offer";
      options: ApiCheckOptions;
      choice: ApiBooking;
      checked: boolean;
      waiting: boolean;
      dropped: DropReason | null;
    }
  | { kind: "booked"; booking: ApiBooking; dropped: DropReason | null }
  | { kind: "taken"; booking: ApiBooking; by: string };

export type CheckViewInputs = {
  /** The server's answer, undefined while it loads or offline. */
  check: ApiFirstCheck | undefined;
  /** The offer as it was when the person unticked it on this visit, to tick again. */
  unticked: ApiCheckOptions | null;
  /** What the person picked before ticking the box. */
  picked: ApiBooking | null;
  /** What the person ticked before reminders were on, to book once they are. */
  waiting: ApiBooking | null;
  place: Place;
  /** A browser receives this account's pushes. */
  pushOn: boolean;
  /** The last day the person's reminders are paused on. */
  pausedUntil: IsoDate | null;
  /** This household sends the person expiry reminders. */
  expiry: boolean;
  /** This household sends the person fridge checks. */
  fridgeCheck: boolean;
  /** The person closed the offer on this visit. */
  closed: boolean;
};

const HIDDEN: CheckView = { kind: "hidden" };

function suggestion(options: ApiCheckOptions): ApiBooking | null {
  const [lot] = options.lots;
  const [day] = options.days;
  const [time] = options.times;
  return lot && day && time ? { lot, day, time } : null;
}

/** The time comes first: whatever else is wrong, the booking needs a new one. */
function dropReason(
  { day }: ApiBooking,
  stale: boolean,
  inputs: CheckViewInputs,
): DropReason | null {
  if (stale) return "time";
  if (inputs.pausedUntil !== null && day <= inputs.pausedUntil) return "paused";
  if (!inputs.expiry) return "expiry";
  if (!inputs.fridgeCheck) return "fridgeCheck";
  return inputs.pushOn ? null : "device";
}

export function checkView(inputs: CheckViewInputs): CheckView {
  const { check, place, closed } = inputs;
  if (!check || closed) return HIDDEN;
  const { booking } = check;
  const booked =
    check.status === "booked" && booking
      ? { booking, dropped: dropReason(booking, check.stale, inputs) }
      : null;
  // The server lists the choices while the offer is open, also for a booking that can change.
  const options = check.options ?? inputs.unticked;
  // On Home, an offer without reminders on would only ever be dropped.
  const offers = place === "card" || (place === "home" && inputs.pushOn);
  if (options && offers && check.status !== "taken") {
    const offer = { kind: "offer", options, checked: true, waiting: false, dropped: null } as const;
    // Before the booking: without reminders on, a change to it waits for them too.
    if (inputs.waiting) return { ...offer, choice: inputs.waiting, waiting: true };
    if (booked) return { ...offer, choice: booked.booking, dropped: booked.dropped };
    const choice = inputs.picked ?? suggestion(options);
    return choice ? { ...offer, choice, checked: false } : HIDDEN;
  }
  if (booked) return { kind: "booked", ...booked };
  if (check.status === "taken" && booking && place !== "home")
    return { kind: "taken", booking, by: check.booked_by ?? "" };
  return HIDDEN;
}

/** Whether waiting would cost the member the check: it can only be booked or changed for a few
 * days, and a booking that would be dropped needs them to act. */
export function checkIsDue(view: CheckView): boolean {
  return view.kind === "offer" || (view.kind === "booked" && view.dropped !== null);
}

// Spelled out, as ICU versions disagree on "Mo" and "Mo.".
const WEEKDAYS: Record<Language, readonly string[]> = {
  de: ["So.", "Mo.", "Di.", "Mi.", "Do.", "Fr.", "Sa."],
  en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
};

export function weekday(day: IsoDate, language: Language): string {
  return WEEKDAYS[language][new Date(`${day}T00:00:00Z`).getUTCDay()] ?? day;
}

/** "Mo., 12 Uhr" in German, "Mon at noon" in English. */
export function slotLabel(day: IsoDate, time: string, language: Language): string {
  const name = weekday(day, language);
  const [hours = 0, minutes = 0] = time.split(":").map(Number);
  const padded = String(minutes).padStart(2, "0");
  if (language === "de") return `${name}, ${minutes ? `${hours}:${padded}` : hours} Uhr`;
  if (hours === 12 && minutes === 0) return `${name} at noon`;
  const clock = `${hours % 12 || 12}${minutes ? `:${padded}` : ""}`;
  return `${name} at ${clock} ${hours < 12 ? "AM" : "PM"}`;
}

/** The lot the check asks about, among the household's stock. */
export function lotOf(stock: readonly StockItem[], key: ApiLotKey): StockItem | undefined {
  const id = lotId(key);
  return stock.find((item) => item.id === id);
}

export type Answer = "still" | "less" | "gone";

/** The answers a lot offers. "Less" would take out the last piece or nearly empty pack, which
 * is "gone", so it is left out there. */
export function answersFor(item: StockItem): Answer[] {
  return resolveLessOutcome(item).kind === "gone" ? ["still", "gone"] : ["still", "less", "gone"];
}
