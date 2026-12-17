import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { keys, useUpdateMe } from "../data/queries";
import type { Me } from "../ui/model";

/**
 * After someone new joins a household: it becomes their main household, and the empty one that came
 * with their account goes away. Returns false for someone who was already onboarded.
 */
export function useSettleNewcomer() {
  const queryClient = useQueryClient();
  const updateMe = useUpdateMe();
  return useCallback(
    async (joinedId: string): Promise<boolean> => {
      const me = queryClient.getQueryData<Me | null>(keys.me);
      if (!me || me.onboarded) return false;
      const updated = await updateMe({
        main_household_id: joinedId,
        discard_starter_id: me.mainHouseholdId,
        onboarded: true,
      });
      if (!updated.households.some((h) => h.id === me.mainHouseholdId)) {
        queryClient.removeQueries({ queryKey: keys.household(me.mainHouseholdId) });
      }
      return true;
    },
    [queryClient, updateMe],
  );
}
