import { createFileRoute, redirect } from "@tanstack/react-router";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { lastHousehold, welcomeStep } from "../data/device";
import { meQuery } from "../data/queries";
import { type ShareSearch, shareSearch } from "../pwa/sharedReceipt";
import { activeHouseholdId, isShortcutTarget, type ShortcutTarget } from "../pwa/shortcuts";
import { PrimaryButton } from "../ui/parts";
import { House } from "../welcome/House";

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
  errorComponent: AccountUnreachable,
});

const reload = () => window.location.reload();

/** The server did not say who is signed in and this device has no copy, for example offline after
 * more than a week away. Only a new load asks again, because the session opens once per page. */
function AccountUnreachable() {
  const { t } = useTranslation();
  useEffect(() => {
    window.addEventListener("online", reload);
    return () => window.removeEventListener("online", reload);
  }, []);
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-5 bg-canvas p-6 text-center text-ink">
      <div className="surface-feature px-3 py-6">
        <House />
      </div>
      <p role="alert" className="m-0 text-lg font-semibold">
        {t("flows.welcome.loadFailed")}
      </p>
      <PrimaryButton onClick={reload}>{t("flows.welcome.retry")}</PrimaryButton>
    </main>
  );
}
