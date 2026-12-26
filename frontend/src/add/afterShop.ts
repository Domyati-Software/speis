import type { TFunction } from "i18next";
import { useSyncExternalStore } from "react";
import { lotId } from "../data/apply";
import type { ImportedEbon } from "../data/speis";
import { smartQueue } from "../ui/drift";
import {
  type FoodChoice,
  type IsoDate,
  type Language,
  type StockItem,
  toIsoDate,
} from "../ui/model";
import { type Bought, MAX_QUESTIONS, replacedLots } from "./overlap";

export const MIN_CUSTOM_AHEAD_MS = 5 * 60 * 1000;
export const MAX_CUSTOM_AHEAD_MS = 7 * 24 * 60 * 60 * 1000;

export type Shop = {
  bought: Bought[];
  importIds: readonly string[];
  day: IsoDate;
  /** The answers given in its card, each with the command it sent. */
  answers: readonly { lot: string; commandId: string }[];
};

const EMPTY_IDS: ReadonlySet<string> = new Set();

// What a receipt put into stock on this device, until the card about it is closed. A reload
// forgets it, and so does the next day: the questions are for the moment of unpacking.
const shops = new Map<string, Shop>();
const listeners = new Set<() => void>();

function changed() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Remembers what a receipt just added, so the card after it can ask about the older lots. */
export function rememberShop(
  householdId: string,
  bought: Bought[],
  day: IsoDate,
  importIds: readonly string[] = [],
) {
  if (bought.length === 0) return;
  const earlier = shops.get(householdId);
  // A second receipt on the same day joins the first, the newest purchases first.
  const kept = earlier?.day === day ? earlier.bought : [];
  const keptImports = earlier?.day === day ? earlier.importIds : [];
  const mergedImports =
    importIds.length === 0
      ? keptImports
      : [...importIds, ...keptImports.filter((id) => !importIds.includes(id))];
  shops.set(householdId, {
    bought: [...bought, ...kept],
    importIds: mergedImports,
    day,
    answers: [],
  });
  changed();
}

// The automatic receipts this page has put on the card. Each is offered once, so a card that
// was closed stays closed while the import still counts as new.
const offered = new Set<string>();

/**
 * Remembers what receipts added on their own, while nobody had the app open. `imports` are the
 * ones the member has not looked at yet.
 */
export function rememberImports(
  householdId: string,
  imports: readonly Pick<ImportedEbon, "id" | "items">[],
  day: IsoDate,
) {
  const fresh = imports.filter(({ id }) => !offered.has(id));
  if (fresh.length === 0) return;
  for (const { id } of fresh) offered.add(id);
  rememberShop(
    householdId,
    fresh.flatMap(({ items }) =>
      items.map(({ event_id, food_id, location_id, expires_on, variant }) => ({
        id: event_id,
        lot: { food_id, location_id, expires_on, variant },
      })),
    ),
    day,
    fresh.map(({ id }) => id),
  );
}

export function rememberAnswer(householdId: string, lot: string, commandId: string) {
  const shop = shops.get(householdId);
  if (!shop) return;
  shops.set(householdId, { ...shop, answers: [...shop.answers, { lot, commandId }] });
  changed();
}

/**
 * The lots whose answer counts. `stands` is the outbox's: an answer the server refused does not
 * count, nor does an undone one, unless the server refused the undo.
 */
export function answeredLots(
  shop: Shop | null,
  stands: (commandId: string) => boolean,
): ReadonlySet<string> {
  return new Set(shop?.answers.filter((a) => stands(a.commandId)).map((a) => a.lot));
}

export function forgetShop(householdId: string) {
  if (shops.delete(householdId)) changed();
}

/** Today's remembered shop state (purchases and automatic import IDs), or null without one. */
export function todaysShopState(householdId: string, today: IsoDate): Shop | null {
  const shop = shops.get(householdId);
  return shop?.day === today ? shop : null;
}

/** What today's receipts added in this household, or null without one. */
export function todaysShop(householdId: string, today: IsoDate): Bought[] | null {
  return todaysShopState(householdId, today)?.bought ?? null;
}

export function useShopState(householdId: string, today: IsoDate): Shop | null {
  return useSyncExternalStore(subscribe, () => todaysShopState(householdId, today));
}

export function useShop(householdId: string, today: IsoDate): Bought[] | null {
  return useSyncExternalStore(subscribe, () => todaysShop(householdId, today));
}

/**
 * The fresh automatic import IDs currently hosted inside `AfterShopCard` so `EbonImports` does
 * not render a duplicate banner for them while the card is actively asking questions or offering
 * a fridge check.
 */
export function hostedImportIds(
  shop: Shop | null,
  view: AfterShop | null,
  imports: readonly Pick<ImportedEbon, "id" | "seen" | "undone">[] | undefined,
): ReadonlySet<string> {
  if (!shop || shop.importIds.length === 0 || !view || !imports?.length) return EMPTY_IDS;
  if (view.questions.length === 0 && view.check === 0) return EMPTY_IDS;
  const inShop = new Set(shop.importIds);
  const hosted = new Set<string>();
  for (const row of imports) {
    if (!row.seen && !row.undone && inShop.has(row.id)) hosted.add(row.id);
  }
  return hosted;
}

