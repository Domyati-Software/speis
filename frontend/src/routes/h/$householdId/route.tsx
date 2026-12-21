import { createFileRoute, Navigate, Outlet, redirect, useMatches } from "@tanstack/react-router";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { rememberHousehold, welcomeStep } from "../../../data/device";
import {
  householdQuery,
  meQuery,
  useData,
  useMe,
  useStock,
  useWaitingReceipts,
} from "../../../data/queries";
import { applyAppBadge, urgentBadgeCount } from "../../../pwa/badge";
import { keepSignedUp } from "../../../pwa/push";
import { MilestoneCelebration } from "../../../ui/MilestoneCelebration";
import { OfflineBanner } from "../../../ui/OfflineBanner";
import { PendingMarker } from "../../../ui/PendingMarker";
import { useToday } from "../../../ui/parts";

export const Route = createFileRoute("/h/$householdId")({
  ssr: false,
  beforeLoad: async ({ context, params, location }) => {
    const query = meQuery(context.speis.data);
    let me = await context.queryClient.ensureQueryData(query);
    if (me && !me.households.some((h) => h.id === params.householdId)) {
      me = await context.queryClient.fetchQuery({ ...query, staleTime: 0 }).catch(() => me);
    }
    if (!me) throw redirect({ to: "/login", search: { redirect: location.pathname } });
    const step = welcomeStep(me);
    if (step) throw redirect({ to: "/welcome", search: { step } });
    if (!me.households.some((h) => h.id === params.householdId)) {
      throw redirect({ to: "/h/$householdId", params: { householdId: me.mainHouseholdId } });
    }
  },
  loader: ({ context, params }) =>
    context.queryClient.ensureQueryData(
      householdQuery(context.speis, context.queryClient, params.householdId),
    ),
  component: HouseholdLayout,
});

function HouseholdLayout() {
  const { householdId } = Route.useParams();
  const unpacking = useMatches({
    select: (matches) => matches.some(({ routeId }) => routeId === "/h/$householdId/add"),
  });
  const { i18n } = useTranslation();
  const data = useData();
  const me = useMe().data;
  const language = me?.language;
  const stock = useStock(householdId);
  const waiting = useWaitingReceipts(householdId);
  const today = useToday();
  useEffect(() => rememberHousehold(householdId), [householdId]);
  useEffect(() => {
    if (me) void keepSignedUp(data, me.id).catch(() => undefined);
  }, [data, me]);
  useEffect(() => {
    if (language) void i18n.changeLanguage(language);
  }, [language, i18n]);
  useEffect(() => {
    if (!stock.data || waiting.isLoading) return;
    void applyAppBadge(navigator, urgentBadgeCount(stock.data, waiting.data?.length ?? 0, today));
  }, [stock.data, waiting.isLoading, waiting.data?.length, today]);
  if (!me) return null;
  if (!me.households.some((h) => h.id === householdId)) {
    return <Navigate replace to="/h/$householdId" params={{ householdId: me.mainHouseholdId }} />;
  }
  return (
    <div className="speis-app min-h-dvh bg-canvas text-ink">
      {!unpacking && (
        <div className="mx-auto max-w-md">
          <OfflineBanner />
        </div>
      )}
      <Outlet />
      <MilestoneCelebration householdId={householdId} />
      {!unpacking && (
        <div
          className="pointer-events-none fixed inset-x-0 z-40 mx-auto flex max-w-md justify-end px-3"
          style={{ bottom: "calc(var(--toast-offset, 104px) + env(safe-area-inset-bottom))" }}
        >
          <PendingMarker />
        </div>
      )}
    </div>
  );
}
