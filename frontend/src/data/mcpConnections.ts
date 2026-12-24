import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { keys, useData } from "./queries";

/** The assistants connected to a household. One connection can reach several households. */
export function useMcpConnections(householdId: string, enabled = true) {
  const data = useData();
  const query = useQuery({
    queryKey: keys.mcpConnections(householdId),
    queryFn: () => data.mcpTokens(householdId),
    enabled,
    refetchOnMount: "always",
  });
  return {
    mcpUrl: query.data?.mcp_url,
    connections: query.data?.tokens ?? [],
    isLoading: query.isLoading,
  };
}

/** Runs a change and reloads the connections of every household it may have touched. */
function useConnectionChange<Input, Output>(mutationFn: (input: Input) => Promise<Output>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["mcpConnections"] }),
  });
}

export function useCreateMcpKey(householdId: string) {
  const data = useData();
  return useConnectionChange(({ name, chosen }: { name: string; chosen: string[] }) => {
    // A server from before `household_ids` connects the household in the path, so name a chosen one.
    const [first = householdId] = chosen;
    return data.createMcpToken(first, name, chosen);
  });
}

export function useSetMcpHouseholds(householdId: string, tokenId: string) {
  const data = useData();
  return useConnectionChange((chosen: string[]) =>
    data.setMcpTokenHouseholds(householdId, tokenId, chosen),
  );
}

export function useRemoveMcpConnection(householdId: string, tokenId: string) {
  const data = useData();
  return useConnectionChange((from: "here" | "everywhere") =>
    from === "here"
      ? data.removeMcpToken(householdId, tokenId)
      : data.disconnectMcpToken(householdId, tokenId),
  );
}
