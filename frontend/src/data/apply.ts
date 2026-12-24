/**
 * The stock rules of `backend/src/speis/stock/apply.py`, for optimistic updates on the phone.
 * `shared/stock-cases.json` keeps the two equal.
 */
import type { components } from "../api/schema";
import type { Command } from "./speis";

type Schemas = components["schemas"];
export type Lot = Schemas["Lot"];
export type LotKey = Schemas["LotKey"];
export type LotCommand =
  | Schemas["Add"]
  | Schemas["UseUp"]
  | Schemas["Discard"]
  | Schemas["Gone"]
  | Schemas["SetLevel"]
  | Schemas["Open"]
  | Schemas["Freeze"]
  | Schemas["Move"]
  | Schemas["SetExpiry"]
  | Schemas["Confirm"]
  | Schemas["SetVariant"]
  | Schemas["SetFood"];
export type Outcome = { stock: Lot[]; units: number };

const LEVEL_ORDER = { low: 0, half: 1, full: 2 } as const;

export const VARIANT_LENGTH = 40;
/** Upper bound for a single lot event. A stock check can group several removals. */
export const MAX_UNITS = 999;

/** A variant as it is stored and compared: one space between words, and null for no text. */
export function normalizeVariant(text: string | null | undefined): string | null {
  const variant = (text ?? "").split(/\s+/).filter(Boolean).join(" ");
  return variant === "" ? null : variant;
}

/**
 * The variety a scanned product's name or a receipt line fills in, as printed, so two tins of
 * tomatoes stay apart. A name too long for a variety is cut at the last whole word that fits.
 */
export function variantFrom(description: string | null | undefined): string {
  const text = normalizeVariant(description) ?? "";
  if (text.length <= VARIANT_LENGTH) return text;
  const space = text.lastIndexOf(" ", VARIANT_LENGTH);
  return text.slice(0, space > 0 ? space : VARIANT_LENGTH);
}

/** The variant comes last, so a `|` inside it cannot make two keys look alike. */
export function lotId(key: LotKey): string {
  return `${key.food_id}|${key.location_id}|${key.expires_on ?? ""}|${key.variant ?? ""}`;
}

export function keyOf(lot: LotKey): LotKey {
  return {
    food_id: lot.food_id,
    location_id: lot.location_id,
    expires_on: lot.expires_on,
    variant: lot.variant ?? null,
  };
}

/** Mirrors learned_date_kind. A reminder alone cannot teach a package label. */
export function learnedDateKind(command: Command) {
  if (command.type !== "add" && command.type !== "set_expiry") return null;
  if (!command.expires_on) return null;
  if (command.estimated && !(command.type === "set_expiry" && command.confirm_date_kind))
    return null;
  const foodId = command.type === "add" ? command.food_id : command.lot.food_id;
  return { foodId, dateKind: command.date_kind };
}

/** The calendar date of an ISO timestamp in the offset it was written with. */
export function dayOf(occurredAt: string): string {
  return occurredAt.slice(0, 10);
}

/**
 * The days a typed date teaches its food's estimate in its place, or null: `learned_shelf_life`
 * in apply.py. Only a date for a sealed lot teaches, counted from the local day of the add, and
 * never a date before it. `lot` is a set_expiry's lot before the change.
 */
export function learnedShelfLife(
  command: Schemas["Add"] | Schemas["SetExpiry"],
  lot?: { addedOn: string; openedOn: string | null },
): number | null {
  if (command.estimated || !command.expires_on) return null;
  let addedOn = dayOf(command.occurred_at);
  if (command.type === "set_expiry") {
    if (!lot || lot.openedOn !== null) return null;
    addedOn = lot.addedOn;
  }
  const days = (Date.parse(command.expires_on) - Date.parse(addedOn)) / 86_400_000;
  return days >= 0 ? days : null;
}

function before(a: string, b: string): boolean {
  return Date.parse(a) < Date.parse(b);
}

export function sighted(lot: Lot, occurredAt: string, actor: string): Lot {
  if (before(occurredAt, lot.last_confirmed_at)) return lot;
  return { ...lot, last_confirmed_at: occurredAt, last_confirmed_by: actor };
}

export function totalUnits(lot: Pick<Lot, "units" | "missing_bottles">, size: number): number {
  return lot.units * size - (lot.missing_bottles ?? 0);
}

export function packUnits(total: number, size: number): { units: number; missing: number } {
  return {
    units: Math.ceil(total / size),
    missing: (size - (total % size)) % size,
  };
}

export function repack(lot: Lot, oldSize: number, newSize: number): Lot {
  const { units, missing } = packUnits(totalUnits(lot, oldSize), newSize);
  return {
    ...lot,
    units,
    missing_bottles: missing,
    bottle_pack_size: newSize,
  };
}

