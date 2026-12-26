import type { Incomplete, Missing } from "../ui/model";
import { type ReceiptRow, unitsToAdd } from "./receipt";

/** What the receipt prints and what of it was read. A figure that is not known is null. */
export type ReceiptSums = {
  readCents: number | null;
  totalCents: number | null;
  /** What is still missing, null once the member added it. */
  missing: Missing | null;
  priceNote?: Incomplete["priceNote"];
  /** The packs added by hand. */
  byHand: number;
};

/** Items added by hand have no price, so the first one settles a missing amount. */
function stillMissing(missing: Missing, byHand: number): Missing | null {
  if (byHand === 0) return missing;
  if (missing.type === "amount_missing" || byHand >= missing.count) return null;
  return { ...missing, count: missing.count - byHand };
}

/**
 * What was read of a receipt that Speis read incompletely. The amount read is the printed total
 * less what it is short, so discounts and deposits, which are no rows, count too.
 */
export function receiptSums(
  rows: readonly ReceiptRow[],
  { missing, totalCents, priceNote }: Omit<Incomplete, "photos">,
): ReceiptSums {
  const byHand = unitsToAdd(rows.filter((row) => row.manual));
  const read =
    missing?.type === "amount_missing" && totalCents !== null ? totalCents - missing.cents : null;
  return {
    readCents: read !== null && read >= 0 ? read : null,
    totalCents,
    missing: missing && stillMissing(missing, byHand),
    priceNote,
    byHand,
  };
}

/** What the line cost, null when no price was read. */
export function linePrice({ linePriceCents, unitPriceCents, offered }: ReceiptRow): number | null {
  if (linePriceCents !== undefined) return linePriceCents;
  return unitPriceCents == null ? null : unitPriceCents * offered.units;
}
