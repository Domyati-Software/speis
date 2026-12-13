import {
  apply,
  type Lot,
  type LotCommand,
  type LotKey,
  lotId,
  normalizeVariant,
  touchedKeys,
} from "./apply";
import { shoppingId } from "./map";
import type { ApiShoppingEntry, ApiStock, Command } from "./speis";

/** The lots and shopping entries a command changed, as they were before it. Undo restores them. */
export type Snapshot = {
  claim?: boolean;
  minimum?: Extract<Command, { type: "set_min_quantity" }>;
  lots: [LotKey, Lot | null][];
  shopping: [string, ApiShoppingEntry | null][];
};

export type FoodFacts = {
  minQuantity: number;
  packSize: number | null;
  predictedDays: Record<string, number>;
};

/**
 * The packs to buy to get back to `minQuantity` units with `left` units at home. A unit is a
 * piece for a food counted by the piece, else a container, and a pack holds `pack` units. The
 * server's `shortfall`.
 */
export function shortfall(minQuantity: number, pack: number, left: number): number {
  return Math.ceil(Math.max(0, minQuantity - left) / pack);
}

/** The units of a lot that count toward its food's minimum: a nearly empty opened unit does not. */
export function countedUnits(units: number, level: Lot["level"]): number {
  return level === "low" ? units - 1 : units;
}

/** The packs to buy of a food after these lots, by its minimum: 0 when it has enough. */
export function foodShortfall(
  lots: readonly Pick<Lot, "food_id" | "units" | "level">[],
  foodId: string,
  minQuantity: number,
  packSize: number | null,
): number {
  const left = lots.reduce(
    (sum, lot) => (lot.food_id === foodId ? sum + countedUnits(lot.units, lot.level) : sum),
    0,
  );
  return shortfall(minQuantity, packSize ?? 1, left);
}

export type OptimisticContext = {
  actor: string;
  foods: ReadonlyMap<string, FoodFacts>;
  snapshots: ReadonlyMap<string, Snapshot>;
};

const LOT_COMMANDS = new Set<Command["type"]>([
  "add",
  "use_up",
  "discard",
  "gone",
  "set_level",
  "open",
  "freeze",
  "move",
  "set_expiry",
  "confirm",
  "set_variant",
  "set_food",
]);

function isLotCommand(command: Command): command is LotCommand {
  return LOT_COMMANDS.has(command.type);
}

/** The lot commands after which a food below its minimum goes on the list: `_top_up`'s. */
const TOPS_UP = ["use_up", "discard", "gone", "set_level"] as const;

function topsUp(command: Command): command is Extract<Command, { type: (typeof TOPS_UP)[number] }> {
  return (TOPS_UP as readonly string[]).includes(command.type);
}

type ShoppingKey = { food_id?: string | null; text?: string | null; variant?: string | null };

function shoppingKeys(stock: ApiStock, command: Command): ShoppingKey[] {
  if (topsUp(command)) return [{ food_id: command.lot.food_id }];
  switch (command.type) {
    case "add": {
      const variant = normalizeVariant(command.variant);
      if (variant) {
        const exactId = shoppingId({ food_id: command.food_id, variant });
        if (stock.shopping.some((entry) => shoppingId(entry) === exactId)) {
          return [{ food_id: command.food_id, variant }];
        }
      }
      return [{ food_id: command.food_id }];
    }
    case "set_min_quantity":
      return [{ food_id: command.food_id }];
    case "shopping_add":
    case "shopping_check":
    case "shopping_claim":
    case "shopping_set_quantity":
    case "shopping_remove":
      return [
        {
          food_id: command.food_id,
          text: command.text?.trim(),
          variant: normalizeVariant(command.variant),
        },
      ];
    case "shopping_set_variant":
      return [
        { food_id: command.food_id, variant: normalizeVariant(command.variant) },
        { food_id: command.food_id, variant: normalizeVariant(command.new_variant) },
      ];
    default:
      return [];
  }
}

