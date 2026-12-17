import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useCopy } from "../household/parts";
import { type HomeBrowser, type HomeScreenMode, useInstall } from "../pwa/install";
import { Icon } from "../ui/Icon";
import { PrimaryButton } from "../ui/parts";
import { Heading, Page, type Progress, Quiet } from "./WelcomePage";

function HomeStep({
  n,
  title,
  hint,
  picture,
}: {
  n: number;
  title: string;
  hint: string;
  picture: ReactNode;
}) {
  return (
    <li className="flex items-center gap-3 rounded-[18px] bg-card px-3.5 py-3">
      <span
        aria-hidden="true"
        className="flex size-7 shrink-0 items-center justify-center rounded-full bg-brand-ink text-sm font-extrabold text-canvas"
      >
        {n}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-base font-extrabold leading-tight">{title}</span>
        <span className="mt-0.5 block text-[13px] font-semibold text-ink-2">{hint}</span>
      </span>
      <span
        aria-hidden="true"
        className="flex h-14 w-24 shrink-0 items-center justify-center rounded-xl bg-track text-ink-2"
      >
        {picture}
      </span>
    </li>
  );
}

/**
 * Step 2: put Speis on the Home Screen. An iPhone gets Safari's Share steps, Chrome its own install
 * prompt, an Android browser without one the steps through its menu, and an app's own browser the
 * way out to Safari or Chrome, where the normal steps follow.
 */
export function HomeScreen({
  mode,
  progress,
  onDone,
  onBack,
}: {
  mode: HomeScreenMode;
  progress: Progress;
  onDone: () => void;
  onBack?: () => void;
}) {
  const { t } = useTranslation();
  const { installed, install } = useInstall();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (installed) onDone();
  }, [installed, onDone]);

  const later = <Quiet onClick={onDone}>{t("flows.welcome.home.later")}</Quiet>;

  if (typeof mode === "object") {
    return (
      <OpenInBrowser browser={mode.browser} progress={progress} onBack={onBack} later={later} />
    );
  }

  if (mode === "prompt") {
    const prompt = async () => {
      setBusy(true);
      await install();
      setBusy(false);
    };
    return (
      <Page
        progress={progress}
        onBack={onBack}
        footer={
          <>
            <PrimaryButton icon="down" onClick={() => void prompt()} disabled={busy}>
              {t("flows.welcome.home.install")}
            </PrimaryButton>
            {later}
          </>
        }
      >
        <AppMark />
        <Heading
          title={t("flows.welcome.home.installTitle")}
          body={t("flows.welcome.home.installBody")}
        />
        <ul className="m-0 flex list-none flex-col overflow-hidden rounded-2xl bg-card p-0">
          {(["perkOpen", "perkOffline", "perkReminder"] as const).map((perk) => (
            <li
              key={perk}
              className="flex min-h-14 items-center gap-3 border-divider border-t px-3.5 first:border-t-0"
            >
              <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brand-soft text-brand-ink">
                <Icon name="check" size={18} />
              </span>
              <span className="text-base font-bold">{t(`flows.welcome.home.${perk}`)}</span>
            </li>
          ))}
        </ul>
      </Page>
    );
  }

  const steps = mode === "ios" ? IOS_STEPS : MENU_STEPS;
  return (
    <Page
      progress={progress}
      onBack={onBack}
      footer={
        <>
          <PrimaryButton onClick={onDone}>{t("flows.welcome.home.done")}</PrimaryButton>
          {later}
        </>
      }
    >
      <Heading
        title={t(mode === "ios" ? "flows.welcome.home.title" : "flows.welcome.home.installTitle")}
        body={t(mode === "ios" ? "flows.welcome.home.body" : "flows.welcome.home.menuBody")}
      />
      <ol className="m-0 flex list-none flex-col gap-4 p-0">
        {steps.map((step, i) => (
          <HomeStep
            key={step.title}
            n={i + 1}
            title={t(`flows.welcome.home.${step.title}`)}
            hint={t(`flows.welcome.home.${step.title}Hint`)}
            picture={step.picture}
          />
        ))}
      </ol>
    </Page>
  );
}

/**
 * Sends someone from an app's own browser, such as WhatsApp's, to the browser that can put Speis on
 * the Home Screen. The link to copy is the plain app address: the session stays in this browser.
 */
