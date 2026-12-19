import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/version.json")({
  server: { handlers: { GET: () => Response.json({ id: __BUILD_ID__ }) } },
});
