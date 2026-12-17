import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { WELCOME_STEPS, type WelcomeStep } from "../data/device";
import { meQuery, useHousehold, useMe } from "../data/queries";
import type { Language } from "../i18n";
import { currentDevice, homeScreenMode, useInstall } from "../pwa/install";
import type { Me } from "../ui/model";
import { CreateOrJoin } from "../welcome/CreateOrJoin";
import { Demo } from "../welcome/Demo";
import { HomeScreen } from "../welcome/HomeScreen";
import { InviteStep } from "../welcome/InviteStep";
import { Reminder } from "../welcome/Reminder";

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

/**
 * The first minutes: name or join a household, fix a sample receipt to see how Speis learns, invite
 * the others at home, put Speis on the Home Screen, and pick when the daily reminder arrives.
 * Someone who joined through an invite link starts at the second step.
 */
function Welcome() {
  const me = useMe().data;
  return me ? <WelcomeSteps me={me} /> : null;
}

function WelcomeSteps({ me }: { me: Me }) {
  const navigate = useNavigate();
  const search = Route.useSearch();
  const mode = homeScreenMode(currentDevice(), useInstall().canPrompt);
  const household = useHousehold(me.mainHouseholdId);
  // Only someone alone in their household is asked to invite: whoever joined already shares one.
  const alone = household.data?.members.length === 1;
  const offered = (step: WelcomeStep) =>
    (step !== "home" || mode !== "skip") && (step !== "invite" || alone);
  const [from] = useState(() => STEPS.indexOf(search.step ?? "household"));
  const fallback = STEPS.slice(from).find(offered) ?? "notify";
  const step = search.step && offered(search.step) ? search.step : fallback;
  const steps = STEPS.slice(from).filter((s) => s === step || offered(s));
  const index = Math.max(0, steps.indexOf(step));
  const go = (target: WelcomeStep) =>
    void navigate({
      to: "/welcome",
      search: { step: target, ...(search.lang ? { lang: search.lang } : {}) },
    });
  const next = () => go(steps[index + 1] ?? "notify");
  const prev = index > 0 ? () => go(steps[index - 1] ?? fallback) : undefined;
  const progress = { step: index + 1, of: steps.length };

  if (household.isPending) return null;
  if (step === "household") return <CreateOrJoin me={me} progress={progress} onDone={next} />;
  if (step === "demo") {
    return (
      <Demo householdId={me.mainHouseholdId} progress={progress} onDone={next} onBack={prev} />
    );
  }
  if (step === "invite") {
    return (
      <InviteStep
        householdId={me.mainHouseholdId}
        progress={progress}
        onDone={next}
        onBack={prev}
      />
    );
  }
  if (step === "home") {
    return <HomeScreen mode={mode} progress={progress} onDone={next} onBack={prev} />;
  }
  return (
    <Reminder me={me} progress={progress} onDone={() => void navigate({ to: "/" })} onBack={prev} />
  );
}
