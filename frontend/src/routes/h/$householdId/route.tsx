import { createFileRoute, Navigate, Outlet, redirect, useMatch } from "@tanstack/react-router";
import { useEffect } from "react";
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
import { useToday } from "../../../ui/parts";
import { SyncStatus } from "../../../ui/SyncStatus";
import { HouseholdUnreachable } from "../../../welcome/HouseholdUnreachable";

export const Route = createFileRoute("/h/$householdId")({
  ssr: false,
  beforeLoad: async ({ context, params, location }) => {
    const query = meQuery(context.speis.data);
    let me = await context.queryClient.ensureQueryData(query);
    if (me && !me.households.some((h) => h.id === params.householdId)) {
      me = await context.queryClient.fetchQuery({ ...query, staleTime: 0 }).catch(() => me);
    }
    // The search keeps a push's deep link, such as the check's ?nudge=, through signing in.
    if (!me) {
      throw redirect({
        to: "/login",
        search: { redirect: `${location.pathname}${location.searchStr}` },
      });
    }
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
  errorComponent: HouseholdUnreachable,
});

function HouseholdLayout() {
  const { householdId } = Route.useParams();
  const unpacking = useMatch({
    from: "/h/$householdId/add",
    shouldThrow: false,
    select: () => true,
  });
  const data = useData();
  const me = useMe().data;
  const stock = useStock(householdId);
  const waiting = useWaitingReceipts(householdId);
  const today = useToday();
  useEffect(() => rememberHousehold(householdId), [householdId]);
  useEffect(() => {
    if (me) void keepSignedUp(data, me.id).catch(() => undefined);
  }, [data, me]);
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
      {!unpacking && <SyncStatus />}
      <Outlet />
      <MilestoneCelebration householdId={householdId} />
    </div>
  );
}
