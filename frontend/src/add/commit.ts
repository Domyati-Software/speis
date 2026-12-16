import { MAX_UNITS, normalizeVariant } from "../data/apply";
import { type AddCommand, targetOf } from "../data/commands";
import type { Command } from "../data/speis";
import { learnedShelfLife, type ShoppingItem } from "../ui/model";
import type { Draft, SessionEntry, UnpackContext } from "./unpack";

export function stamp(context: UnpackContext) {
  return { id: context.newId(), occurred_at: context.now() };
}

type Purchase = Pick<
  SessionEntry,
  | "food"
  | "variant"
  | "location"
  | "expiresOn"
  | "dateKind"
  | "units"
  | "estimated"
  | "packSize"
  | "barcode"
  | "receiptText"
  | "unitPriceCents"
>;

/** The shelf life the first add among these commands teaches its food's prediction, or null. */
export function learnedByAdding(commands: readonly Command[]): number | null {
  const add = commands.find((c): c is AddCommand => c.type === "add");
  return add
    ? learnedShelfLife({
        expiresOn: add.expires_on ?? null,
        estimated: add.estimated ?? false,
        openedOn: null,
        addedOn: add.occurred_at.slice(0, 10),
      })
    : null;
}

export function addPack(context: UnpackContext, lot: Purchase, packs = 1): AddCommand {
  return {
    type: "add",
    ...stamp(context),
    food_id: lot.food.id,
    location_id: lot.location.id,
    expires_on: lot.expiresOn,
    date_kind: lot.dateKind,
    units: packs * (lot.packSize ?? 1),
    estimated: lot.estimated,
    variant: lot.variant,
    ...(lot.packSize === null ? {} : { pack_size: lot.packSize }),
    ...(lot.barcode === null ? {} : { barcode: lot.barcode }),
    ...(lot.receiptText === null ? {} : { receipt_text: lot.receiptText }),
    ...(lot.unitPriceCents == null ? {} : { unit_price_cents: lot.unitPriceCents }),
  };
}

/** Split only between whole packs so shopping quantities stay exact. */
function additions(context: UnpackContext, lot: Purchase): [AddCommand, ...AddCommand[]] {
  const capacity = Math.max(1, Math.floor(MAX_UNITS / (lot.packSize ?? 1)));
  const commands: [AddCommand, ...AddCommand[]] = [
    addPack(context, lot, Math.min(capacity, lot.units)),
  ];
  for (let left = lot.units - capacity; left > 0; left -= capacity) {
    commands.push(addPack(context, lot, Math.min(capacity, left)));
  }
  return commands;
}

function remove(context: UnpackContext, item: ShoppingItem): Command {
  return { type: "shopping_remove", ...stamp(context), ...targetOf(item) };
}

/** The server handles matching food entries. Remove typed or reassigned entries explicitly. */
function removals(
  context: UnpackContext,
  lot: Pick<Purchase, "food" | "variant">,
  items: readonly ShoppingItem[],
) {
  return items
    .filter(
      (item) =>
        item.foodId !== lot.food.id || (item.variant !== null && item.variant !== lot.variant),
    )
    .map((item) => remove(context, item));
}

export function commitStaged(
  context: UnpackContext,
  entries: readonly SessionEntry[],
  clearItems: readonly ShoppingItem[] = [],
) {
  const send: Command[] = [];
  const session = entries.map((entry) => {
    if (entry.undone || !entry.staged) return entry;
    const changes = [
      ...additions(context, entry),
      ...removals(context, entry, entry.shoppingItems ?? []),
    ];
    send.push(...changes);
    return { ...entry, staged: false, commands: [...entry.commands, ...changes.map((c) => c.id)] };
  });
  send.push(...clearItems.map((item) => remove(context, item)));
  return { session, send };
}

/** The scanned code should remember this food, or a variety or pack size other than the one it has. */
function relinks(draft: Draft, variant: string | null): boolean {
  if (draft.linkedFoodId !== draft.food.id || draft.linkedVariant !== variant) return true;
  return draft.packSize !== null && draft.packSize !== draft.scannedPackSize;
}

/** Links a scanned code to a food and variety, so its next scan adds them at once. */
export function linkCommand(
  context: UnpackContext,
  barcode: string,
  lot: Pick<SessionEntry, "food" | "variant" | "packSize">,
): Command {
  return {
    type: "link_barcode",
    ...stamp(context),
    barcode,
    food_id: lot.food.id,
    variant: lot.variant,
    ...(lot.packSize === null ? {} : { pack_size: lot.packSize }),
    picked: true,
  };
}

/**
 * The add, plus what the server cannot infer: linking a scanned code to the chosen food, and
 * taking a typed shopping list entry off the list. Food entries leave the list with the add.
 */
export function commit(
  draft: Draft,
  context: UnpackContext,
  {
    before = [],
    shoppingItems = draft.shoppingItem ? [draft.shoppingItem] : [],
  }: { before?: Command[]; shoppingItems?: ShoppingItem[] } = {},
): { entry: SessionEntry; send: Command[] } {
  const estimated = !draft.expiryTouched && draft.expiresOn !== null;
  const variant = normalizeVariant(draft.variant);
  const lot = { ...draft, variant, estimated };
  const adds = additions(context, lot);
  const send: Command[] = [...before, ...adds];
  if (draft.barcode && relinks(draft, variant)) {
    send.push(linkCommand(context, draft.barcode, { ...draft, variant }));
  }
  const removed = removals(context, lot, shoppingItems);
  send.push(...removed);
  return {
    entry: {
      id: adds[0].id,
      commands: [...adds, ...removed].map((c) => c.id),
      ...(draft.unitPriceCents != null ? { unitPriceCents: draft.unitPriceCents } : {}),
      ...(shoppingItems.length ? { shoppingItems } : {}),
      food: draft.food,
      variant,
      location: draft.location,
      barcode: draft.barcode,
      receiptText: draft.receiptText,
      remembered: false,
      expiresOn: draft.expiresOn,
      dateKind: draft.dateKind,
      estimated,
      units: draft.units,
      packSize: draft.packSize,
      fromList: context.listedFoodIds?.has(draft.food.id) ?? false,
      undone: false,
    },
    send,
  };
}
