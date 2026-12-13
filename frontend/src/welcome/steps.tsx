import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { PHOTO_STORES, RECEIPT_STORES, ReceiptStores, type Store } from "../add/ReceiptStores";
import { ApiError } from "../data/api";
import { rememberDeviceWelcomed, type TourStep } from "../data/device";
import { keys, useData, useUpdateMe } from "../data/queries";
import { useServerChange } from "../household/parts";
import { type HomeScreenMode, useInstall } from "../pwa/install";
import { signUp } from "../pwa/push";
import { Icon, type IconName } from "../ui/Icon";
import { type Me, parseInviteCode } from "../ui/model";
import { PrimaryButton, SectionLabel } from "../ui/parts";

type Progress = { step: number; of: number };

const REMINDER_PRESETS = [
  { key: "morning", time: "08:00" },
  { key: "midday", time: "12:00" },
  { key: "evening", time: "17:00" },
] as const;

function Page({
  children,
  footer,
  progress,
  onBack,
}: {
  children: ReactNode;
  footer?: ReactNode;
  progress: Progress;
  onBack?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col gap-4 bg-canvas px-5 pt-[max(36px,env(safe-area-inset-top))] pb-[max(34px,env(safe-area-inset-bottom))] text-ink">
      {onBack && (
        <button
          type="button"
          aria-label={t("common.back")}
          onClick={onBack}
          className="pressable -mt-2 flex size-11 shrink-0 items-center justify-center self-start rounded-full bg-track text-ink-3"
        >
          <Icon name="back" size={22} />
        </button>
      )}
      {children}
      <div className="mt-auto flex flex-col gap-2.5 pt-2">
        {footer}
        {progress.of > 1 && (
          <div
            role="img"
            aria-label={t("flows.welcome.progress", { step: progress.step, of: progress.of })}
            className="flex justify-center gap-1.5 pt-1"
          >
            {Array.from({ length: progress.of }, (_, i) => (
              <span
                // biome-ignore lint/suspicious/noArrayIndexKey: the dots are positions
                key={i}
                className={`h-2 rounded-full ${i + 1 === progress.step ? "w-[22px] rounded-[4px] bg-brand" : "w-2 bg-line"}`}
              />
            ))}
          </div>
        )}
      </div>
    </main>
  );
}

function Heading({ title, body, icon }: { title: string; body: string; icon?: ReactNode }) {
  const paragraphs = body.split("\n");
  return (
    <div>
      <div className="flex items-center gap-3.5">
        {icon}
        <h1 className="m-0 min-w-0 flex-1 whitespace-pre-line text-balance text-[26px] font-extrabold leading-[1.15]">
          {title}
        </h1>
      </div>
      {paragraphs.map((line, i) => (
        <p
          // biome-ignore lint/suspicious/noArrayIndexKey: static translated paragraphs
          key={i}
          className={`${i === 0 ? "mt-2.5" : "mt-2"} mb-0 text-[15px] leading-snug text-ink-2`}
        >
          {line}
        </p>
      ))}
    </div>
  );
}

function Quiet({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex min-h-11 items-center self-center px-2 text-sm font-extrabold text-brand-ink"
    >
      {children}
    </button>
  );
}

const fieldClass =
  "h-[52px] w-full min-w-0 rounded-[14px] border-[1.5px] border-line bg-card px-3.5 text-[17px] font-bold text-ink outline-none placeholder:font-semibold placeholder:text-ink-2 focus:border-brand";

