import type { FoodIconName } from "../ui/foodIcons.gen";
import {
  addDays,
  type DateKind,
  type FoodChoice,
  type IsoDate,
  type Level,
  type LinkKey,
  type Location,
  namedCompactly,
  namedExactly,
  type RememberedLink,
  resolve,
  type ShelfLife,
  type ShoppingItem,
  type StockItem,
  toIsoDate,
} from "../ui/model";
import { MAX_UNITS, normalizeVariant } from "./apply";
import type { Command } from "./speis";

export type AddCommand = Extract<Command, { type: "add" }>;

/** A UUID that also works outside a secure context, where `crypto.randomUUID` is missing. */
export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Now as an ISO timestamp in the phone's own offset, so the server sees the phone's date. */
export function nowIso(date = new Date()): string {
  const pad = (n: number, width = 2) => String(Math.trunc(Math.abs(n))).padStart(width, "0");
  const offset = -date.getTimezoneOffset();
  const sign = offset < 0 ? "-" : "+";
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
  return `${toIsoDate(date)}T${time}${sign}${pad(offset / 60)}:${pad(offset % 60)}`;
}

const stamp = () => ({ id: newId(), occurred_at: nowIso() });

export type StockCheck = Extract<Command, { type: "check_stock" }>;
export type Minimum = { foodId: string; quantity: number };

export function minimumChange(
  command: Command,
  snapshots?: ReadonlyMap<string, { minimum?: Minimum }>,
): Minimum | undefined {
  if (command.type === "undo") return snapshots?.get(command.event_id)?.minimum;
  if (command.type === "set_min_quantity")
    return { foodId: command.food_id, quantity: command.min_quantity };
  if (command.type === "check_stock" && command.minimum)
    return { foodId: command.food_id, quantity: command.minimum.quantity };
}

export type LotEdit = StockCheck["edits"][number];
export type RemovalOutcome = "eaten" | "discarded" | "gone" | { eaten: number };

export function lotEdit(
  item: StockItem,
  remaining: number,
  outcome: RemovalOutcome = "gone",
  options?: { expectedUnits?: number },
): LotEdit {
  const lot = item.key;
  if (!Number.isInteger(remaining) || remaining < 0 || remaining > item.units + MAX_UNITS)
    throw new RangeError("Invalid stock count");
  const guard =
    options?.expectedUnits !== undefined ? { expected_units: options.expectedUnits } : {};
  const removed = item.units - remaining;
  if (removed < 0) return { lot, increase: -removed, ...guard };
  if (!removed) return { lot, ...guard };
  if (typeof outcome === "string") return { lot, [outcome]: removed, ...guard };
  if (!Number.isInteger(outcome.eaten) || outcome.eaten < 1 || outcome.eaten >= removed)
    throw new RangeError("Invalid split");
  return { lot, eaten: outcome.eaten, discarded: removed - outcome.eaten, ...guard };
}

export function checkStockCommand(
  foodId: string,
  edits: LotEdit[],
  purchase?: StockCheck["purchase"],
  minimum?: StockCheck["minimum"],
  afterUndo?: string,
): StockCheck {
  return {
    type: "check_stock",
    ...stamp(),
    food_id: foodId,
    edits,
    purchase,
    minimum,
    ...(afterUndo ? { after_undo: afterUndo } : {}),
  };
}

export function takeOutCommand(
  item: StockItem,
  how: "eaten" | "discarded" | "gone",
  units = 1,
  afterUndo?: string,
): Command {
  // A merged lot can be larger than one use_up, discard or gone event.
  if (units > MAX_UNITS)
    return checkStockCommand(
      item.foodId,
      [lotEdit(item, Math.max(0, item.units - units), how)],
      undefined,
      undefined,
      afterUndo,
    );
  const type = { eaten: "use_up", discarded: "discard", gone: "gone" } as const;
  return {
    type: type[how],
    ...stamp(),
    lot: item.key,
    units,
    ...(afterUndo ? { after_undo: afterUndo } : {}),
  };
}

/** Per-bottle removal commands for a whole-pack lot, chunked to `MAX_UNITS`. */
export function takeOutBottleCommands(
  item: StockItem,
  how: "eaten" | "discarded",
  count: number,
): Command[] {
  const type = how === "eaten" ? "use_up" : "discard";
  const commands: Command[] = [];
  for (let remaining = count; remaining > 0; remaining -= MAX_UNITS) {
    commands.push({
      type,
      ...stamp(),
      lot: item.key,
      units: Math.min(remaining, MAX_UNITS),
      bottle_pack_size: item.packSize,
    });
  }
  return commands;
}

/** The freezer date comes from the food's expected shelf life there, so a replay gives the same lot. */
export function freezeCommand(
  item: StockItem,
  freezer: Location,
  today: IsoDate,
  units?: number,
): Command {
  const days = resolve(item.predictions[freezer.id])?.days;
  return {
    type: "freeze",
    ...stamp(),
    lot: item.key,
    to_location_id: freezer.id,
    expires_on: days === undefined ? null : addDays(today, days),
    ...partOf(item, units),
  };
}

