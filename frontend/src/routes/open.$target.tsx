import { createFileRoute, redirect } from "@tanstack/react-router";
import { lastHousehold, welcomeStep } from "../data/device";
import { meQuery } from "../data/queries";
import { activeHouseholdId, isShortcutTarget } from "../pwa/shortcuts";

type OpenSearch = { shared?: boolean };

export const Route = createFileRoute("/open/$target")({
  ssr: false,
  validateSearch: (search: Record<string, unknown>): OpenSearch => ({
    ...(search.shared === true || search.shared === "true" || search.shared === "1"
      ? { shared: true }
      : {}),
  }),
  beforeLoad: async ({ context, params, search, location }) => {
    const me = await context.queryClient.ensureQueryData(meQuery(context.speis.data));
    if (!me) {
      throw redirect({
        to: "/login",
        search: { redirect: `${location.pathname}${location.searchStr}` },
      });
    }
    const step = welcomeStep(me);
    if (step) throw redirect({ to: "/welcome", search: { step } });
    const householdId = activeHouseholdId(me, lastHousehold());
    if (!isShortcutTarget(params.target)) {
      throw redirect({ to: "/h/$householdId", params: { householdId } });
    }
    switch (params.target) {
      case "add":
        throw redirect({
          to: "/h/$householdId/add",
          params: { householdId },
          search: search.shared ? { shared: true } : {},
        });
      case "shopping":
        throw redirect({ to: "/h/$householdId/shopping", params: { householdId } });
      case "check":
        throw redirect({ to: "/h/$householdId/check", params: { householdId } });
      default: {
        const _exhaustive: never = params.target;
        throw redirect({ to: "/h/$householdId", params: { householdId }, hash: _exhaustive });
      }
    }
  },
});
