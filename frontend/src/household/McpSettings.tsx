import { useState } from "react";
import { useMcpConnections } from "../data/mcpConnections";
import type { ApiMcpTokenCreated } from "../data/speis";
import { AssistantGuides } from "./AssistantGuides";
import { AssistantKey } from "./AssistantKey";
import { ConnectedAssistants } from "./ConnectedAssistants";

/** Connect this household to Claude, ChatGPT or another AI assistant. */
export function McpSettings({ householdId }: { householdId: string }) {
  const { mcpUrl, connections } = useMcpConnections(householdId);
  const [created, setCreated] = useState<ApiMcpTokenCreated | null>(null);

  const fallbackUrl =
    typeof window !== "undefined" ? `${window.location.origin}/api/mcp` : "/api/mcp";

  return (
    <section className="flex flex-col gap-3">
      <AssistantGuides endpointUrl={mcpUrl ?? fallbackUrl} />
      <div className="overflow-hidden rounded-2xl border border-line bg-card">
        <ConnectedAssistants
          householdId={householdId}
          connections={connections}
          onDisconnected={(id) => setCreated((key) => (key?.id === id ? null : key))}
        />
        <AssistantKey householdId={householdId} created={created} onCreated={setCreated} />
      </div>
    </section>
  );
}
