import type { Me } from "../ui/model";

export const SHORTCUT_TARGETS = ["add", "shopping", "check"] as const;
export type ShortcutTarget = (typeof SHORTCUT_TARGETS)[number];

export function isShortcutTarget(value: string): value is ShortcutTarget {
  return SHORTCUT_TARGETS.some((target) => target === value);
}

/** The household to open by default: the last one used on this device if still a member, else main. */
export function activeHouseholdId(
  me: Pick<Me, "mainHouseholdId" | "households">,
  last: string | null,
): string {
  return last && me.households.some((h) => h.id === last) ? last : me.mainHouseholdId;
}
