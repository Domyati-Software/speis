import { createFileRoute, redirect } from "@tanstack/react-router";
import { lastHousehold, welcomeStep } from "../data/device";
import { meQuery } from "../data/queries";
import { type ShareSearch, shareSearch } from "../pwa/sharedReceipt";
import { activeHouseholdId, isShortcutTarget, type ShortcutTarget } from "../pwa/shortcuts";
import { HouseholdUnreachable } from "../welcome/HouseholdUnreachable";

function shortcutRedirect(target: ShortcutTarget, householdId: string, search: ShareSearch) {
  switch (target) {
    case "add":
      return redirect({
        to: "/h/$householdId/add",
        params: { householdId },
        search,
      });
    case "shopping":
      return redirect({ to: "/h/$householdId/shopping", params: { householdId } });
    case "check":
      return redirect({ to: "/h/$householdId/check", params: { householdId } });
  }
}

export const Route = createFileRoute("/open/$target")({
  ssr: false,
  validateSearch: shareSearch,
  beforeLoad: async ({ context, params, search, location }) => {
    const me = await context.queryClient.ensureQueryData(meQuery(context.speis.data));
    if (!me) {
      throw redirect({
        to: "/login",
        search: { redirect: `${location.pathname}${location.searchStr}` },
      });
    }
    const step = welcomeStep(me);
    if (step) throw redirect({ to: "/welcome", search: { step, ...search } });
    const householdId = activeHouseholdId(me, lastHousehold());
    if (!isShortcutTarget(params.target)) {
      throw redirect({ to: "/h/$householdId", params: { householdId } });
    }
    throw shortcutRedirect(params.target, householdId, search);
  },
  errorComponent: HouseholdUnreachable,
});
