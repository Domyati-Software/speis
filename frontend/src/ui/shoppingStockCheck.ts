import { checkStockCommand, lotEdit, type RemovalOutcome } from "../data/commands";
import { byExpiry, type FoodChoice, type StockItem } from "./model";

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
};

export function resizeOutcome(outcome: RemovalOutcome, removed: number): RemovalOutcome {
  if (removed === 0) return "gone";
  if (typeof outcome === "string") return outcome;
  if (removed === 1) return "gone";
  return { eaten: Math.min(outcome.eaten, removed - 1) };
}

export type LotDraft = { remaining: number; outcome: RemovalOutcome };
export type ShoppingAction = "buy" | "ranOut" | "spoiled" | "skip";

export function shoppingStockCommand(
  check: ShoppingStockCheck,
  drafts: ReadonlyMap<string, LotDraft>,
  minimum: number,
  action: ShoppingAction,
  visible: number,
) {
  const { food, variant, quantity, lots } = check;
  const edits = lots.flatMap((lot, i) => {
    const draft = drafts.get(lot.id);
    if (!draft && i >= visible) return [];
    if (action === "spoiled") return [lotEdit(lot, 0, "discarded")];
    if (action === "ranOut") return [lotEdit(lot, 0)];
    return [lotEdit(lot, draft?.remaining ?? lot.units, draft?.outcome)];
  });
  const kept = lots.some((lot) => (drafts.get(lot.id)?.remaining ?? lot.units) > 0);
  return checkStockCommand(
    food.id,
    edits,
    {
      variant,
      packs: quantity,
      action: action === "skip" ? (kept ? "skip" : "update") : "buy",
    },
    minimum === food.minQuantity ? undefined : { previous: food.minQuantity, quantity: minimum },
  );
}
