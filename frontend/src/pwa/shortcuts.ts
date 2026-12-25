const OPEN_TARGETS = ["home", "add", "shopping", "check"] as const;
export type OpenTarget = (typeof OPEN_TARGETS)[number];

/** What `/open/…` opens. An address it does not know opens the household. */
export function openTarget(value: string): OpenTarget {
  return OPEN_TARGETS.find((target) => target === value) ?? "home";
}

/** The household to open by default: the last one used on this device if still a member, else main. */
export function activeHouseholdId(
  me: { mainHouseholdId: string; households: readonly { id: string }[] },
  last: string | null,
): string {
  return last && me.households.some((h) => h.id === last) ? last : me.mainHouseholdId;
}