/** Step 1: name the household that came with the account, or join someone else's with a code. */
export function CreateOrJoin({
  me,
  progress,
  onDone,
}: {
  me: Me;
  progress: Progress;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const data = useData();
  const queryClient = useQueryClient();
  const updateMe = useUpdateMe();
  const navigate = useNavigate();
  const [name, setName] = useState(() => t("flows.welcome.defaultName"));
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"badCode" | "failed" | null>(null);

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      onDone();
    } catch (cause) {
      setError(cause instanceof ApiError && cause.status === 404 ? "badCode" : "failed");
    } finally {
      setBusy(false);
    }
  };

  const create = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    void run(async () => {
      await data.renameHousehold(me.mainHouseholdId, trimmed);
      await queryClient.invalidateQueries({ queryKey: keys.household(me.mainHouseholdId) });
      await updateMe({ onboarded: true });
    });
  };

  const join = (event: FormEvent) => {
    event.preventDefault();
    const parsed = parseInviteCode(code);
    if (!parsed) return;
    void navigate({ to: "/invite/$code", params: { code: parsed } });
  };

  return (
    <Page progress={progress}>
      <div className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className="flex size-14 items-center justify-center rounded-[18px] bg-brand text-white"
        >
          <Icon name="leaf" size={30} />
        </span>
        <span className="text-[26px] font-extrabold text-brand-ink">Speis</span>
      </div>
      <div>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-soft px-3 py-1 text-[13px] font-extrabold text-brand-ink">
          {me.name
            ? t("flows.welcome.greetingNamed", { name: me.name })
            : t("flows.welcome.greeting")}
        </span>
        <h1 className="mt-3 mb-0 whitespace-pre-line text-balance text-[30px] font-extrabold leading-[1.12]">
          {t("flows.welcome.tagline")}
        </h1>
        {t("flows.welcome.sub")
          .split("\n")
          .map((line, i) => (
            <p
              // biome-ignore lint/suspicious/noArrayIndexKey: static translated paragraphs
              key={i}
              className={`${i === 0 ? "mt-2.5" : "mt-1.5"} mb-0 text-base leading-snug text-ink-2`}
            >
              {line}
            </p>
          ))}
      </div>
      <form onSubmit={create} className="flex flex-col gap-2.5 rounded-[20px] bg-card p-4">
        <label
          htmlFor="welcome-household"
          className="text-[13px] font-extrabold uppercase tracking-[0.04em] text-ink-3"
        >
          {t("flows.welcome.start")}
        </label>
        <input
          id="welcome-household"
          value={name}
          maxLength={60}
          onChange={(event) => setName(event.target.value)}
          className={fieldClass}
        />
        <PrimaryButton type="submit" disabled={busy || !name.trim()}>
          {t("flows.welcome.create")}
        </PrimaryButton>
      </form>
      <div
        aria-hidden="true"
        className="flex items-center gap-3 text-[13px] font-extrabold text-ink-2"
      >
        <span className="h-px flex-1 bg-line" />
        {t("flows.welcome.or")}
        <span className="h-px flex-1 bg-line" />
      </div>
      <form onSubmit={join} className="flex flex-col gap-2.5 rounded-[20px] bg-card p-4">
        <label
          htmlFor="welcome-code"
          className="text-[13px] font-extrabold uppercase tracking-[0.04em] text-ink-3"
        >
          {t("flows.welcome.joinLabel")}
        </label>
        <div className="flex gap-2">
          <input
            id="welcome-code"
            value={code}
            placeholder="4KQ7-M2XD-9HBF-T3WC"
            autoCapitalize="characters"
            autoComplete="off"
            onChange={(event) => setCode(event.target.value)}
            className={`${fieldClass} flex-1 px-3 text-[15px] uppercase tracking-[0.04em]`}
          />
          <button
            type="submit"
            disabled={busy || !code.trim()}
            className="pressable min-h-[52px] shrink-0 rounded-2xl border-[1.5px] border-line bg-card px-4 text-base font-extrabold text-brand-ink disabled:opacity-50"
          >
            {t("flows.welcome.join")}
          </button>
        </div>
        <span className="text-[13px] font-semibold text-ink-2">{t("flows.welcome.joinHint")}</span>
      </form>
      {error && (
        <p role="alert" className="m-0 rounded-xl bg-card p-3 font-semibold text-danger-ink">
          {t(`flows.welcome.${error}`)}
        </p>
      )}
    </Page>
  );
}

