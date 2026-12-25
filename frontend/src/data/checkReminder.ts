import { useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import type { Me } from "../ui/model";
import { toMe } from "./map";
import { keys, useData } from "./queries";
import { receive } from "./receive";
import type { ApiMe } from "./speis";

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
      if (!saved) return;
      receive<Me | null>(client, keys.me, (current) =>
        current && current.id === me.id
          ? {
              ...current,
              households: current.households.map((h) =>
                h.id === householdId ? { ...h, checkRemindAt: saved.checkRemindAt } : h,
              ),
            }
          : current,
      );
    };
    return {
      at: (at: Date) => save(data.bookCheckReminder(householdId, { at: at.toISOString() })),
      withNextReminder: () => save(data.bookCheckReminder(householdId, { next_reminder: true })),
      cancel: () => save(data.cancelCheckReminder(householdId)),
    };
  }, [data, client, householdId]);
}