function OpenInBrowser({
  browser,
  progress,
  onBack,
  later,
}: {
  browser: HomeBrowser;
  progress: Progress;
  onBack?: () => void;
  later: ReactNode;
}) {
  const { t } = useTranslation();
  const copy = useCopy();
  const text = (key: OpenInText) => t(`flows.welcome.home.openIn.${browser}.${key}`);
  return (
    <Page
      progress={progress}
      onBack={onBack}
      footer={
        <>
          <PrimaryButton
            icon="copy"
            onClick={() => void copy(new URL("/", window.location.href).href, text("copied"))}
          >
            {t("flows.welcome.home.openIn.copyLink")}
          </PrimaryButton>
          {later}
        </>
      }
    >
      <Heading title={text("title")} body={text("body")} />
      <ol className="m-0 flex list-none flex-col gap-4 p-0">
        <HomeStep
          n={1}
          title={text("menu")}
          hint={text("menuHint")}
          picture={<MenuButton glyph={browser === "safari" ? "⋯" : "⋮"} />}
        />
        <HomeStep
          n={2}
          title={text("choose")}
          hint={text("chooseHint")}
          picture={<MenuRow icon="globe" />}
        />
      </ol>
    </Page>
  );
}

function MenuButton({ glyph }: { glyph: "⋮" | "⋯" }) {
  return (
    <span className="flex w-full items-center justify-end gap-2 px-2">
      <span className="h-2 flex-1 rounded bg-line" />
      <span
        className={`flex h-[34px] items-center justify-center rounded-[10px] bg-card text-xl font-extrabold leading-none text-[#1b6fe0] shadow-[0_0_0_2px_#1b6fe0] ${glyph === "⋮" ? "w-6" : "w-9"}`}
      >
        {glyph}
      </span>
    </span>
  );
}

function MenuRow({ icon }: { icon: "plus" | "down" | "globe" }) {
  return (
    <span className="flex w-full flex-col gap-1 px-1.5">
      <span className="h-2 rounded bg-line" />
      <span className="flex h-6 items-center gap-1.5 rounded-[7px] bg-card px-1.5 text-ink shadow-[0_0_0_2px_#1b6fe0]">
        {icon !== "plus" && <Icon name={icon} size={14} />}
        <span className={`h-1.5 rounded-sm bg-ink-2 ${icon === "plus" ? "w-11" : "w-10"}`} />
        {icon === "plus" && <Icon name="plus" size={14} className="ml-auto" />}
      </span>
      <span className="h-2 rounded bg-line" />
    </span>
  );
}

type OpenInText = "title" | "body" | "menu" | "menuHint" | "choose" | "chooseHint" | "copied";

type HomeStepText = "share" | "add" | "open" | "menu" | "choose" | "openApp";

const IOS_STEPS: readonly { title: HomeStepText; picture: ReactNode }[] = [
  {
    title: "share",
    picture: (
      <span className="flex w-full items-center justify-around px-1.5">
        <Icon name="back" size={16} />
        <span className="flex size-[34px] items-center justify-center rounded-[10px] bg-card text-[#1b6fe0] shadow-[0_0_0_2px_#1b6fe0]">
          <Icon name="share" size={20} />
        </span>
        <Icon name="copy" size={16} />
      </span>
    ),
  },
  { title: "add", picture: <MenuRow icon="plus" /> },
  { title: "open", picture: <AppIcon /> },
];

const MENU_STEPS: readonly { title: HomeStepText; picture: ReactNode }[] = [
  { title: "menu", picture: <MenuButton glyph="⋮" /> },
  { title: "choose", picture: <MenuRow icon="down" /> },
  { title: "openApp", picture: <AppIcon /> },
];

function AppIcon() {
  return (
    <span className="flex flex-col items-center gap-[3px]">
      <span className="flex size-10 items-center justify-center rounded-xl bg-brand text-white shadow-[0_3px_8px_rgba(31,77,54,.3)]">
        <Icon name="leaf" size={22} />
      </span>
      <span className="text-[10px] font-bold text-ink-3">Speis</span>
    </span>
  );
}

function AppMark() {
  return (
    <span
      aria-hidden="true"
      className="flex size-[88px] items-center justify-center rounded-[26px] bg-brand text-white shadow-[0_6px_16px_rgba(31,77,54,.3)]"
    >
      <Icon name="leaf" size={46} />
    </span>
  );
}