/** The tour's pages: the icon on top, and the stores each way of filling Speis works with. */
const TOUR: Record<TourStep, { icon: IconName; stores: readonly Store[] }> = {
  photo: { icon: "camera", stores: PHOTO_STORES },
  pdf: { icon: "receipt", stores: RECEIPT_STORES },
  scan: { icon: "scan", stores: [] },
  shopping: { icon: "basket", stores: [] },
};

type BenefitRow = { icon: IconName; title: string; body: string };

function BenefitList({ rows }: { rows: readonly BenefitRow[] }) {
  return (
    <ul className="m-0 flex list-none flex-col overflow-hidden rounded-[18px] bg-card p-0">
      {rows.map((row) => (
        <li
          key={row.title}
          className="flex items-start gap-3 border-divider border-t px-3.5 py-3 first:border-t-0"
        >
          <span
            aria-hidden="true"
            className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-ink"
          >
            <Icon name={row.icon} size={18} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[15px] font-extrabold leading-tight">{row.title}</span>
            <span className="mt-1 block text-[13px] font-semibold text-ink-2">{row.body}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function ReceiptEdge({ flip = false }: { flip?: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 240 8"
      preserveAspectRatio="none"
      className={`block h-2 w-full text-[#f8f4ea] ${flip ? "rotate-180" : ""}`}
    >
      <path
        fill="currentColor"
        d="M0 8 L6 1 L12 8 L18 1 L24 8 L30 1 L36 8 L42 1 L48 8 L54 1 L60 8 L66 1 L72 8 L78 1 L84 8 L90 1 L96 8 L102 1 L108 8 L114 1 L120 8 L126 1 L132 8 L138 1 L144 8 L150 1 L156 8 L162 1 L168 8 L174 1 L180 8 L186 1 L192 8 L198 1 L204 8 L210 1 L216 8 L222 1 L228 8 L234 1 L240 8 Z"
      />
    </svg>
  );
}

function PhotoReceiptPreview() {
  const { t, i18n } = useTranslation();
  const sep = i18n.language === "en" ? "." : ",";
  const price = (euros: string) => euros.replace(",", sep);
  const receiptLines = [
    { label: t("flows.welcome.tour.photo.sample1Raw"), price: price("1,49") },
    { label: t("flows.welcome.tour.photo.sample2Raw"), price: price("2,29") },
    { label: t("flows.welcome.tour.photo.sample3Raw"), price: price("1,19") },
  ];
  const parsedItems = [
    {
      name: t("flows.welcome.tour.photo.sample1Name"),
      meta: t("flows.welcome.tour.photo.sample1Meta"),
    },
    {
      name: t("flows.welcome.tour.photo.sample2Name"),
      meta: t("flows.welcome.tour.photo.sample2Meta"),
    },
    {
      name: t("flows.welcome.tour.photo.sample3Name"),
      meta: t("flows.welcome.tour.photo.sample3Meta"),
    },
  ];
  return (
    <div
      role="img"
      aria-label={t("flows.welcome.tour.photo.previewLabel")}
      className="flex flex-col items-stretch"
    >
      <div className="relative rounded-[18px] bg-track px-5 pt-4 pb-6">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-2.5 left-3 size-4 rounded-tl-[5px] border-t-2 border-l-2 border-brand"
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-2.5 right-3 size-4 rounded-tr-[5px] border-t-2 border-r-2 border-brand"
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute bottom-4 left-3 size-4 rounded-bl-[5px] border-b-2 border-l-2 border-brand"
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute right-3 bottom-4 size-4 rounded-br-[5px] border-r-2 border-b-2 border-brand"
        />
        <div className="mx-auto max-w-[270px] drop-shadow-[0_6px_14px_rgba(0,0,0,.22)]">
          <ReceiptEdge />
          <div className="bg-[#f8f4ea] px-4 py-2.5 font-mono text-[#1f2421]">
            <div className="text-center text-[11px] font-bold uppercase tracking-[0.14em] text-[#4c544f]">
              {t("flows.welcome.tour.photo.receiptHeader")}
            </div>
            <div className="my-1.5 border-t border-dashed border-[#c7c0b0]" />
            <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[11.5px] leading-snug">
              {receiptLines.map((line) => (
                <li key={line.label} className="flex items-center justify-between gap-2">
                  <span className="truncate">{line.label}</span>
                  <span className="shrink-0 tabular-nums">{line.price}</span>
                </li>
              ))}
            </ul>
            <div className="my-1.5 border-t border-dashed border-[#c7c0b0]" />
            <div className="flex items-center justify-between text-[11.5px] font-bold">
              <span>{t("flows.welcome.tour.photo.receiptTotal")}</span>
              <span className="tabular-nums">{price("4,97")}</span>
            </div>
          </div>
          <ReceiptEdge flip />
        </div>
      </div>
      <div className="-my-3.5 z-10 flex justify-center">
        <span className="inline-flex items-center gap-1 rounded-full bg-brand px-3 py-1 text-xs font-extrabold text-white shadow-[0_4px_12px_rgba(31,77,54,.32)]">
          <Icon name="down" size={14} />
          {t("flows.welcome.tour.photo.magicBadge")}
        </span>
      </div>
      <ul className="m-0 flex list-none flex-col overflow-hidden rounded-[18px] bg-card pt-3.5 p-0">
        {parsedItems.map((item) => (
          <li
            key={item.name}
            className="flex items-center justify-between gap-2 border-divider border-t px-3.5 py-2.5 first:border-t-0"
          >
            <span className="flex items-center gap-2 text-[15px] font-extrabold">
              <span className="flex size-5 items-center justify-center rounded-full bg-brand-soft text-brand-ink">
                <Icon name="check" size={12} />
              </span>
              {item.name}
            </span>
            <span className="rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-extrabold text-brand-ink">
              {item.meta}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Tour({
  step,
  progress,
  onDone,
  onSkip,
  onBack,
}: {
  step: TourStep;
  progress: Progress;
  onDone: () => void;
  onSkip: () => void;
  onBack?: () => void;
}) {
  const { t } = useTranslation();
  const { icon, stores } = TOUR[step];
  const title = t(`flows.welcome.tour.${step}.title` as const);
  const body = t(`flows.welcome.tour.${step}.body` as const);
  return (
    <Page
      progress={progress}
      onBack={onBack}
      footer={
        <>
          <PrimaryButton onClick={onDone}>{t("flows.welcome.tour.next")}</PrimaryButton>
          <Quiet onClick={onSkip}>{t("flows.welcome.tour.skip")}</Quiet>
        </>
      }
    >
      <Heading
        title={title}
        body={body}
        icon={
          <span
            aria-hidden="true"
            className="flex size-14 shrink-0 items-center justify-center rounded-[18px] bg-brand-soft text-brand-ink"
          >
            <Icon name={icon} size={28} />
          </span>
        }
      />
      {stores.length > 0 && (
        <div className="flex flex-wrap items-center gap-2.5">
          <span aria-hidden="true" className="text-[13px] font-extrabold text-ink-2">
            {t("flows.welcome.tour.worksWith")}
          </span>
          <ReceiptStores stores={stores} label={t("flows.welcome.tour.worksWith")} />
        </div>
      )}
      {step === "photo" && (
        <>
          <PhotoReceiptPreview />
          <Tip>{t("flows.welcome.tour.photo.tip")}</Tip>
        </>
      )}
      {step === "pdf" && (
        <>
          <BenefitList
            rows={[
              {
                icon: "receipt",
                title: t("flows.welcome.tour.pdf.b1Title"),
                body: t("flows.welcome.tour.pdf.b1Body"),
              },
              {
                icon: "mail",
                title: t("flows.welcome.tour.pdf.b2Title"),
                body: t("flows.welcome.tour.pdf.b2Body"),
              },
            ]}
          />
          <Tip>{t("flows.welcome.tour.pdf.tip")}</Tip>
        </>
      )}
      {step === "scan" && (
        <BenefitList
          rows={[
            {
              icon: "calendar",
              title: t("flows.welcome.tour.scan.b1Title"),
              body: t("flows.welcome.tour.scan.b1Body"),
            },
            {
              icon: "scan",
              title: t("flows.welcome.tour.scan.b2Title"),
              body: t("flows.welcome.tour.scan.b2Body"),
            },
            {
              icon: "plus",
              title: t("flows.welcome.tour.scan.b3Title"),
              body: t("flows.welcome.tour.scan.b3Body"),
            },
          ]}
        />
      )}
      {step === "shopping" && (
        <BenefitList
          rows={[
            {
              icon: "check",
              title: t("flows.welcome.tour.shopping.b1Title"),
              body: t("flows.welcome.tour.shopping.b1Body"),
            },
            {
              icon: "fridgeCheck",
              title: t("flows.welcome.tour.shopping.b2Title"),
              body: t("flows.welcome.tour.shopping.b2Body"),
            },
            {
              icon: "basket",
              title: t("flows.welcome.tour.shopping.b3Title"),
              body: t("flows.welcome.tour.shopping.b3Body"),
            },
          ]}
        />
      )}
    </Page>
  );
}

function Tip({ children }: { children: ReactNode }) {
  return (
    <p className="m-0 flex items-start gap-2.5 rounded-[14px] bg-track px-3 py-2.5 text-[13px] font-semibold text-ink-3">
      <Icon name="question" size={18} className="shrink-0" />
      <span>{children}</span>
    </p>
  );
}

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
 * prompt, and an Android browser without one the steps through its menu.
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
      {mode === "ios" && <Tip>{t("flows.welcome.home.tip")}</Tip>}
    </Page>
  );
}

function MenuRow({ icon }: { icon: "plus" | "down" }) {
  return (
    <span className="flex w-full flex-col gap-1 px-1.5">
      <span className="h-2 rounded bg-line" />
      <span className="flex h-6 items-center gap-1.5 rounded-[7px] bg-card px-1.5 text-ink shadow-[0_0_0_2px_#1b6fe0]">
        {icon === "down" && <Icon name="down" size={14} />}
        <span className={`h-1.5 rounded-sm bg-ink-2 ${icon === "plus" ? "w-11" : "w-10"}`} />
        {icon === "plus" && <Icon name="plus" size={14} className="ml-auto" />}
      </span>
      <span className="h-2 rounded bg-line" />
    </span>
  );
}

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
  {
    title: "menu",
    picture: (
      <span className="flex w-full items-center justify-end gap-2 px-2">
        <span className="h-2 flex-1 rounded bg-line" />
        <span className="flex h-[34px] w-6 items-center justify-center rounded-[10px] bg-card text-xl font-extrabold leading-none text-[#1b6fe0] shadow-[0_0_0_2px_#1b6fe0]">
          ⋮
        </span>
      </span>
    ),
  },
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

const PRESET_HOURS = new Set(REMINDER_PRESETS.map((p) => Number(p.time.split(":")[0]) % 12));

/** Analog clock face whose hands glide to the chosen reminder time. */
function ReminderClock({ time }: { time: string }) {
  const [hStr = "8", mStr = "0"] = time.split(":");
  const hours = Number(hStr) || 0;
  const minutes = Number(mStr) || 0;
  const minuteDeg = minutes * 6;
  const hourDeg = ((hours % 12) + minutes / 60) * 30;
  const activeHour = hours % 12;

  return (
    <svg aria-hidden="true" viewBox="0 0 100 100" className="size-[84px] shrink-0 overflow-visible">
      <circle cx="50" cy="50" r="46" className="fill-track stroke-line" strokeWidth="2" />
      {Array.from({ length: 12 }, (_, i) => {
        const angle = (i * 30 - 90) * (Math.PI / 180);
        const isCardinal = i % 3 === 0;
        const isPreset = PRESET_HOURS.has(i);
        const isCurrent = i === activeHour && minutes === 0;
        const rOuter = 40;
        const rInner = isCardinal ? 33 : 36;
        if (isPreset) {
          return (
            <circle
              // biome-ignore lint/suspicious/noArrayIndexKey: fixed 12 clock positions
              key={i}
              cx={50 + Math.cos(angle) * 36.5}
              cy={50 + Math.sin(angle) * 36.5}
              r={isCurrent ? 3.2 : 2.3}
              className={isCurrent ? "fill-brand" : "fill-brand-ink opacity-70"}
            />
          );
        }
        return (
          <line
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed 12 clock positions
            key={i}
            x1={50 + Math.cos(angle) * rInner}
            y1={50 + Math.sin(angle) * rInner}
            x2={50 + Math.cos(angle) * rOuter}
            y2={50 + Math.sin(angle) * rOuter}
            className="stroke-ink-2 opacity-50"
            strokeWidth={isCardinal ? 2 : 1.4}
            strokeLinecap="round"
          />
        );
      })}
      <g
        style={{ transform: `rotate(${hourDeg}deg)`, transformOrigin: "50px 50px" }}
        className="motion-safe:transition-transform motion-safe:duration-300 motion-safe:ease-out"
      >
        <line
          x1="50"
          y1="50"
          x2="50"
          y2="25"
          className="stroke-ink"
          strokeWidth="3.6"
          strokeLinecap="round"
        />
      </g>
      <g
        style={{ transform: `rotate(${minuteDeg}deg)`, transformOrigin: "50px 50px" }}
        className="motion-safe:transition-transform motion-safe:duration-300 motion-safe:ease-out"
      >
        <line
          x1="50"
          y1="50"
          x2="50"
          y2="16"
          className="stroke-brand-ink"
          strokeWidth="2.4"
          strokeLinecap="round"
        />
      </g>
      <circle cx="50" cy="50" r="3.6" className="fill-brand" />
    </svg>
  );
}

/** Step 3: when the daily reminder arrives, then the phone's own permission prompt. */
export function Reminder({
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
  const data = useData();
  const updateMe = useUpdateMe();
  const change = useServerChange();
  const [time, setTime] = useState(me.digestTime);
  const [other, setOther] = useState(() => !REMINDER_PRESETS.some((p) => p.time === me.digestTime));
  const [busy, setBusy] = useState(false);

  const finish = () => {
    rememberDeviceWelcomed();
    onDone();
  };
  const allow = async () => {
    setBusy(true);
    try {
      if ("Notification" in window && Notification.permission === "default") {
        await Notification.requestPermission();
      }
      // Signing up waits for the service worker, so the steps go on without it.
      if ("Notification" in window && Notification.permission === "granted") {
        void signUp(data).catch(() => undefined);
      }
    } catch {
      // Permission request failure should still allow saving the reminder preference.
    }
    const ok = await change(() => updateMe({ digest_time: time }));
    setBusy(false);
    if (ok) finish();
  };

  return (
    <Page
      progress={progress}
      onBack={onBack}
      footer={
        <>
          <button
            type="button"
            disabled={busy}
            onClick={() => void allow()}
            className="pressable flex min-h-[60px] w-full items-center justify-center gap-2.5 rounded-[18px] bg-brand px-5 text-lg font-extrabold text-white disabled:opacity-50"
          >
            <Icon name="bell" size={22} />
            {t("flows.welcome.notify.allow")}
          </button>
          <Quiet onClick={finish}>{t("flows.welcome.notify.notNow")}</Quiet>
          <p className="m-0 -mt-1.5 text-center text-xs font-semibold text-ink-2">
            {t("flows.welcome.notify.confirm")}
          </p>
        </>
      }
    >
      <Heading
        title={t("flows.welcome.notify.title")}
        body={t("flows.welcome.notify.body")}
        icon={
          <span
            aria-hidden="true"
            className="flex size-14 shrink-0 items-center justify-center rounded-[18px] bg-brand-soft text-brand-ink"
          >
            <Icon name="bell" size={28} />
          </span>
        }
      />
      <div
        role="img"
        aria-label={t("flows.welcome.notify.example")}
        className="flex items-start gap-3 rounded-[18px] bg-card px-3.5 py-3 shadow-[0_4px_14px_rgba(30,38,33,.08)]"
      >
        <span className="flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-brand text-white">
          <Icon name="leaf" size={20} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex justify-between text-xs font-bold text-ink-2">
            <span>SPEIS</span>
            <span>{time}</span>
          </span>
          <span className="block text-[15px] font-extrabold">
            {t("flows.welcome.notify.exampleTitle")}
          </span>
          <span className="block text-sm text-ink-3">{t("flows.welcome.notify.exampleBody")}</span>
        </span>
      </div>
      <div className="flex flex-col gap-2.5">
        <SectionLabel>{t("flows.welcome.notify.when")}</SectionLabel>
        <div className="flex items-center gap-4 rounded-[18px] bg-card px-4 py-3.5">
          <ReminderClock time={time} />
          <div className="min-w-0 flex-1">
            {other ? (
              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-extrabold uppercase tracking-[0.04em] text-ink-2">
                  {t("flows.welcome.notify.customLabel")}
                </span>
                <input
                  type="time"
                  value={time}
                  onChange={(event) => event.target.value && setTime(event.target.value)}
                  className="w-fit rounded-xl border-[1.5px] border-brand bg-track px-3 py-1.5 text-xl font-extrabold tabular-nums text-ink outline-none"
                />
              </label>
            ) : (
              (() => {
                const activePreset =
                  REMINDER_PRESETS.find((p) => p.time === time) ?? REMINDER_PRESETS[0];
                return (
                  <>
                    <div className="text-[28px] font-extrabold leading-none tabular-nums text-ink">
                      {time}
                    </div>
                    <div className="mt-1.5 text-sm font-extrabold text-brand-ink">
                      {t(`flows.welcome.notify.${activePreset.key}` as const)}
                    </div>
                    <div className="mt-0.5 text-xs font-semibold text-ink-2">
                      {t(`flows.welcome.notify.${activePreset.key}Hint` as const)}
                    </div>
                  </>
                );
              })()
            )}
          </div>
        </div>
        <fieldset
          aria-label={t("flows.welcome.notify.time")}
          className="m-0 grid grid-cols-2 gap-2 border-0 p-0"
        >
          {REMINDER_PRESETS.map((preset) => {
            const active = !other && time === preset.time;
            return (
              <button
                key={preset.key}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setOther(false);
                  setTime(preset.time);
                }}
                className={`pressable flex flex-col gap-1 rounded-[16px] border-[1.5px] px-3.5 py-2.5 text-left transition-colors ${
                  active ? "border-brand bg-brand-soft text-ink" : "border-line bg-card text-ink"
                }`}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="text-[15px] font-extrabold leading-tight">
                    {t(`flows.welcome.notify.${preset.key}` as const)}
                  </span>
                  <span
                    className={`text-xs font-extrabold tabular-nums ${
                      active ? "text-brand-ink" : "text-ink-2"
                    }`}
                  >
                    {preset.time}
                  </span>
                </span>
                <span className="text-xs font-semibold text-ink-2">
                  {t(`flows.welcome.notify.${preset.key}Hint` as const)}
                </span>
              </button>
            );
          })}
          <button
            type="button"
            aria-pressed={other}
            onClick={() => setOther(true)}
            className={`pressable flex flex-col gap-1 rounded-[16px] border-[1.5px] px-3.5 py-2.5 text-left transition-colors ${
              other ? "border-brand bg-brand-soft text-ink" : "border-line bg-card text-ink"
            }`}
          >
            <span className="flex items-center justify-between gap-2">
              <span className="text-[15px] font-extrabold leading-tight">
                {t("flows.welcome.notify.other")}
              </span>
              {other && (
                <span className="text-xs font-extrabold tabular-nums text-brand-ink">{time}</span>
              )}
            </span>
            <span className="text-xs font-semibold text-ink-2">
              {t("flows.welcome.notify.otherHint")}
            </span>
          </button>
        </fieldset>
      </div>
    </Page>
  );
}
