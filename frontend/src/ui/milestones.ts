export const ITEM_MILESTONES = [50, 100, 500, 1000] as const;
export type ItemMilestone = (typeof ITEM_MILESTONES)[number];

/** Highest milestone reached for `totalAdded`, or 0 when below the first milestone. */
export function highestMilestone(totalAdded: number): ItemMilestone | 0 {
  let reached: ItemMilestone | 0 = 0;
  for (const milestone of ITEM_MILESTONES) {
    if (totalAdded >= milestone) reached = milestone;
  }
  return reached;
}