export function openCommand(item: StockItem, today: IsoDate): Command {
  return {
    type: "open",
    ...stamp(),
    lot: item.key,
    opened_expires_on: item.openedDays === null ? null : addDays(today, item.openedDays),
  };
}

export function setLevelCommand(item: StockItem, level: Level): Command {
  return { type: "set_level", ...stamp(), lot: item.key, level };
}

export function setExpiryCommand(
  item: StockItem,
  expiresOn: IsoDate | null,
  dateKind: DateKind,
  { estimated = false, units }: { estimated?: boolean; units?: number } = {},
): Extract<Command, { type: "set_expiry" }> {
  return {
    type: "set_expiry",
    ...stamp(),
    lot: item.key,
    expires_on: expiresOn,
    date_kind: dateKind,
    estimated,
    confirm_date_kind: estimated && item.dateKind !== dateKind,
    ...partOf(item, units),
  };
}

/** The lot left the kitchen and nobody said how: logged as unknown, never as waste. */
export function goneCommand(item: StockItem): Command {
  return takeOutCommand(item, "gone", item.units);
}

/** Re-keys the lot, so it merges with a lot of that variety in the same place and date. */
export function setVariantCommand(item: StockItem, variant: string | null): Command {
  return { type: "set_variant", ...stamp(), lot: item.key, variant: normalizeVariant(variant) };
}

/**
 * The lot is another food, or with `null` not food at all. The server links its code or receipt
 * line to the new food, so the next scan or receipt gets it right.
 */
export function setFoodCommand(item: StockItem, foodId: string | null): Command {
  return { type: "set_food", ...stamp(), lot: item.key, food_id: foodId };
}

/** Speis forgets a code or line, and asks again the next time it sees it. */
export function forgetLinkCommand(link: LinkKey): Command {
  return { type: "forget_link", ...stamp(), source: link.source, key: link.key };
}

/**
 * Speis forgets the dates it learned for a food in one place, and estimates as it did at first. A
 * fixed shelf life stays.
 */
export function forgetShelfLifeCommand({ food, location }: ShelfLife): Command {
  return { type: "forget_shelf_life", ...stamp(), food_id: food.id, location_id: location.id };
}

/** The most days a household can fix a shelf life to: `SetShelfLife.days` on the server. */
export const MAX_FIXED_DAYS = 3650;

/** The food keeps `days` in this place, over any estimate; `null` lets Speis estimate again. */
export function setShelfLifeCommand(
  { food, location }: Pick<ShelfLife, "food" | "location">,
  days: number | null,
): Command {
  return {
    type: "set_shelf_life",
    ...stamp(),
    food_id: food.id,
    location_id: location.id,
    days,
  };
}

/**
 * Links a remembered code or line to the food a member picked, or a line with `null` to not
 * food. Another food starts without the old one's pack size.
 */
export function relinkCommand(
  link: RememberedLink,
  foodId: string | null,
  variant?: string | null,
): Command {
  const nextVariant =
    foodId === null ? null : variant === undefined ? link.variant : normalizeVariant(variant);
  if (link.source === "receipt_line") {
    return {
      type: "link_receipt_text",
      ...stamp(),
      text: link.key,
      food_id: foodId,
      variant: nextVariant,
      picked: true,
    };
  }
  if (foodId === null) return forgetLinkCommand(link);
  const same = foodId === link.food?.id;
  return {
    type: "link_barcode",
    ...stamp(),
    barcode: link.key,
    food_id: foodId,
    variant: nextVariant,
    ...(same && link.packSize !== null ? { pack_size: link.packSize } : {}),
    picked: true,
  };
}

export function confirmCommand(item: StockItem): Command {
  return { type: "confirm", ...stamp(), lot: item.key };
}

export function undoCommand(commandId: string): Command {
  return { type: "undo", ...stamp(), event_id: commandId };
}

export type CreateCategoryCommand = Extract<Command, { type: "create_category" }>;
export type CreateFoodCommand = Extract<Command, { type: "create_food" }>;

export type FoodCreation = { create: CreateFoodCommand; createCategory?: CreateCategoryCommand };

/** Several foods in the same unsaved receipt or recipe can share one new category. */
export function creationCategories(entries: readonly FoodCreation[]): CreateCategoryCommand[] {
  const categories = new Map<string, CreateCategoryCommand>();
  for (const { createCategory } of entries) {
    if (createCategory) categories.set(createCategory.id, createCategory);
  }
  return [...categories.values()];
}

export function creationCommands(...entries: FoodCreation[]): Command[] {
  return [...creationCategories(entries), ...entries.map((entry) => entry.create)];
}

export function normalizeCategoryName(name: string): string {
  return name.trim().replace(/\s+/gu, " ");
}

export function createCategoryCommand(name: string): CreateCategoryCommand {
  return { type: "create_category", ...stamp(), name: normalizeCategoryName(name) };
}

