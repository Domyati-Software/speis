import type { HouseholdRef } from "../ui/model";

export type AccountDeletionPlan = {
  deletedHouseholds: HouseholdRef[];
  transferredHouseholds: HouseholdRef[];
  keptHouseholds: HouseholdRef[];
};

export function planAccountDeletion(households: readonly HouseholdRef[]): AccountDeletionPlan {
  const deletedHouseholds: HouseholdRef[] = [];
  const transferredHouseholds: HouseholdRef[] = [];
  const keptHouseholds: HouseholdRef[] = [];

  for (const household of households) {
    if (household.members <= 1) {
      deletedHouseholds.push(household);
    } else if (household.role === "owner" && household.owners <= 1) {
      transferredHouseholds.push(household);
    } else {
      keptHouseholds.push(household);
    }
  }

  return { deletedHouseholds, transferredHouseholds, keptHouseholds };
}
