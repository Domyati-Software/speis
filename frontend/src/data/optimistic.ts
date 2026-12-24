import {
  apply,
  type Lot,
  type LotCommand,
  lotId,
  normalizeVariant,
  packUnits,
  repack,
  sighted,
  totalUnits,
} from "./apply";
import { type Minimum, minimumChange, type StockCheck } from "./commands";
import { applyFoodCommand, type FoodFacts, shoppingId } from "./map";
import type { ApiShoppingEntry, ApiStock, Command } from "./speis";

/** The lots and shopping entries a command changed, as they were before it. Undo restores them. */
export type Snapshot = {
  minimum?: Minimum;
  trips?: ApiStock["trips"];
  lots: [string, Lot | null][];
  shopping: [string, ApiShoppingEntry | null][];
};

const NEW_FOOD: FoodFacts = {
  minQuantity: 1,
  packSize: null,
  defaultPackSize: null,
  variantPackSizes: {},
  predictions: {},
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
  /** The ids of the household's freezers. Food that goes into one remembers the day. */
  freezers?: ReadonlySet<string>;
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

/** applyCommand preserves unchanged rows. Compare by key so reordering alone needs no undo. */
function changedRows<T>(
  before: readonly T[],
  after: readonly T[],
  id: (row: T) => string,
): [string, T | null][] {
  if (before === after) return [];
  // Unchanged rows retain their identity. Build keys only for the few rows that changed.
  const remaining = new Set(before);
  const changed = new Map<string, T | null>();
  for (const row of after) {
    if (!remaining.delete(row)) changed.set(id(row), null);
  }
  for (const row of remaining) changed.set(id(row), row);
  return [...changed];
}

export function snapshot(before: ApiStock, after: ApiStock): Snapshot {
  const shopping = changedRows(before.shopping, after.shopping, shoppingId);
  return {
    lots: changedRows(before.lots, after.lots, lotId),
    shopping,
    trips: shopping.some(([, row]) => row?.claimed_by) ? before.trips : undefined,
  };
}

/** Advance the food facts alongside the stock in outbox order. */
function projection(context: OptimisticContext) {
  const foods = new Map(context.foods);
  const current = { ...context, foods };
  function advance(stock: ApiStock, command: Command) {
    if (command.type === "create_food" && !foods.has(command.id))
      foods.set(command.id, {
        ...NEW_FOOD,
        category: command.category,
        minQuantity: command.category === "leftovers" ? 0 : 1,
      });
    const next = applyCommand(stock, command, current);
    const id =
      minimumChange(command, current.snapshots)?.foodId ??
      ("food_id" in command ? command.food_id : null);
    if (id) {
      const facts = foods.get(id) ?? NEW_FOOD;
      const changed = applyFoodCommand(id, facts, command, current.snapshots);
      if (changed !== facts) foods.set(id, changed);
    }
    return next;
  }
  return { foods, advance };
}

/** A command undoes to the state after all earlier sends, even within the same render. */
export function prepareBatch(
  stock: ApiStock,
  commands: readonly Command[],
  context: OptimisticContext,
  pending: readonly Command[] = [],
) {
  const { foods, advance } = projection(context);
  let current = pending.reduce(advance, stock);
  return commands.map((command) => {
    const foodId = minimumChange(command)?.foodId;
    const quantity = foodId ? foods.get(foodId)?.minQuantity : undefined;
    const next = advance(current, command);
    const before = snapshot(current, next);
    if (foodId && quantity !== undefined) before.minimum = { foodId, quantity };
    current = next;
    return { command, before };
  });
}

function restoreRows<T>(
  rows: readonly T[],
  saved: [string, T | null][],
  id: (row: T) => string,
): T[] {
  const result = new Map(rows.map((row) => [id(row), row]));
  for (const [key, row] of saved) {
    if (row === null) result.delete(key);
    else result.set(key, row);
  }
  return [...result.values()];
}

function restore(stock: ApiStock, saved: Snapshot): ApiStock {
  const shopping = saved.shopping.map(([key, row]): [string, ApiShoppingEntry | null] => {
    if (!row?.claimed_by) return [key, row];
    const held = stock.shopping.some(
      (e) => e.claimed_by === row.claimed_by && shoppingId(e) === key,
    );
    const trip = saved.trips?.find((t) => t.user_id === row.claimed_by);
    const active =
      trip &&
      stock.trips?.some((t) => t.user_id === trip.user_id && t.started_at === trip.started_at);
    return [key, held || active ? row : { ...row, claimed_by: null }];
  });
  return {
    ...stock,
    lots: restoreRows(stock.lots, saved.lots, lotId),
    shopping: restoreRows(stock.shopping, shopping, shoppingId),
  };
}

function setEntry(
  shopping: ApiShoppingEntry[],
  id: string,
  change: (entry: ApiShoppingEntry | undefined) => ApiShoppingEntry | null,
): ApiShoppingEntry[] {
  const existing = shopping.find((entry) => shoppingId(entry) === id);
  const next = change(existing);
  if (next === (existing ?? null)) return shopping;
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
                auto: false,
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
        (entry) => (entry ? { ...entry, quantity: command.quantity, auto: false } : null),
      );
    case "shopping_set_variant": {
      const oldVariant = normalizeVariant(command.variant);
      const newVariant = normalizeVariant(command.new_variant);
      if (oldVariant === newVariant) return stock.shopping;
      const oldId = shoppingId({ food_id: command.food_id, variant: oldVariant });
      const newId = shoppingId({ food_id: command.food_id, variant: newVariant });
      const existing = stock.shopping.find((entry) => shoppingId(entry) === oldId);
      if (!existing) return stock.shopping;
      const destination = stock.shopping.find((entry) => shoppingId(entry) === newId);
      if (
        destination?.claimed_by &&
        existing.claimed_by &&
        destination.claimed_by !== existing.claimed_by
      )
        return stock.shopping;
      const withoutOld = stock.shopping.filter((entry) => shoppingId(entry) !== oldId);
      return setEntry(withoutOld, newId, (target) =>
        target
          ? {
              ...target,
              quantity: target.quantity + existing.quantity,
              auto: target.auto && existing.auto,
              claimed_by: target.claimed_by ?? existing.claimed_by,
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
      return stock.shopping;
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
      ? entry.checked_at || entry.quantity >= missing
        ? entry
        : { ...entry, quantity: missing }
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

/** Project the final state only. The outbox retains the user's actual purchase request. */
function applyCheck(stock: ApiStock, command: StockCheck, context: OptimisticContext): ApiStock {
  const { food_id, purchase, minimum, edits } = command;
  const byId = new Map(stock.lots.map((lot) => [lotId(lot), lot]));
  let eaten = false;
  for (const edit of edits) {
    const id = lotId(edit.lot);
    const lot = byId.get(id);
    const used = (edit.eaten ?? 0) + (edit.discarded ?? 0) + (edit.gone ?? 0);
    if (
      !lot ||
      used > lot.units ||
      (edit.expected_units != null && lot.units !== edit.expected_units)
    )
      return stock;
    eaten ||= (edit.eaten ?? 0) > 0;
    const units = lot.units - used + (edit.increase ?? 0);
    if (!units) byId.delete(id);
    else
      byId.set(
        id,
        sighted(
          {
            ...lot,
            units,
            ...(used
              ? {
                  level: "full" as const,
                  opened_on: null,
                  ...(lot.missing_bottles ? { missing_bottles: 0 } : {}),
                }
              : {}),
          },
          command.occurred_at,
          context.actor,
        ),
      );
  }
  const lots = [...byId.values()];
  if (purchase && purchase.action !== "buy") return { ...stock, lots };
  const facts = context.foods.get(food_id);
  const generic = stock.shopping.find((entry) => entry.food_id === food_id && !entry.variant);
  const missing =
    facts?.category !== "leftovers" && (eaten || minimum) && !generic?.checked_at
      ? foodShortfall(
          lots,
          food_id,
          minimum?.quantity ?? facts?.minQuantity ?? 1,
          facts?.packSize ?? null,
        )
      : 0;
  if (!purchase)
    return { ...stock, lots, shopping: topUp(stock.shopping, food_id, missing, command) };
  const variant = purchase.variant ?? null;
  const separate = variant && generic;
  const quantity = separate
    ? purchase.packs
    : Math.max(purchase.packs, missing - (generic?.quantity ?? 0));
  const base = separate
    ? {
        ...stock,
        shopping: topUp(stock.shopping, food_id, Math.max(0, missing - quantity), command),
      }
    : stock;
  const entries = shopping(
    base,
    {
      type: "shopping_add",
      id: command.id,
      occurred_at: command.occurred_at,
      food_id,
      variant,
      quantity,
    },
    context.actor,
  );
  if (separate) return { ...stock, lots, shopping: entries };
  return {
    ...stock,
    lots,
    shopping: entries.map((entry) =>
      entry.id === command.id && missing ? { ...entry, auto: true, added_by: null } : entry,
    ),
  };
}

function applySetPackSize(
  stock: ApiStock,
  command: Extract<Command, { type: "set_pack_size" }>,
  context: OptimisticContext,
): ApiStock {
  const facts = context.foods.get(command.food_id);
  const prevPack = facts?.packSize ?? null;
  const nextPack = command.pack_size ?? null;
  if (command.variant || command.keep_mode) {
    const oldSize =
      (command.variant ? facts?.variantPackSizes?.[command.variant] : undefined) ??
      facts?.defaultPackSize ??
      prevPack;
    if (prevPack !== null || !oldSize || !nextPack || oldSize === nextPack) return stock;
    return {
      ...stock,
      lots: stock.lots.map((lot) =>
        lot.food_id === command.food_id &&
        (command.variant
          ? lot.variant === command.variant
          : !facts?.variantPackSizes?.[lot.variant ?? ""])
          ? repack(lot, oldSize, nextPack)
          : lot,
      ),
    };
  }
  if ((prevPack === null) === (nextPack === null)) return stock;
  return {
    ...stock,
    lots: stock.lots.map((lot) => {
      if (lot.food_id !== command.food_id) return lot;
      const remembered = lot.variant ? facts?.variantPackSizes?.[lot.variant] : undefined;
      if (prevPack !== null && nextPack === null) {
        const size = remembered ?? prevPack;
        const { units, missing } = packUnits(lot.units, size);
        return { ...lot, units, missing_bottles: missing, bottle_pack_size: size };
      }
      return {
        ...lot,
        units: totalUnits(lot, remembered ?? nextPack ?? 1),
        missing_bottles: 0,
        bottle_pack_size: 1,
        level: "full",
        opened_on: null,
      };
    }),
  };
}

/** The server's effects of one command, applied on the phone before the server has seen it. */
export function applyCommand(
  stock: ApiStock,
  command: Command,
  context: OptimisticContext,
): ApiStock {
  if (command.type === "check_stock") {
    if (
      command.edits.some((edit) => {
        const lot = stock.lots.find((lot) => lotId(lot) === lotId(edit.lot));
        return (
          !lot ||
          (edit.eaten ?? 0) + (edit.discarded ?? 0) + (edit.gone ?? 0) > lot.units ||
          (edit.expected_units != null && lot.units !== edit.expected_units)
        );
      })
    )
      return stock;
    let next = applyCheck(stock, command, context);
    if (command.expiry) next = applyCommand(next, command.expiry, context);
    if (command.pack) next = applyCommand(next, command.pack, context);
    return next;
  }
  if (command.type === "avoid_duplicate") return stock;
  if (command.type === "undo") {
    const saved = context.snapshots.get(command.event_id);
    return saved ? restore(stock, saved) : stock;
  }
  if (command.type === "set_pack_size") return applySetPackSize(stock, command, context);
  if (command.type === "set_min_quantity") {
    if (command.remove_auto)
      return {
        ...stock,
        shopping: stock.shopping.filter(
          (entry) =>
            !(
              entry.auto &&
              !entry.checked_at &&
              entry.food_id === command.food_id &&
              entry.variant == null
            ),
        ),
      };
    if (context.foods.get(command.food_id)?.category === "leftovers") return stock;
    const packSize = context.foods.get(command.food_id)?.packSize ?? null;
    const missing = foodShortfall(stock.lots, command.food_id, command.min_quantity, packSize);
    return { ...stock, shopping: topUp(stock.shopping, command.food_id, missing, command) };
  }
  if (!isLotCommand(command))
    return { ...stock, shopping: shopping(stock, command, context.actor) };

  const needsReview =
    command.type === "add" &&
    command.expires_on === null &&
    context.foods.get(command.food_id)?.predictions[command.location_id] === undefined;
  const target =
    command.type === "add"
      ? command.location_id
      : command.type === "move" || command.type === "freeze"
        ? command.to_location_id
        : null;
  const { stock: lots, units } = apply(stock.lots, command, context.actor, {
    needsReview,
    capacity: (key) => {
      const facts = context.foods.get(key.food_id);
      if (!facts || facts.packSize !== null) return undefined;
      return (
        (key.variant ? facts.variantPackSizes?.[key.variant] : undefined) ??
        facts.defaultPackSize ??
        undefined
      );
    },
    intoFreezer: target !== null && (context.freezers?.has(target) ?? false),
  });
  if (units === 0) return stock;
  const entries = shopping(stock, command, context.actor);

  if (command.type === "use_up") {
    const foodId = command.lot.food_id;
    const facts = context.foods.get(foodId);
    const missing =
      facts?.category === "leftovers"
        ? 0
        : foodShortfall(lots, foodId, facts?.minQuantity ?? 1, facts?.packSize ?? null);
    return { ...stock, lots, shopping: topUp(entries, foodId, missing, command) };
  }
  return { ...stock, lots, shopping: entries };
}

export function applyAll(
  stock: ApiStock,
  commands: readonly Command[],
  context: OptimisticContext,
): ApiStock {
  if (!commands.length) return stock;
  return commands.reduce(projection(context).advance, stock);
}
