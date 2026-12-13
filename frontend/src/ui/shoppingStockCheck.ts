import {
  avoidDuplicateCommand,
  confirmCommand,
  setMinQuantityCommand,
  shoppingAddCommand,
  shoppingQuantityCommand,
  shoppingRemoveCommand,
  shoppingVariantCommand,
  takeOutCommand,
} from "../data/commands";
import { countedUnits, shortfall } from "../data/optimistic";
import type { Command } from "../data/speis";
import { byExpiry, type FoodChoice, type ShoppingItem, type StockItem } from "./model";

export function matchingStockLots(
  stock: readonly StockItem[],
  foodId: string,
  variant: string | null,
) {
  const match = variant?.toLocaleLowerCase();
  return stock
    .filter(
      (lot) => lot.foodId === foodId && (!match || lot.variant?.toLocaleLowerCase() === match),
    )
    .sort(
      (a, b) =>
        Number(!!b.openedOn) - Number(!!a.openedOn) ||
        byExpiry(a, b) ||
        a.addedOn.localeCompare(b.addedOn),
    );
}

export type ShoppingStockCheck = {
  food: FoodChoice;
  variant: string | null;
  quantity: number;
  lots: StockItem[];
  /** Packs just added by the removal that opened this check. */
  autoAdded?: number;
};

type StockDecision = ShoppingStockCheck & {
  remainingByLotId: Readonly<Record<string, number>>;
  nextMinQuantity: number;
  addToList: boolean;
  otherUnits: number;
  alreadyListed?: Pick<ShoppingItem, "checked" | "units">;
};

export function planShoppingStockCommands({
  food,
  variant,
  quantity,
  lots,
  remainingByLotId,
  nextMinQuantity,
  addToList,
  otherUnits,
  alreadyListed,
  autoAdded = 0,
}: StockDecision): Command[] {
  const commands: Command[] = [];
  const kept: StockItem[] = [];
  let left = otherUnits;
  for (const lot of lots) {
    const remaining = remainingByLotId[lot.id] ?? lot.units;
    const removed = lot.units - remaining;
    if (removed > 0) commands.push(takeOutCommand(lot, "eaten", removed));
    if (remaining > 0) kept.push(lot);
    left += countedUnits(remaining, removed > 0 ? "full" : lot.level);
  }
  const consumed = commands.length > 0;
  commands.push(...kept.map(confirmCommand));
  const changed = nextMinQuantity !== food.minQuantity;
  if (changed) commands.push(setMinQuantityCommand(food.id, nextMinQuantity));

  const canAutoRestock = !alreadyListed?.checked && (consumed || changed || autoAdded > 0);
  const pack = food.packSize ?? 1;
  const existingGenericUnits = alreadyListed?.units ?? 0;
  const needed = canAutoRestock ? shortfall(nextMinQuantity, pack, left) : 0;
  const autoQuantity = Math.max(
    autoAdded,
    existingGenericUnits,
    needed,
    canAutoRestock && consumed ? shortfall(food.minQuantity, pack, left) : 0,
  );
  const generic = { food_id: food.id };
  const separateVariant = variant !== null && existingGenericUnits > 0;
  const genericNeeded = separateVariant ? needed - quantity : needed;
  const keep = addToList ? Math.max(existingGenericUnits, genericNeeded) : existingGenericUnits;
  if (autoQuantity > keep) {
    commands.push(keep ? shoppingQuantityCommand(generic, keep) : shoppingRemoveCommand(generic));
  }
  if (!addToList) {
    commands.push(avoidDuplicateCommand(food.id, variant, quantity));
    return commands;
  }

  if (variant && !existingGenericUnits && keep > 0) {
    commands.push(shoppingVariantCommand({ foodId: food.id, variant: null }, variant));
  }
  const extra = separateVariant ? quantity : quantity - (keep - existingGenericUnits);
  if (extra > 0) commands.push(shoppingAddCommand({ food_id: food.id, variant }, extra));
  return commands;
}