export function snapshot(
  stock: ApiStock,
  command: Command,
  foods?: ReadonlyMap<string, Pick<FoodFacts, "minQuantity">>,
): Snapshot {
  const previousMin =
    command.type === "set_min_quantity" ? foods?.get(command.food_id)?.minQuantity : undefined;
  const lots = new Map(stock.lots.map((lot) => [lotId(lot), lot]));
  const entries = new Map(stock.shopping.map((entry) => [shoppingId(entry), entry]));
  return {
    claim: command.type === "shopping_claim" ? (command.claimed ?? true) : undefined,
    minimum:
      command.type === "set_min_quantity" && previousMin !== undefined
        ? { ...command, min_quantity: previousMin }
        : undefined,
    lots: isLotCommand(command)
      ? touchedKeys(command).map((key) => [key, lots.get(lotId(key)) ?? null])
      : [],
    shopping: shoppingKeys(stock, command).map((key) => {
      const id = shoppingId(key);
      return [id, entries.get(id) ?? null];
    }),
  };
}

function restore(stock: ApiStock, saved: Snapshot, actor: string): ApiStock {
  const lots = new Map(stock.lots.map((lot) => [lotId(lot), lot]));
  for (const [key, lot] of saved.lots) {
    if (lot) lots.set(lotId(key), lot);
    else lots.delete(lotId(key));
  }
  const entries = new Map(stock.shopping.map((entry) => [shoppingId(entry), entry]));
  for (const [id, entry] of saved.shopping) {
    if (saved.claim !== undefined) {
      const current = entries.get(id);
      if (
        current &&
        entry &&
        current.id === entry.id &&
        !current.checked_at &&
        current.claimed_by === claimed(entry, actor, saved.claim).claimed_by
      ) {
        entries.set(id, { ...current, claimed_by: entry.claimed_by });
      }
    } else if (entry) entries.set(id, entry);
    else entries.delete(id);
  }
  return { ...stock, lots: [...lots.values()], shopping: [...entries.values()] };
}

function setEntry(
  shopping: readonly ApiShoppingEntry[],
  id: string,
  change: (entry: ApiShoppingEntry | undefined) => ApiShoppingEntry | null,
): ApiShoppingEntry[] {
  const existing = shopping.find((entry) => shoppingId(entry) === id);
  const next = change(existing);
  if (!next) return shopping.filter((entry) => entry !== existing);
  if (!existing) return [...shopping, next];
  return shopping.map((entry) => (entry === existing ? next : entry));
}

/**
 * An entry in the basket needs nobody to get it, and only the member who claimed an entry lets
 * it go. The server's `_claimed`.
 */
function claimed(entry: ApiShoppingEntry, actor: string, claim: boolean): ApiShoppingEntry {
  if (entry.checked_at) return entry;
  if (claim) return { ...entry, claimed_by: actor };
  return entry.claimed_by === actor ? { ...entry, claimed_by: null } : entry;
}

function shopping(stock: ApiStock, command: Command, actor: string): ApiShoppingEntry[] {
  switch (command.type) {
    case "add": {
      const units = command.units ?? 1;
      const packs = command.pack_size ? Math.ceil(units / command.pack_size) : units;
      const variant = normalizeVariant(command.variant);
      const exactId = shoppingId({ food_id: command.food_id, variant });
      const genericId = shoppingId({ food_id: command.food_id });
      const targetId = stock.shopping.some((entry) => shoppingId(entry) === exactId)
        ? exactId
        : genericId;
      return setEntry(stock.shopping, targetId, (entry) =>
        entry && entry.quantity > packs ? { ...entry, quantity: entry.quantity - packs } : null,
      );
    }
    case "shopping_add": {
      const text = command.text?.trim() ?? null;
      const variant = command.food_id ? normalizeVariant(command.variant) : null;
      return setEntry(
        stock.shopping,
        shoppingId({ food_id: command.food_id, text, variant }),
        (entry) =>
          entry
            ? {
                ...entry,
                quantity: entry.quantity + (command.quantity ?? 1),
                checked_at: null,
                checked_by: null,
              }
            : {
                id: command.id,
                food_id: command.food_id ?? null,
                variant,
                text,
                quantity: command.quantity ?? 1,
                auto: false,
                added_by: actor,
                added_at: command.occurred_at,
                checked_at: null,
                checked_by: null,
              },
      );
    }
    case "shopping_check":
      return setEntry(
        stock.shopping,
        shoppingId({
          food_id: command.food_id,
          text: command.text?.trim(),
          variant: normalizeVariant(command.variant),
        }),
        (entry) =>
          entry
            ? command.checked === false
              ? { ...entry, checked_at: null, checked_by: null }
              : { ...entry, checked_at: command.occurred_at, checked_by: actor, claimed_by: null }
            : null,
      );
    case "shopping_claim":
      return setEntry(
        stock.shopping,
        shoppingId({
          food_id: command.food_id,
          text: command.text?.trim(),
          variant: normalizeVariant(command.variant),
        }),
        (entry) => (entry ? claimed(entry, actor, command.claimed ?? true) : null),
      );
    case "shopping_set_quantity":
      return setEntry(
        stock.shopping,
        shoppingId({
          food_id: command.food_id,
          text: command.text?.trim(),
          variant: normalizeVariant(command.variant),
        }),
        (entry) => (entry ? { ...entry, quantity: command.quantity } : null),
      );
    case "shopping_set_variant": {
      const oldVariant = normalizeVariant(command.variant);
      const newVariant = normalizeVariant(command.new_variant);
      if (oldVariant === newVariant) return [...stock.shopping];
      const oldId = shoppingId({ food_id: command.food_id, variant: oldVariant });
      const newId = shoppingId({ food_id: command.food_id, variant: newVariant });
      const existing = stock.shopping.find((entry) => shoppingId(entry) === oldId);
      if (!existing) return [...stock.shopping];
      const withoutOld = stock.shopping.filter((entry) => shoppingId(entry) !== oldId);
      return setEntry(withoutOld, newId, (target) =>
        target
          ? {
              ...target,
              quantity: target.quantity + existing.quantity,
              checked_at:
                target.checked_at === null || existing.checked_at === null
                  ? null
                  : target.checked_at,
              checked_by:
                target.checked_at === null || existing.checked_at === null
                  ? null
                  : target.checked_by,
            }
          : { ...existing, variant: newVariant },
      );
    }
    case "shopping_remove":
      return setEntry(
        stock.shopping,
        shoppingId({
          food_id: command.food_id,
          text: command.text?.trim(),
          variant: normalizeVariant(command.variant),
        }),
        () => null,
      );
    default:
      return [...stock.shopping];
  }
}

