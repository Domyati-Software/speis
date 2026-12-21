import { lotId } from "../data/apply";
import { confirmCommand, goneCommand, setLevelCommand, takeOutCommand } from "../data/commands";
import type { ApiFirstCheck, ApiLotKey, Command } from "../data/speis";
import type { IsoDate, Language, Level, StockItem } from "./model";

export type Booking = { lot: ApiLotKey; day: IsoDate; time: string };

/** Where the check shows: in the reminder card, on Home in its place, or in Settings. */
export type Place = "card" | "home" | "settings";

/**
 * What to show of the household's check. "offer" is the opt-in, from the lots, days and times of
 * `offered`, with its pickers once `checked`; `waiting` while it is ticked and waits for
 * reminders to come on before it is booked. "booked" is the person's own booking, which they can
 * only cancel; "taken" another member's booking. `stale` marks a booking at a time that is no
 * longer one of the person's reminder times: it goes out only once they book another time.
 */
export type CheckView =
  | { kind: "hidden" }
  | {
      kind: "offer";
      offered: ApiFirstCheck;
      choice: Booking;
      checked: boolean;
      waiting: boolean;
      stale: boolean;
    }
  | { kind: "booked"; booking: Booking; stale: boolean }
  | { kind: "taken"; booking: Booking; by: string };

export type CheckViewInputs = {
  /** The server's answer, undefined while it loads or offline. */
  check: ApiFirstCheck | undefined;
  /** The offer as it was when the person unticked it on this visit, to tick again. */
  unticked: ApiFirstCheck | null;
  /** What the person picked before ticking the box. */
  picked: Booking | null;
  /** What the person ticked before reminders were on, to book once they are. */
  waiting: Booking | null;
  place: Place;
  /** A browser receives this account's pushes. */
  pushOn: boolean;
  /** The person closed the offer on this visit. */
  closed: boolean;
};

const HIDDEN: CheckView = { kind: "hidden" };

export function bookingOf(check: ApiFirstCheck): Booking | null {
  return check.lot && check.day && check.time
    ? { lot: check.lot, day: check.day, time: check.time }
    : null;
}

function suggestion(offered: ApiFirstCheck): Booking | null {
  const [lot] = offered.lots;
  const [day] = offered.days;
  const [time] = offered.times;
  return lot && day && time ? { lot, day, time } : null;
}

export function checkView(inputs: CheckViewInputs): CheckView {
  const { check, place, closed } = inputs;
  if (!check || closed) return HIDDEN;
  const booking = bookingOf(check);
  const stale = check.status === "booked" && !!check.stale;
  // The server lists the choices while the offer is open, also for a booking that can change.
  const offered = check.lots.length > 0 ? check : inputs.unticked;
  // On Home, an offer without reminders on would only ever be dropped.
  const offers = place === "card" || (place === "home" && inputs.pushOn);
  if (offered && offers && check.status !== "taken") {
    const offer = { kind: "offer", offered, checked: true, waiting: false, stale: false } as const;
    if (check.status === "booked" && booking) return { ...offer, choice: booking, stale };
    if (inputs.waiting) return { ...offer, choice: inputs.waiting, waiting: true };
    const choice = inputs.picked ?? suggestion(offered);
    return choice ? { ...offer, choice, checked: false } : HIDDEN;
  }
  if (check.status === "booked" && booking) return { kind: "booked", booking, stale };
  if (check.status === "taken" && booking && place !== "home")
    return { kind: "taken", booking, by: check.booked_by ?? "" };
  return HIDDEN;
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

const LOWER: Record<Level, Level | null> = { full: "half", half: "low", low: null };

/**
 * The stock commands for an answer, as the fridge check sends them. A lot counted by the piece,
 * or nearly empty, has no lower level: less is one fewer eaten.
 */
export function answerCommands(answer: Answer, item: StockItem): Command[] {
  if (answer === "still") return [confirmCommand(item)];
  if (answer === "gone") return [goneCommand(item)];
  const lower = item.counted ? null : LOWER[item.level];
  if (lower) return [setLevelCommand(item, lower), confirmCommand(item)];
  return [takeOutCommand(item, "eaten", 1), confirmCommand(item)];
}

/**
 * Whether the landing says the answer put the food on the list: only for "gone", and only when
 * the server says its own command did, so Undo takes it off again.
 */
export function saysListed(
  answer: Answer,
  commandIds: readonly string[],
  listing: ReadonlySet<string>,
): boolean {
  return answer === "gone" && commandIds.some((id) => listing.has(id));
}

/** The answers a lot offers. "Less" would take out the last piece or nearly empty pack, which
 * is "gone", so it is left out there. */
export function answersFor(item: StockItem): Answer[] {
  const lower = item.counted ? null : LOWER[item.level];
  return lower || item.units > 1 ? ["still", "less", "gone"] : ["still", "gone"];
}
