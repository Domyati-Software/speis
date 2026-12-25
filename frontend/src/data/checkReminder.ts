import { useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { toMe } from "./map";
import { useData } from "./queries";
import type { ApiMe } from "./speis";
import { receiveProfile } from "./sync";

/**
 * Asks for the caller's one fridge check reminder in this household, or takes it back, and keeps
 * the cached account in step. Only the reminder's time is taken from the answer, as other
 * settings may be saving at the same moment.
 */
export function useChangeCheckReminder(householdId: string) {
  const data = useData();
  const client = useQueryClient();
  return useMemo(() => {
    const save = async (request: Promise<ApiMe>) => {
      const me = toMe(await request);
      const saved = me.households.find((h) => h.id === householdId);
      receiveProfile(client, me, (current) => ({
        ...current,
        households: current.households.map((h) =>
          h.id === householdId && saved ? { ...h, checkRemindAt: saved.checkRemindAt } : h,
        ),
      }));
    };
    return {
      at: (at: Date) => save(data.bookCheckReminder(householdId, { at: at.toISOString() })),
      withNextReminder: () => save(data.bookCheckReminder(householdId, { next_reminder: true })),
      cancel: () => save(data.cancelCheckReminder(householdId)),
    };
  }, [data, client, householdId]);
}