/**
 * With fewer than its minimum at home, a food goes on the list for the difference. An entry
 * that already asks for as much or more stays as it is, and so does one in the basket.
 */
function topUp(
  entries: ApiShoppingEntry[],
  foodId: string,
  missing: number,
  command: Pick<Command, "id" | "occurred_at">,
): ApiShoppingEntry[] {
  if (missing === 0) return entries;
  return setEntry(entries, shoppingId({ food_id: foodId }), (entry) =>
    entry
      ? entry.checked_at
        ? entry
        : { ...entry, quantity: Math.max(entry.quantity, missing) }
      : {
          id: command.id,
          food_id: foodId,
          text: null,
          quantity: missing,
          auto: true,
          added_by: null,
          added_at: command.occurred_at,
          checked_at: null,
          checked_by: null,
        },
  );
}

/** The server's effects of one command, applied on the phone before the server has seen it. */
export function applyCommand(
  stock: ApiStock,
  command: Command,
  context: OptimisticContext,
): ApiStock {
  if (command.type === "avoid_duplicate") return stock;
  if (command.type === "undo") {
    const saved = context.snapshots.get(command.event_id);
    return saved ? restore(stock, saved, context.actor) : stock;
  }
  if (command.type === "set_min_quantity") {
    const packSize = context.foods.get(command.food_id)?.packSize ?? null;
    const missing = foodShortfall(stock.lots, command.food_id, command.min_quantity, packSize);
    return { ...stock, shopping: topUp(stock.shopping, command.food_id, missing, command) };
  }
  if (!isLotCommand(command))
    return { ...stock, shopping: shopping(stock, command, context.actor) };

  const needsReview =
    command.type === "add" &&
    command.expires_on === null &&
    context.foods.get(command.food_id)?.predictedDays[command.location_id] === undefined;
  const lots = apply(stock.lots, command, context.actor, needsReview).stock;
  const entries = shopping(stock, command, context.actor);

  if (topsUp(command)) {
    const foodId = command.lot.food_id;
    const facts = context.foods.get(foodId);
    const missing = foodShortfall(lots, foodId, facts?.minQuantity ?? 1, facts?.packSize ?? null);
    return { ...stock, lots, shopping: topUp(entries, foodId, missing, command) };
  }
  return { ...stock, lots, shopping: entries };
}

export function applyAll(
  stock: ApiStock,
  commands: readonly Command[],
  context: OptimisticContext,
): ApiStock {
  return commands.reduce((current, command) => applyCommand(current, command, context), stock);
}