export function merge(existing: Lot, incoming: Lot): Lot {
  const first = before(incoming.added_at, existing.added_at) ? incoming : existing;
  const second = first === incoming ? existing : incoming;
  const last = before(existing.last_confirmed_at, incoming.last_confirmed_at) ? incoming : existing;
  const opened = [existing.opened_on, incoming.opened_on].filter((d): d is string => d != null);
  const frozen = [existing.frozen_on, incoming.frozen_on].filter((d): d is string => d != null);
  const size =
    (existing.bottle_pack_size ?? 1) > 1
      ? (existing.bottle_pack_size ?? 1)
      : (incoming.bottle_pack_size ?? 1);
  const sourceSize = (incoming.bottle_pack_size ?? 1) > 1 ? (incoming.bottle_pack_size ?? 1) : size;
  const { units, missing } = packUnits(
    totalUnits(existing, size) + totalUnits(incoming, sourceSize),
    size,
  );
  return {
    ...existing,
    ...(size > 1 || missing > 0 ? { missing_bottles: missing, bottle_pack_size: size } : {}),
    units,
    level:
      LEVEL_ORDER[incoming.level] < LEVEL_ORDER[existing.level] ? incoming.level : existing.level,
    date_kind: [existing.date_kind, incoming.date_kind].includes("use_by")
      ? "use_by"
      : "best_before",
    opened_on: opened.length ? (opened.sort()[0] ?? null) : null,
    needs_review: existing.needs_review || incoming.needs_review,
    estimated: existing.estimated && incoming.estimated,
    added_by: first.added_by,
    added_at: first.added_at,
    last_confirmed_at: last.last_confirmed_at,
    last_confirmed_by: last.last_confirmed_by,
    barcode: first.barcode ?? second.barcode ?? null,
    receipt_text: first.receipt_text ?? second.receipt_text ?? null,
    frozen_on: frozen.length ? (frozen.sort()[0] ?? null) : null,
  };
}

class Stock {
  private readonly lots: Lot[];

  constructor(
    lots: readonly Lot[],
    private readonly capacity?: (key: LotKey) => number | undefined,
  ) {
    this.lots = [...lots];
  }

  // A command looks up at most two lots. Avoid rebuilding an index of the entire household.
  private index(key: LotKey): number {
    return this.lots.findIndex(
      (lot) =>
        lot.food_id === key.food_id &&
        lot.location_id === key.location_id &&
        lot.expires_on === key.expires_on &&
        (lot.variant ?? null) === (key.variant ?? null),
    );
  }

  get(key: LotKey): Lot | undefined {
    const lot = this.lots[this.index(key)];
    const size = this.capacity?.(key);
    return lot && size && (lot.bottle_pack_size ?? 1) === 1
      ? { ...lot, bottle_pack_size: size }
      : lot;
  }

  set(lot: Lot) {
    const index = this.index(lot);
    if (index < 0) this.lots.push(lot);
    else this.lots[index] = lot;
  }

  delete(key: LotKey) {
    const index = this.index(key);
    if (index >= 0) this.lots.splice(index, 1);
  }

  put(lot: Lot) {
    const size = this.capacity?.(lot);
    if (size)
      lot = repack(lot, (lot.bottle_pack_size ?? 1) > 1 ? (lot.bottle_pack_size ?? 1) : size, size);
    const existing = this.get(lot);
    this.set(existing ? merge(existing, lot) : lot);
  }

  /** Removes `units` from `lot` and returns them as a lot of their own, sealed units first. */
  take(lot: Lot, units: number): Lot {
    if (units >= lot.units) {
      this.delete(lot);
      return lot;
    }
    this.set({ ...lot, units: lot.units - units });
    return {
      ...lot,
      units,
      level: "full",
      opened_on: null,
      ...(lot.missing_bottles ? { missing_bottles: 0 } : {}),
    };
  }

  done(units: number): Outcome {
    return { stock: this.lots, units };
  }
}

/** The units a command for `units` of `lot` acts on: all of them when left out. */
function some(lot: Lot, units: number | null | undefined): number {
  return units == null ? lot.units : Math.min(units, lot.units);
}

export type ApplyOptions = {
  needsReview?: boolean;
  capacity?: (key: LotKey) => number | undefined;
  /** The place an `add`, `move` or `freeze` puts food in is a freezer. */
  intoFreezer?: boolean;
};

/**
 * The stock after `command`. Commands written against an older stock are clamped, never
 * refused, so phones that sync in any order end with the same stock.
 */