export type AfterShop = {
  /** The older lots the receipt's purchases probably replaced, at most three. */
  questions: StockItem[];
  /** The answered questions and the open ones. */
  total: number;
  /** How many more lots the fridge check would ask about, 0 unless one is in real doubt. */
  check: number;
  /** Whether a fridge check has nothing to ask beyond what is asked or offered here. */
  coversCheck: boolean;
  /** Whether a reminder for that check can be asked for from here. */
  canRemind: boolean;
  /** When the reminder they asked for goes out, null when none is ahead. */
  bookedAt: string | null;
};

/**
 * What to show after a receipt was added, or null for nothing. The check is offered only when
 * the server would send its reminder too: a lot the questions do not cover is in real doubt.
 */
export function afterShop({
  shop,
  answered,
  stock,
  foods,
  today,
  now,
  skipped,
  remindAt,
  reachable,
}: {
  shop: readonly Bought[] | null;
  /** The lots answered in the shop's card. */
  answered: ReadonlySet<string>;
  stock: readonly StockItem[];
  foods: ReadonlyMap<string, FoodChoice>;
  today: IsoDate;
  now: Date;
  /** The lots this phone skipped in the fridge check for a few days. */
  skipped: ReadonlySet<string>;
  /** The member's `checkRemindAt` in this household. */
  remindAt: string | null;
  /** Whether a fridge check push can reach the member: phone signed up, not muted or paused. */
  reachable: boolean;
}): AfterShop | null {
  const bookedAt = remindAt !== null && new Date(remindAt) > now ? remindAt : null;
  const bookedOnly = bookedAt
    ? { questions: [], total: 0, check: 0, coversCheck: false, canRemind: false, bookedAt }
    : null;
  if (!shop?.length) return bookedOnly;
  // A receipt that was undone has nothing left to ask about.
  const inStock = new Set(stock.map((item) => lotId(item.key)));
  const bought = shop.filter(({ lot }) => inStock.has(lotId(lot)));
  if (bought.length === 0) return bookedOnly;
  const replaced = [...replacedLots(stock, bought, foods, today, bought.length).values()];
  // An answered lot is a question again when another phone undid the answer.
  const settled = answered.size - replaced.filter((item) => answered.has(item.id)).length;
  // An answer makes no room for one more question: three is the limit for the whole shop.
  const questions = replaced.slice(0, Math.max(0, MAX_QUESTIONS - settled));
  const open = new Set(questions.map((item) => item.id));
  const rest = smartQueue(stock, foods, [], today, "smart", skipped).filter(
    ({ item }) => !open.has(item.id),
  );
  const check = rest.some(({ assessment }) => assessment.drift >= 1) ? rest.length : 0;
  if (questions.length === 0 && check === 0 && !bookedAt) return null;
  return {
    questions,
    total: settled + questions.length,
    check,
    coversCheck: check > 0 || (questions.length > 0 && rest.length === 0),
    canRemind: reachable && check > 0 && !bookedAt,
    bookedAt,
  };
}

/** The member's next daily reminder time after `now`, as HH:MM, or null without one. */
export function nextReminderClock(digestTimes: readonly string[], now: Date): string | null {
  const clock = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const sorted = [...digestTimes].sort();
  return sorted.find((time) => time > clock) ?? sorted[0] ?? null;
}

/** Formats a quick-preset delay in minutes, such as "In 30 Min. erinnern" or "In 2 Std. erinnern". */
export function formatQuickDelay(minutes: number, t: TFunction): string {
  if (minutes < 60) return t("afterShop.inMinutes", { count: minutes });
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (rest === 0) return t("afterShop.inHours", { count: hours });
  return t("afterShop.inHoursMinutes", { hours, minutes: rest });
}

/** Formats a booked reminder timestamp: clock time today, short day + clock time on a later day. */
export function formatBookedAt(
  iso: string,
  today: IsoDate,
  language: Language,
  t: TFunction,
): string {
  const at = new Date(iso);
  const time = at.toLocaleTimeString(language, { hour: "2-digit", minute: "2-digit" });
  if (toIsoDate(at) === today) return t("afterShop.booked", { time });
  const day = at.toLocaleDateString(language, { weekday: "short", day: "numeric", month: "short" });
  return t("afterShop.bookedDay", { day, time });
}

/** Formats a local `Date` as a `datetime-local` input value (`YYYY-MM-DDTHH:MM`). */
export function toDatetimeLocal(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

/** Parses a `datetime-local` value and ensures it falls within `[+5 min, +7 days]` from `now`. */
export function parseCustomReminderTime(value: string, now: Date): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  const ahead = parsed.getTime() - now.getTime();
  if (ahead < MIN_CUSTOM_AHEAD_MS || ahead > MAX_CUSTOM_AHEAD_MS) return null;
  return parsed;
}
