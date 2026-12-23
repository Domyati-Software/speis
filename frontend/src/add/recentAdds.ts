import type { Receipt } from "../ui/model";

export type RecentMatch = { units: number; full: boolean; at: string; by: string };

/** Spend each recent addition once in receipt order, leaving cached server data intact. */
export function recentAllocator(adds: Receipt["recentAdds"]) {
  const available = (adds ?? []).map((add) => ({ ...add }));
  return (foodId: string, variant: string | null, units: number) => {
    let remaining = units;
    let first: NonNullable<Receipt["recentAdds"]>[number] | undefined;
    for (const add of available) {
      if (!remaining) break;
      if (!add.units || add.food_id !== foodId || add.variant !== variant) continue;
      first ??= add;
      const used = Math.min(remaining, add.units);
      remaining -= used;
      add.units -= used;
    }
    const recent = first && {
      units: units - remaining,
      full: remaining === 0,
      at: first.added_at,
      by: first.added_by,
    };
    // Keep the original quantity on a full match so rechecking restores it.
    return { quantity: remaining || units, checked: remaining > 0, recent };
  };
}