export function apply(
  lots: readonly Lot[],
  command: LotCommand,
  actor: string,
  { needsReview = false, capacity, intoFreezer = false }: ApplyOptions = {},
): Outcome {
  const stock = new Stock(lots, capacity);
  const today = dayOf(command.occurred_at);

  if (command.type === "add") {
    const units = command.units ?? 1;
    stock.put({
      food_id: command.food_id,
      location_id: command.location_id,
      expires_on: command.expires_on,
      variant: command.variant ?? null,
      units,
      level: "full",
      date_kind: command.date_kind,
      opened_on: null,
      needs_review: needsReview,
      estimated: command.estimated ?? false,
      added_by: actor,
      added_at: command.occurred_at,
      last_confirmed_at: command.occurred_at,
      last_confirmed_by: actor,
      barcode: command.barcode ?? null,
      receipt_text: command.receipt_text ?? null,
      frozen_on: intoFreezer ? today : null,
    });
    return stock.done(units);
  }

  const lot = stock.get(command.lot);
  if (!lot) return stock.done(0);

  switch (command.type) {
    case "use_up":
    case "discard":
    case "gone": {
      if (command.type !== "gone" && command.bottle_pack_size != null) {
        const size = command.bottle_pack_size;
        const available = totalUnits(lot, size);
        const removed = Math.min(command.units ?? 1, available);
        const remaining = available - removed;
        if (!remaining) stock.delete(lot);
        else {
          const { units, missing } = packUnits(remaining, size);
          stock.set(
            sighted(
              {
                ...lot,
                units,
                missing_bottles: missing,
                bottle_pack_size: size,
                level: "full",
                opened_on: null,
              },
              command.occurred_at,
              actor,
            ),
          );
        }
        return stock.done(removed);
      }
      const removed = Math.min(command.units ?? 1, lot.units);
      if (removed === lot.units) stock.delete(lot);
      else
        stock.set(
          sighted(
            {
              ...lot,
              units: lot.units - removed,
              level: "full",
              opened_on: null,
              ...(lot.missing_bottles ? { missing_bottles: 0 } : {}),
            },
            command.occurred_at,
            actor,
          ),
        );
      return stock.done(removed);
    }
    case "set_level": {
      const openedOn = lot.opened_on ?? (command.level !== "full" ? today : null);
      stock.set(
        sighted({ ...lot, level: command.level, opened_on: openedOn }, command.occurred_at, actor),
      );
      return stock.done(1);
    }
    case "open": {
      const seen = sighted(lot, command.occurred_at, actor);
      const newDate = command.opened_expires_on ?? null;
      if (newDate === null || (seen.expires_on !== null && newDate >= seen.expires_on)) {
        stock.set({ ...seen, opened_on: seen.opened_on ?? today });
        return stock.done(1);
      }
      const opened = seen.opened_on ?? today;
      stock.delete(seen);
      if (seen.units > 1) {
        stock.set({
          ...seen,
          units: seen.units - 1,
          level: "full",
          opened_on: null,
          ...(seen.missing_bottles ? { missing_bottles: 0 } : {}),
        });
      }
      stock.put({ ...seen, units: 1, expires_on: newDate, opened_on: opened, estimated: true });
      return stock.done(1);
    }
    case "move":
    case "freeze": {
      const expires = command.type === "freeze" ? command.expires_on : lot.expires_on;
      if (command.to_location_id === lot.location_id && expires === lot.expires_on)
        return stock.done(0);
      const units = some(lot, command.units);
      let taken = sighted(stock.take(lot, units), command.occurred_at, actor);
      if (command.type === "freeze") {
        taken = {
          ...taken,
          expires_on: command.expires_on,
          date_kind: "best_before",
          estimated: true,
        };
      }
      // Between two freezers the food stays frozen. Thawed food follows its date again.
      const frozenOn = intoFreezer ? (taken.frozen_on ?? today) : null;
      stock.put({ ...taken, location_id: command.to_location_id, frozen_on: frozenOn });
      return stock.done(units);
    }
    case "set_expiry": {
      // The same date only changes the kind or makes it exact, and that is true of every unit.
      const units = command.expires_on === lot.expires_on ? lot.units : some(lot, command.units);
      const taken = sighted(stock.take(lot, units), command.occurred_at, actor);
      stock.put({
        ...taken,
        expires_on: command.expires_on,
        date_kind: command.date_kind,
        needs_review: false,
        estimated: command.estimated ?? false,
      });
      return stock.done(units);
    }
    case "confirm":
      stock.set(sighted(lot, command.occurred_at, actor));
      return stock.done(lot.units);
    case "set_variant":
      if (command.variant === (lot.variant ?? null)) return stock.done(0);
      stock.delete(lot);
      stock.put({ ...lot, variant: command.variant });
      return stock.done(lot.units);
    case "set_food":
      if (command.food_id === lot.food_id) return stock.done(0);
      stock.delete(lot);
      if (command.food_id != null) stock.put({ ...lot, food_id: command.food_id });
      return stock.done(lot.units);
  }
}
