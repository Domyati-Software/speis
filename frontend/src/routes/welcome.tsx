import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { WELCOME_STEPS, type WelcomeStep } from "../data/device";
import { meQuery, useFoods, useHousehold, useMe } from "../data/queries";
import type { Language } from "../i18n";
import { currentDevice, homeScreenMode, useInstall } from "../pwa/install";
import type { Me } from "../ui/model";
import { useLanguage } from "../ui/parts";
import { CreateOrJoin } from "../welcome/CreateOrJoin";
import { Demo } from "../welcome/Demo";
import { demoReceipt } from "../welcome/demoReceipt";
import { HomeScreen } from "../welcome/HomeScreen";
import { Intro } from "../welcome/Intro";
import { InviteStep } from "../welcome/InviteStep";
import { Reminder } from "../welcome/Reminder";
import { type OfferedSteps, welcomePath } from "../welcome/steps";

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
  const language = useLanguage();
  const mode = homeScreenMode(currentDevice(), useInstall().canPrompt);
  const household = useHousehold(me.mainHouseholdId).data;
  const foods = useFoods(me.mainHouseholdId).data;
  // Undefined while the foods load, null when the catalog lacks a food the demo needs.
  const sample = foods && demoReceipt(foods, language);
  // Keep the last step active while saving the household switches the account to onboarded.
  const needsHousehold = !me.onboarded || search.step === "household";
  const offered: OfferedSteps = {
    intro: true,
    demo: sample !== null,
    household: needsHousehold,
    home: mode !== "skip",
    notify: true,
  };
  const [start] = useState(() => search.step ?? "intro");
  const { step, next, prev, progress } = welcomePath(start, search.step, offered);
  const go = (target: WelcomeStep) =>
    void navigate({
      to: "/welcome",
      search: { step: target, ...(search.lang ? { lang: search.lang } : {}) },
    });
  const onBack = prev && (() => go(prev));

  const finish = () => void navigate({ to: "/" });
  const advance = () => (next ? go(next) : finish());

  if (step === "intro") return <Intro me={me} progress={progress} onDone={advance} />;
  if (!household) return null;
  if (step === "demo") {
    return (
      <Demo
        householdId={me.mainHouseholdId}
        sample={sample ?? undefined}
        locations={household.locations}
        progress={progress}
        onDone={advance}
        onBack={onBack}
      />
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
}
