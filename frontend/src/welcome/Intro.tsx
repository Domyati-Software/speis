import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { STORES, StoreLogo } from "../add/ReceiptStores";
import { Icon } from "../ui/Icon";
import type { Me } from "../ui/model";
import { PrimaryButton, useLanguage } from "../ui/parts";
import { groceries, typingFrames } from "./typing";
import { Heading, Page, type Progress } from "./WelcomePage";

function ItemGrid({ completed }: { completed?: number }) {
  const manual = completed !== undefined;
  const words = groceries[useLanguage()];
  return (
    <div
      aria-hidden="true"
      className={`intro-grid mt-2 grid grid-cols-10 gap-1 ${manual ? "text-amber-line" : "scan-grid text-brand-ink"}`}
    >
      {words.map((item, i) => (
        <span
          key={item}
          className={`h-2 rounded-[2px] bg-current ${manual && i >= completed ? "opacity-20" : ""}`}
        />
      ))}
    </div>
  );
}

function Comparison() {
  const { t } = useTranslation();
  const examples = groceries[useLanguage()];
  const frames = useMemo(() => typingFrames(examples), [examples]);
  const [tick, setTick] = useState(0);
  const frame = frames[tick % frames.length];
  useEffect(() => {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let timer: number;
    let index = 0;
    const advance = () => {
      setTick(index);
      const current = frames[index % frames.length];
      index++;
      if (current && !motion.matches) timer = window.setTimeout(advance, current.duration);
    };
    const restart = () => {
      window.clearTimeout(timer);
      index = 0;
      advance();
    };
    advance();
    motion.addEventListener("change", restart);
    return () => {
      window.clearTimeout(timer);
      motion.removeEventListener("change", restart);
    };
  }, [frames]);
  if (!frame) return null;
  const cameo = frame.text === "Speis";
  return (
    <dl className="intro-comparison m-0 grid grid-cols-2 gap-2">
      <div className="flex flex-col rounded-2xl bg-card p-3">
        <dt className="text-sm font-extrabold text-ink-2">{t("flows.welcome.manual")}</dt>
        <dd className="m-0 flex flex-1 flex-col text-sm font-bold">
          <span className="text-[44px] font-extrabold leading-tight text-amber-ink">
            {examples.length}
          </span>
          <span className="mb-auto">{t("flows.welcome.manualAction")}</span>
          <div
            aria-hidden="true"
            className={`mt-2 flex h-10 items-center gap-1.5 rounded-lg px-2 ${cameo ? "bg-brand-soft text-brand-ink ring-1 ring-brand-ink" : "bg-canvas"} ${frame.error ? "text-danger-ink ring-1 ring-inset ring-danger-ink" : ""}`}
          >
            {cameo ? (
              <Icon
                name="leaf"
                size={18}
                className="motion-safe:animate-[wave-leaf_500ms_ease-in-out_2]"
              />
            ) : (
              <Icon name={frame.error ? "warn" : "pencil"} size={15} />
            )}
            <span className="min-w-0 font-mono text-xs">
              <span className="motion-safe:border-r-2 motion-safe:border-amber-line motion-reduce:hidden">
                {frame.text}
              </span>
              <span className="motion-safe:hidden">{examples[0]}</span>
              {cameo && (
                <span className="block font-sans text-[11px] font-bold">
                  {t("flows.welcome.cameo")}
                </span>
              )}
              {frame.error && (
                <span className="block font-sans text-[11px] font-bold">
                  {t("flows.welcome.typo")}
                </span>
              )}
            </span>
          </div>
          <ItemGrid completed={frame.completed} />
        </dd>
      </div>
      <div
        key={Math.floor(tick / frames.length)}
        className="flex flex-col rounded-2xl bg-brand-soft p-3"
      >
        <dt className="text-sm font-extrabold text-brand-ink">{t("flows.welcome.withSpeis")}</dt>
        <dd className="m-0 flex flex-1 flex-col text-sm font-bold">
          <span className="text-[44px] font-extrabold leading-tight text-brand-ink">1</span>
          <span className="mb-auto">{t("flows.welcome.scanAction")}</span>
          <div className="relative mt-2 flex h-10 items-center justify-center gap-1.5 overflow-hidden rounded-lg bg-[#f8f4ea] text-[#204733]">
            <span
              aria-hidden="true"
              className="intro-slip absolute inset-0 flex items-center justify-center gap-2"
            >
              <Icon name="receipt" size={25} />
              <span className="font-mono text-[10px] leading-none">
                {examples[0]}
                <br />
                {examples[1]}
                <br />
                {examples[2]}
              </span>
              <span className="intro-beam absolute inset-x-0 h-0.5 bg-brand shadow-[0_0_6px_#63d890]" />
            </span>
            <span className="intro-total flex items-center gap-1 text-[13px] font-extrabold">
              <Icon name="check" size={16} />
              {t("flows.welcome.reviewAction")}
            </span>
          </div>
          <ItemGrid />
        </dd>
      </div>
    </dl>
  );
}

