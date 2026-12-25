import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { keys, useData, useSpeis } from "./queries";
import { receive } from "./receive";
import type { ApiBooking, ApiFirstCheck } from "./speis";

/**
 * The caller's check before their next shop in this household. It asks the server on every
 * visit, once this device's stock changes reached it, as the food at home decides whether it is
 * offered.
 */
export function useFirstCheck(householdId: string) {
  const { data, sync } = useSpeis();
  return useQuery({
    queryKey: keys.firstCheck(householdId),
    queryFn: async () => {
      await sync.settled();
      return data.firstCheck(householdId);
    },
    refetchOnMount: "always",
  });
}

/** Books, changes or cancels the caller's check, and keeps the cached check in step. */
export function useChangeFirstCheck(householdId: string) {
  const data = useData();
  const queryClient = useQueryClient();
  return useMemo(() => {
    const key = keys.firstCheck(householdId);
    const save = async (request: Promise<ApiFirstCheck>) => {
      try {
        const check = await request;
        // A read that began before this change would end later and put the old check back.
        await queryClient.cancelQueries({ queryKey: key });
        receive(queryClient, key, check);
        return check;
      } catch (error) {
        // Another member may have booked it first: show theirs.
        void queryClient.invalidateQueries({ queryKey: key });
        throw error;
      }
    };
    return {
      book: (booking: ApiBooking) => save(data.bookFirstCheck(householdId, booking)),
      cancel: () => save(data.cancelFirstCheck(householdId)),
    };
  }, [data, queryClient, householdId]);
}