export function createFoodCommand(
  name: string,
  kind: Partial<Pick<CreateFoodCommand, "category" | "location_kind" | "date_kind" | "icon">> = {},
): CreateFoodCommand {
  return {
    type: "create_food",
    ...stamp(),
    name: name.trim(),
    category: "pantry",
    location_kind: "fridge",
    date_kind: "best_before",
    ...kind,
  };
}

export function renameFoodCommand(foodId: string, name: string): Command {
  return { type: "rename_food", ...stamp(), food_id: foodId, name: name.trim() };
}

export function setFoodIconCommand(foodId: string, icon: FoodIconName | null): Command {
  return { type: "set_food_icon", ...stamp(), food_id: foodId, icon };
}

export type DeleteFoodCommand = Extract<Command, { type: "delete_food" }>;

export function deleteFoodCommand(foodId: string, replacementId?: string): DeleteFoodCommand {
  return {
    type: "delete_food",
    ...stamp(),
    food_id: foodId,
    replacement_id: replacementId ?? null,
  };
}

export function setMinQuantityCommand(
  foodId: string,
  minQuantity: number,
): Extract<Command, { type: "set_min_quantity" }> {
  return { type: "set_min_quantity", ...stamp(), food_id: foodId, min_quantity: minQuantity };
}

/** Moving into a freezer from somewhere else freezes, so the lot gets a freezer date. */
export function moveCommand(
  item: StockItem,
  to: Location,
  today: IsoDate,
  units?: number,
): Command {
  if (to.kind === "freezer" && item.location.kind !== "freezer") {
    return freezeCommand(item, to, today, units);
  }
  return { type: "move", ...stamp(), lot: item.key, to_location_id: to.id, ...partOf(item, units) };
}

/** Leaving out `units` moves the whole lot, which keeps the opened unit with it. */
function partOf(item: StockItem, units: number | undefined): { units?: number } {
  return units === undefined || units >= item.units ? {} : { units };
}

export function linkBarcodeCommand(barcode: string, foodId: string): Command {
  return { type: "link_barcode", ...stamp(), barcode, food_id: foodId };
}

/** Counts a custom food by the piece, `packSize` to a pack, or with `null` by its fill level. */
export function setPackSizeCommand(
  foodId: string,
  packSize: number | null,
  variant?: string | null,
  keepMode = false,
): Extract<Command, { type: "set_pack_size" }> {
  return {
    type: "set_pack_size",
    ...stamp(),
    food_id: foodId,
    pack_size: packSize,
    ...(variant ? { variant } : {}),
    ...(keepMode ? { keep_mode: true } : {}),
  };
}

export type ShoppingTarget = { food_id: string; variant?: string | null } | { text: string };

/** Exact names take priority over aliases, then spaced/hyphenated compound matches. Either must identify a single food. */
export function shoppingTarget(
  name: string,
  foods: readonly Pick<FoodChoice, "id" | "names" | "aliases">[],
): ShoppingTarget {
  const text = name.trim();
  const matchers: readonly ((food: Pick<FoodChoice, "names" | "aliases">) => boolean)[] = [
    (food) => namedExactly(food.names, text),
    (food) => namedExactly(food.aliases, text),
    (food) => namedCompactly(food.names, text),
    (food) => namedCompactly(food.aliases, text),
  ];
  for (const match of matchers) {
    const matches = foods.filter(match);
    if (matches.length) {
      return matches.length === 1 && matches[0] ? { food_id: matches[0].id } : { text };
    }
  }
  return { text };
}

export function targetOf(item: ShoppingItem): ShoppingTarget {
  return item.foodId
    ? { food_id: item.foodId, ...(item.variant ? { variant: item.variant } : {}) }
    : { text: item.text ?? item.name };
}

export function shoppingAddCommand(target: ShoppingTarget, quantity = 1): Command {
  const normalized =
    "food_id" in target
      ? { food_id: target.food_id, variant: normalizeVariant(target.variant) }
      : target;
  return { type: "shopping_add", ...stamp(), ...normalized, quantity };
}

export function shoppingCheckCommand(item: ShoppingItem, checked: boolean): Command {
  return { type: "shopping_check", ...stamp(), ...targetOf(item), checked };
}

/** "I'll get it", or with `claimed` false, letting it go again. */
export function shoppingClaimCommand(item: ShoppingItem, claimed: boolean): Command {
  return { type: "shopping_claim", ...stamp(), ...targetOf(item), claimed };
}

export function shoppingQuantityCommand(item: ShoppingItem, quantity: number): Command {
  return { type: "shopping_set_quantity", ...stamp(), ...targetOf(item), quantity };
}

export function shoppingVariantCommand(
  item: Pick<ShoppingItem, "foodId" | "variant">,
  newVariant: string | null,
): Command {
  if (!item.foodId) throw new Error("Only food shopping items can have a variant");
  return {
    type: "shopping_set_variant",
    ...stamp(),
    food_id: item.foodId,
    variant: item.variant,
    new_variant: normalizeVariant(newVariant),
  };
}

export function shoppingRemoveCommand(item: ShoppingItem): Command {
  return { type: "shopping_remove", ...stamp(), ...targetOf(item) };
}