function StoreStrip() {
  const { t } = useTranslation();
  const strip = useRef<HTMLDivElement>(null);
  const [playback, setPlayback] = useState<"idle" | "running" | "paused">("idle");
  const playing = playback === "running";
  return (
    <div className="flex items-center gap-1">
      <div
        ref={strip}
        className={`min-w-0 flex-1 overflow-clip motion-safe:[mask-image:linear-gradient(to_right,transparent,black_5%,black_95%,transparent)] ${playback === "idle" ? "motion-reduce:overflow-x-auto" : ""}`}
      >
        <div
          className={`flex w-max will-change-transform animate-[store-scroll_32s_linear_infinite] ${playback === "idle" ? "motion-reduce:animate-none" : "store-playback"} ${playback === "paused" ? "motion-reduce:[animation-play-state:paused]" : ""}`}
        >
          {[false, true].map((copy) => (
            <ul
              key={copy ? "copy" : "original"}
              aria-hidden={copy}
              aria-label={t("add.receipt.stores")}
              className={`m-0 flex list-none gap-2 p-0 pr-2 ${copy && playback === "idle" ? "motion-reduce:hidden" : ""}`}
            >
              {STORES.map((store) => (
                <li
                  key={store.key}
                  className="flex h-11 w-24 shrink-0 items-center justify-center rounded-xl bg-white px-3 [&>img]:h-6 [&>img]:max-w-24 [&>img]:object-contain"
                >
                  <StoreLogo store={store} />
                </li>
              ))}
            </ul>
          ))}
        </div>
      </div>
      <button
        type="button"
        className="flex size-11 shrink-0 items-center justify-center rounded-full bg-chip text-ink-2 motion-safe:hidden"
        aria-label={t(playing ? "flows.welcome.pauseStores" : "flows.welcome.resumeStores")}
        onClick={() => {
          if (strip.current) strip.current.scrollLeft = 0;
          setPlayback(playing ? "paused" : "running");
        }}
      >
        <Icon name={playing ? "pause" : "play"} size={18} />
      </button>
    </div>
  );
}

export function Intro({
  me,
  progress,
  onDone,
}: {
  me: Me;
  progress: Progress;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Page
      progress={progress}
      footer={
        <PrimaryButton size="lg" onClick={onDone}>
          {t("flows.welcome.continue")}
        </PrimaryButton>
      }
    >
      <div className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className="flex size-11 shrink-0 items-center justify-center rounded-[18px] bg-brand text-white"
        >
          <Icon name="leaf" size={25} />
        </span>
        <span className="text-[26px] font-extrabold text-brand-ink">Speis</span>
        <span className="ml-auto truncate rounded-full bg-brand-soft px-3 py-1 text-[13px] font-extrabold text-brand-ink">
          {me.name
            ? t("flows.welcome.greetingNamed", { name: me.name })
            : t("flows.welcome.greeting")}
        </span>
      </div>
      <div className="my-auto flex flex-col gap-3">
        <Heading title={t("flows.welcome.tagline")} body={t("flows.welcome.sub")} />
        <Comparison />
        <div className="flex flex-col gap-2 rounded-2xl bg-card p-3">
          <p className="m-0 text-[15px] font-bold leading-snug">{t("flows.welcome.coverage")}</p>
          <StoreStrip />
        </div>
      </div>
    </Page>
  );
}
