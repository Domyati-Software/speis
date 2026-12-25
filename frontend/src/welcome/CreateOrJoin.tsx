import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useUpdateMe } from "../data/queries";
import { JoinWithCode } from "../household/JoinWithCode";
import { AccountHint } from "../ui/AccountHint";
import { HomeIconBadge, HomeIconPicker } from "../ui/HomeIcon";
import { DEFAULT_HOME_ICON, type HomeIcon, type Me } from "../ui/model";
import { FoodIcon, PrimaryButton } from "../ui/parts";
import { House } from "./House";
import { householdName } from "./householdName";
import { Heading, Page, type Progress } from "./WelcomePage";

import "./HouseholdScene.css";

function HouseholdScene({ name, icon }: { name: string; icon: HomeIcon }) {
  return (
    <div
      aria-hidden="true"
      className="household-scene flex flex-col items-center overflow-hidden surface-feature px-3"
    >
      <div className="relative aspect-[13/5] h-[70%]">
        <House />
        {(["apple", "bread-loaf", "milk"] as const).map((foodIcon) => (
          <span
            key={foodIcon}
            className="household-grocery absolute flex aspect-square w-[17%] items-center justify-center rounded-full bg-[#fff9e9] shadow-sm"
          >
            <FoodIcon name={foodIcon} />
          </span>
        ))}
      </div>
      <span className="inline-flex max-w-full items-center gap-2 rounded-full bg-card py-1 pr-3.5 pl-1.5 text-sm font-extrabold leading-tight">
        <HomeIconBadge icon={icon} size="sm" active />
        <span className="truncate">{name}</span>
      </span>
    </div>
  );
}

/** Use the household that came with the account, or join someone else's with a code. */
export function CreateOrJoin({
  me,
  progress,
  onDone,
  onBack,
}: {
  me: Me;
  progress: Progress;
  onDone: () => void;
  onBack?: () => void;
}) {
  const { t } = useTranslation();
  const updateMe = useUpdateMe();
  const main = me.households.find((home) => home.isMain);
  const starterName = main?.canPersonalize ? householdName(me.name, t) : undefined;
  const [icon, setIcon] = useState<HomeIcon>(main?.icon ?? DEFAULT_HOME_ICON);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const create = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await updateMe({
        onboarded: true,
        starter_household_name: starterName,
        starter_household_icon: icon !== (main?.icon ?? DEFAULT_HOME_ICON) ? icon : undefined,
      });
      onDone();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page progress={progress} onBack={onBack}>
      <HouseholdScene
        name={starterName ?? main?.name ?? t("flows.welcome.defaultName")}
        icon={icon}
      />
      <Heading title={t("flows.welcome.householdTitle")} body={t("flows.welcome.householdBody")} />
      <section className="flex flex-col gap-2">
        <span className="mx-1 text-note font-extrabold uppercase tracking-[0.04em] text-ink-3">
          {t("household.pickIcon")}
        </span>
        <HomeIconPicker value={icon} onChange={setIcon} disabled={busy} compact />
      </section>
      <PrimaryButton onClick={create} disabled={busy}>
        {t("flows.welcome.create")}
      </PrimaryButton>
      {failed && (
        <p role="alert" className="m-0 rounded-xl bg-card p-3 font-semibold text-danger-ink">
          {t("flows.welcome.failed")}
        </p>
      )}
      <div
        aria-hidden="true"
        className="flex items-center gap-3 text-note font-extrabold text-ink-2"
      >
        <span className="h-px flex-1 bg-line" />
        {t("flows.welcome.or")}
        <span className="h-px flex-1 bg-line" />
      </div>
      <JoinWithCode duringSetup disabled={busy} />
      <AccountHint />
    </Page>
  );
}
