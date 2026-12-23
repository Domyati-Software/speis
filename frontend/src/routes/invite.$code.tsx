import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, redirect, useLocation, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { captureAnalyticsEvent } from "../analytics/posthog";
import { ApiError } from "../data/api";
import { meQuery, useData } from "../data/queries";
import { AccountHint } from "../ui/AccountHint";
import { Icon } from "../ui/Icon";
import { useToast } from "../ui/toast";
import { useSettleNewcomer } from "../welcome/join";

declare module "@tanstack/react-router" {
  interface HistoryState {
    fromHouseholdSetup?: boolean;
  }
}

export const Route = createFileRoute("/invite/$code")({
  ssr: false,
  beforeLoad: async ({ context, params }) => {
    const me = await context.queryClient.ensureQueryData(meQuery(context.speis.data));
    if (!me) throw redirect({ to: "/login", search: { redirect: `/invite/${params.code}` } });
  },
  component: Invite,
});

function Invite() {
  const { t } = useTranslation();
  const { code } = Route.useParams();
  const fromSetup = useLocation({ select: (location) => location.state.fromHouseholdSetup });
  const data = useData();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const settleNewcomer = useSettleNewcomer();
  const preview = useQuery({
    queryKey: ["invite", code],
    queryFn: () => data.previewInvite(code),
    retry: (count, error) => !(error instanceof ApiError && error.status === 404) && count < 2,
  });
  const join = useMutation({
    mutationFn: async (existingId: string | null) =>
      existingId ?? (await data.acceptInvite(code)).id,
    onSuccess: async (householdId, existingId) => {
      await queryClient.fetchQuery({ ...meQuery(data), staleTime: 0 });
      const newcomer = await settleNewcomer(householdId);
      if (fromSetup) {
        captureAnalyticsEvent("onboarding_step_completed", { step: "household" });
      }
      if (newcomer && !fromSetup) {
        await navigate({ to: "/welcome", search: { step: "intro" } });
      } else {
        await navigate({ to: "/h/$householdId", params: { householdId } });
      }
      if (newcomer || !existingId) toast({ message: t("invite.renameHint") });
    },
  });
  const gone = preview.error instanceof ApiError && preview.error.status === 404;

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-5 bg-canvas p-6 text-center">
      <span className="mx-auto flex size-24 items-center justify-center rounded-full bg-brand-soft text-brand-ink">
        <Icon name="home" size={44} />
      </span>
      {gone ? (
        <p className="m-0 text-lg font-semibold">{t("invite.gone")}</p>
      ) : preview.data ? (
        <>
          <div className="flex flex-col gap-1.5">
            <p className="m-0 text-[15px] font-bold text-ink-2">{t("invite.title")}</p>
            <h1 className="m-0 text-[28px] font-extrabold leading-[1.15]">
              {preview.data.household_name}
            </h1>
            <p className="m-0 text-base text-ink-2">
              {preview.data.already_member
                ? t("invite.already")
                : t("invite.body", { name: preview.data.invited_by })}
            </p>
          </div>
          {preview.data.already_member ? (
            <button
              type="button"
              disabled={join.isPending}
              onClick={() => join.mutate(preview.data.household_id)}
              className="pressable min-h-[54px] rounded-2xl bg-brand px-4 text-lg font-extrabold text-white"
            >
              {t("invite.open")}
            </button>
          ) : (
            <button
              type="button"
              disabled={join.isPending}
              onClick={() => join.mutate(null)}
              className="pressable min-h-[54px] rounded-2xl bg-brand px-4 text-lg font-extrabold text-white disabled:opacity-60"
            >
              {join.isPending ? t("invite.joining") : t("invite.join")}
            </button>
          )}
          {join.isError && (
            <p className="m-0 font-semibold text-danger-ink">{t("invite.failed")}</p>
          )}
          {!preview.data.already_member && <AccountHint redirect={`/invite/${code}`} />}
        </>
      ) : preview.isError ? (
        <p className="m-0 text-lg font-semibold">{t("invite.offline")}</p>
      ) : (
        <div className="flex flex-col items-center gap-3" aria-busy="true">
          <span className="h-4 w-24 animate-skeleton rounded bg-chip" />
          <span className="h-8 w-48 animate-skeleton rounded-lg bg-chip" />
        </div>
      )}
      <Link
        to={fromSetup ? "/welcome" : "/"}
        search={fromSetup ? { step: "household" } : {}}
        className="min-h-11 py-2 font-extrabold text-brand-ink"
      >
        {t("invite.home")}
      </Link>
    </main>
  );
}
