import { createFileRoute, Navigate, redirect, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { captureAnalyticsEvent } from "../analytics/posthog";
import { rememberDeviceWelcomed, WELCOME_STEPS, type WelcomeStep } from "../data/device";
import { meQuery, useHousehold, useMe } from "../data/queries";
import type { Language } from "../i18n";
import { currentDevice, homeScreenMode, isIosDevice, useInstall } from "../pwa/install";
import { type ShareSearch, shareSearch } from "../pwa/sharedReceipt";
import type { Me } from "../ui/model";
import { PrimaryButton } from "../ui/parts";
import { CreateOrJoin } from "../welcome/CreateOrJoin";
import type { PracticeOutcome } from "../welcome/Demo";
import { HomeScreen } from "../welcome/HomeScreen";
import { Intro } from "../welcome/Intro";
import { InviteStep } from "../welcome/InviteStep";
import { Practice, usePractice } from "../welcome/Practice";
import { Reminder } from "../welcome/Reminder";
import { type OfferedSteps, welcomePath } from "../welcome/steps";
import { Page, STEP_SETTLE_MS, WelcomeSettlingContext } from "../welcome/WelcomePage";

const STEPS: readonly WelcomeStep[] = WELCOME_STEPS;

export const Route = createFileRoute("/welcome")({
  ssr: false,
  validateSearch: (
    search: Record<string, unknown>,
  ): ShareSearch & { step?: WelcomeStep; lang?: Language } => ({
    ...shareSearch(search),
    ...(STEPS.includes(search.step as WelcomeStep) ? { step: search.step as WelcomeStep } : {}),
    ...(search.lang === "de" || search.lang === "en" ? { lang: search.lang } : {}),
  }),
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery(context.speis.data));
    if (!me) throw redirect({ to: "/login" });
  },
  component: Welcome,
});

function Welcome() {
  const me = useMe().data;
  return me ? <WelcomeSteps me={me} /> : null;
}

function WelcomeSteps({ me }: { me: Me }) {
  const navigate = useNavigate();
  const search = Route.useSearch();
  const { t } = useTranslation();
  const device = currentDevice();
  const mode = homeScreenMode(device, useInstall().canPrompt);
  const householdQuery = useHousehold(me.mainHouseholdId);
  const { data: household, isFetching, refetch } = householdQuery;
  const practice = usePractice(me.mainHouseholdId, householdQuery);
  // Keep the last step active while saving the household switches the account to onboarded.
  const needsHousehold = !me.onboarded || search.step === "household";
  const offered: OfferedSteps = {
    intro: true,
    demo: practice.kind !== "omitted",
    household: needsHousehold,
    home: mode !== "skip",
    // An iPhone's Home Screen app was installed for its reminders, so it asks right away.
    // Everyone else gets Home's reminder card once there is food with a date.
    notify: isIosDevice(device) && device.standalone,
  };
  const [start] = useState(() => search.step ?? "intro");
  const path = welcomePath(start, search.step, offered);
  const step = path?.step;
  const [settling, setSettling] = useState(false);
  const settleTimer = useRef<number | null>(null);
  const prevStep = useRef(step);
  const lastViewedStep = useRef<WelcomeStep | null>(null);

  const lockBriefly = useCallback(() => {
    if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
    setSettling(true);
    settleTimer.current = window.setTimeout(() => {
      settleTimer.current = null;
      setSettling(false);
    }, STEP_SETTLE_MS);
  }, []);

  useEffect(() => {
    if (prevStep.current !== step) {
      prevStep.current = step;
      lockBriefly();
    }
  }, [step, lockBriefly]);

  useEffect(() => {
    if (!step || lastViewedStep.current === step) return;
    lastViewedStep.current = step;
    captureAnalyticsEvent("onboarding_step_viewed", { step }, me.id);
  }, [step, me.id]);

  useEffect(
    () => () => {
      if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
    },
    [],
  );

  const destination = search.shared
    ? { to: "/open/$target" as const, params: { target: "add" }, search: shareSearch(search) }
    : { to: "/h/$householdId" as const, params: { householdId: me.mainHouseholdId } };
  if (!path) return <Navigate {...destination} replace />;
  const { next, prev, progress } = path;

  const go = (target: WelcomeStep) => {
    lockBriefly();
    void navigate({
      to: "/welcome",
      search: { ...search, step: target },
    });
  };
  const onBack = prev && (() => go(prev));

  const finish = () => {
    lockBriefly();
    void navigate({ ...destination, replace: true });
  };
  const complete = (outcome?: PracticeOutcome) => {
    // Past the Home Screen or reminder step, this browser has its device steps behind it, even
    // when setup then leaves through an invite.
    if (step === "home" || step === "notify") rememberDeviceWelcomed();
    captureAnalyticsEvent(
      "onboarding_step_completed",
      { step, ...(outcome && { outcome }) },
      me.id,
    );
    if (next) go(next);
    else finish();
  };
  const advance = () => complete();

  const content = (() => {
    if (step === "intro") return <Intro me={me} progress={progress} onDone={advance} />;
    if (step === "demo" && practice.kind !== "omitted") {
      return <Practice state={practice} progress={progress} onBack={onBack} onDone={complete} />;
    }
    if (!household) {
      return (
        <Page progress={progress} onBack={onBack}>
          <p role="status" className="my-auto text-center font-bold">
            {t(isFetching ? "flows.welcome.loading" : "flows.welcome.loadFailed")}
          </p>
          {!isFetching && (
            <PrimaryButton onClick={() => void refetch()}>{t("flows.welcome.retry")}</PrimaryButton>
          )}
        </Page>
      );
    }
    if (step === "household") {
      if (me.onboarded) {
        return <InviteStep householdId={me.mainHouseholdId} progress={progress} onDone={finish} />;
      }
      return (
        <CreateOrJoin
          me={me}
          progress={progress}
          onBack={onBack}
          onDone={() => {
            captureAnalyticsEvent("onboarding_step_completed", { step: "household" }, me.id);
            if (household.members.length !== 1) finish();
          }}
        />
      );
    }
    if (step === "home") {
      return <HomeScreen mode={mode} progress={progress} onDone={advance} onBack={onBack} />;
    }
    return <Reminder me={me} progress={progress} onDone={advance} onBack={onBack} />;
  })();

  return (
    <WelcomeSettlingContext.Provider value={settling}>{content}</WelcomeSettlingContext.Provider>
  );
}
