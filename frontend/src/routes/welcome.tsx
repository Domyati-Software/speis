import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { WELCOME_STEPS, type WelcomeStep } from "../data/device";
import { meQuery, useHousehold, useMe } from "../data/queries";
import type { Language } from "../i18n";
import { currentDevice, homeScreenMode, useInstall } from "../pwa/install";
import type { Me } from "../ui/model";
import { PrimaryButton } from "../ui/parts";
import { CreateOrJoin } from "../welcome/CreateOrJoin";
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
  validateSearch: (search: Record<string, unknown>): { step?: WelcomeStep; lang?: Language } => ({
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
  const { t, i18n } = useTranslation();
  useEffect(() => {
    if (!import.meta.env.DEV || !search.lang) void i18n.changeLanguage(me.language);
  }, [i18n, me.language, search.lang]);
  const mode = homeScreenMode(currentDevice(), useInstall().canPrompt);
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
    notify: true,
  };
  const [start] = useState(() => search.step ?? "intro");
  const { step, next, prev, progress } = welcomePath(start, search.step, offered);
  const [settling, setSettling] = useState(false);
  const settleTimer = useRef<number | null>(null);
  const prevStep = useRef(step);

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

  useEffect(
    () => () => {
      if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
    },
    [],
  );

  const go = (target: WelcomeStep) => {
    lockBriefly();
    void navigate({
      to: "/welcome",
      search: { step: target, ...(search.lang ? { lang: search.lang } : {}) },
    });
  };
  const onBack = prev && (() => go(prev));

  const finish = () => {
    lockBriefly();
    void navigate({ to: "/" });
  };
  const advance = () => (next ? go(next) : finish());

  const content = (() => {
    if (step === "intro") return <Intro me={me} progress={progress} onDone={advance} />;
    if (step === "demo" && practice.kind !== "omitted") {
      return <Practice state={practice} progress={progress} onBack={onBack} onDone={advance} />;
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
