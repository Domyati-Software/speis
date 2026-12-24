import { useSyncExternalStore } from "react";
import { lotId } from "../data/apply";
import type { ImportedEbon } from "../data/speis";
import { smartQueue } from "../ui/drift";
import type { FoodChoice, IsoDate, StockItem } from "../ui/model";
import { type Bought, MAX_QUESTIONS, replacedLots } from "./overlap";

type Shop = { bought: Bought[]; day: IsoDate };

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
export function rememberShop(householdId: string, bought: Bought[], day: IsoDate) {
  if (bought.length === 0) return;
  const earlier = shops.get(householdId);
  // A second receipt on the same day joins the first, the newest purchases first.
  const kept = earlier?.day === day ? earlier.bought : [];
  shops.set(householdId, { bought: [...bought, ...kept], day });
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
  );
}

export function forgetShop(householdId: string) {
  if (shops.delete(householdId)) changed();
}

/** What today's receipts added in this household, or null without one. */
export function todaysShop(householdId: string, today: IsoDate): Bought[] | null {
  const shop = shops.get(householdId);
  return shop?.day === today ? shop.bought : null;
}

export function useShop(householdId: string, today: IsoDate): Bought[] | null {
  return useSyncExternalStore(subscribe, () => todaysShop(householdId, today));
}

export type AfterShop = {
  /** The older lots the receipt's purchases probably replaced, at most three. */
  questions: StockItem[];
  /** How many more lots the fridge check would ask about, 0 unless one is in real doubt. */
  check: number;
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
  stock,
  foods,
  today,
  now,
  skipped,
  remindAt,
  reachable,
}: {
  shop: readonly Bought[] | null;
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
  const bookedOnly = bookedAt ? { questions: [], check: 0, canRemind: false, bookedAt } : null;
  if (!shop?.length) return bookedOnly;
  // A receipt that was undone has nothing left to ask about.
  const inStock = new Set(stock.map((item) => lotId(item.key)));
  const bought = shop.filter(({ lot }) => inStock.has(lotId(lot)));
  if (bought.length === 0) return bookedOnly;
  const questions = [...replacedLots(stock, bought, foods, today, MAX_QUESTIONS).values()];
  const asked = new Set(questions.map((item) => item.id));
  const rest = smartQueue(stock, foods, [], today, "smart", skipped).filter(
    ({ item }) => !asked.has(item.id),
  );
  const check = rest.some(({ assessment }) => assessment.drift >= 1) ? rest.length : 0;
  if (questions.length === 0 && check === 0 && !bookedAt) return null;
  return { questions, check, canRemind: reachable && check > 0 && !bookedAt, bookedAt };
}

/** The member's next daily reminder time after `now`, as HH:MM, or null without one. */
export function nextReminderClock(digestTimes: readonly string[], now: Date): string | null {
  const clock = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const sorted = [...digestTimes].sort();
  return sorted.find((time) => time > clock) ?? sorted[0] ?? null;
}
