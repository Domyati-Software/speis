import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "./Icon";
import { STARTER_GOAL } from "./model";

/** Compact collapsed bar shown when the starter goal is tucked away for this session. */
function StarterBar({ count, onExpand }: { count: number; onExpand: () => void }) {
  const { t } = useTranslation();
  const pct = Math.min(100, Math.round((count / STARTER_GOAL) * 100));
  return (
    <button
      type="button"
      onClick={onExpand}
      aria-expanded={false}
      className="pressable flex min-h-12 w-full items-center gap-3 rounded-2xl border border-brand/20 bg-card px-3.5 py-2.5 text-left"
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-brand-ink">
        <Icon name="search" size={17} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex items-center justify-between gap-2">
          <span className="truncate text-sm font-extrabold text-ink">
            {t("firstRun.goal.label")}
          </span>
          <span className="shrink-0 text-xs font-extrabold text-brand-ink tabular-nums">
            {count} / {STARTER_GOAL}
          </span>
        </span>
        <span className="block h-1.5 overflow-hidden rounded-full bg-brand-soft">
          <span
            className="block h-full rounded-full bg-brand transition-[width] duration-300 ease-out"
            style={{ width: `${pct}%` }}
          />
        </span>
      </span>
      <Icon name="chevronDown" size={18} className="shrink-0 text-ink-2" />
    </button>
  );
}

function ReceiptDemoLink({ householdId }: { householdId: string }) {
  const { t } = useTranslation();
  return (
    <Link
      to="/h/$householdId/guide"
      params={{ householdId }}
      search={{ topic: "receipt" }}
      className="pressable inline-flex min-h-8 w-fit items-center gap-1.5 self-center text-xs font-bold text-brand-ink hover:underline"
    >
      <Icon name="play" size={13} />
      {t("home.replayReceipt")}
    </Link>
  );
}

/** What a household sees while logging its first 10 items: same calm layout as progress fills. */
export function FirstRun({
  householdId,
  title,
  count = 0,
  as = "h1",
  showDemo,
  children,
}: {
  householdId: string;
  title: string;
  count?: number;
  as?: "h1" | "h2";
  showDemo: boolean;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const Heading = as;
  const ways = [
    {
      mode: "photo",
      icon: "receipt",
      tile: "amber",
      title: t("firstRun.photoTitle"),
      body: t("firstRun.photoBody"),
    },
    {
      mode: "barcode",
      icon: "barcode",
      tile: "green",
      title: t("firstRun.scanTitle"),
      body: t("firstRun.scanBody"),
    },
    {
      mode: "search",
      icon: "search",
      tile: "blue",
      title: t("firstRun.typeTitle"),
      body: t("firstRun.typeBody"),
    },
  ] as const;
  return (
    <>
      <div className="grid grid-cols-[1fr_38%] items-center gap-x-2 gap-y-3 rounded-3xl bg-[var(--panel)] p-5 sm:grid-cols-[1fr_39%] sm:gap-x-6 sm:gap-y-4 sm:p-8 lg:px-12 lg:py-10">
        <Heading className="app-display text-[clamp(1.75rem,4vw,3rem)] text-brand-ink">
          {title}
        </Heading>
        <img
          src="/market-basket.webp"
          width={840}
          height={560}
          alt=""
          className="w-full max-w-[390px] justify-self-center sm:col-start-2 sm:row-span-4 sm:row-start-1"
        />
        <p className="col-span-full max-w-md text-[15px] font-semibold leading-relaxed text-ink-3 sm:col-span-1 sm:text-lg">
          {t("firstRun.body")}
        </p>
        <div className="col-span-full flex w-full flex-col gap-1.5 sm:col-span-1 sm:max-w-sm">
          <div className="flex items-center justify-between text-sm font-extrabold text-brand-ink">
            <span>{t("firstRun.goal.label")}</span>
            <span className="tabular-nums">
              {count} / {STARTER_GOAL}
            </span>
          </div>
          <div
            role="progressbar"
            aria-valuenow={count}
            aria-valuemin={0}
            aria-valuemax={STARTER_GOAL}
            aria-label={t("firstRun.goal.label")}
            className="flex h-2 gap-1"
          >
            {Array.from({ length: STARTER_GOAL }, (_, i) => i + 1).map((step) => (
              <span
                key={step}
                className={`flex-1 rounded-full ${step <= count ? "bg-bar-on" : "bg-[var(--progress-track)]"}`}
              />
            ))}
          </div>
        </div>
        <Link
          to="/h/$householdId/add"
          params={{ householdId }}
          className="pressable col-span-full mt-1 flex min-h-12 items-center justify-center gap-2 rounded-xl bg-brand px-4 font-extrabold text-white sm:col-span-1 sm:mt-2 sm:justify-self-start sm:px-6"
        >
          <Icon name="plus" size={22} />
          {count > 0 ? t("firstRun.goal.cta") : t("firstRun.button")}
        </Link>
      </div>
      {children}
      <section className="mt-1 sm:mt-3">
        <h2 className="mb-3 text-lg font-extrabold sm:mb-4 sm:text-xl">
          {t("firstRun.shortcuts")}
        </h2>
        <div className="grid gap-2 md:grid-cols-3 md:gap-4">
          {ways.map((way) => (
            <div key={way.mode} className="food-row flex flex-col overflow-hidden">
              <Link
                to="/h/$householdId/add"
                params={{ householdId }}
                state={{ addMode: way.mode }}
                className={`pressable grid flex-1 grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-3 p-3 text-ink md:grid-cols-[1fr_auto] md:p-5 lg:p-6 ${way.mode === "photo" && showDemo ? "pb-0 md:pb-0 lg:pb-0" : ""}`}
              >
                <span
                  data-tile={way.tile}
                  className="flex size-11 items-center justify-center rounded-xl bg-[var(--tb)] text-[var(--tf)] md:size-12"
                >
                  <Icon name={way.icon} size={24} />
                </span>
                <span className="md:col-span-2 md:row-start-2">
                  <span className="block font-extrabold md:text-lg">{way.title}</span>
                  <span className="mt-0.5 block text-sm font-semibold text-ink-2 md:text-[15px]">
                    {way.body}
                  </span>
                </span>
                <Icon name="chevronRight" className="text-ink-2 md:col-start-2 md:row-start-1" />
              </Link>
              {way.mode === "photo" && showDemo && (
                <div className="flex pl-17 pb-1 md:pl-5 md:pb-2 lg:pl-6">
                  <ReceiptDemoLink householdId={householdId} />
                </div>
              )}
            </div>
          ))}
        </div>
      </section>
    </>
  );
}

/** Compact setup progress alongside the household’s stock. */
export function StarterGoal({ householdId, count }: { householdId: string; count: number }) {
  const { t } = useTranslation();
  const [collapsed, setCollapsed] = useState(false);

  if (collapsed) {
    return <StarterBar count={count} onExpand={() => setCollapsed(false)} />;
  }

  const remaining = STARTER_GOAL - count;
  const pct = Math.min(100, Math.round((count / STARTER_GOAL) * 100));
  const almost = remaining <= 3;

  return (
    <section className="flex flex-col gap-3 rounded-2xl border border-brand/20 bg-card p-3.5">
      <button
        type="button"
        aria-expanded={true}
        onClick={() => setCollapsed(true)}
        className="flex w-full items-start gap-3 border-0 bg-transparent p-0 text-left"
      >
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-ink">
          <Icon name="search" size={20} />
        </span>
        <span className="block min-w-0 flex-1">
          <span className="flex items-center justify-between gap-2">
            <span className="text-[15px] font-extrabold text-ink">
              {almost ? t("firstRun.goal.almostTitle") : t("firstRun.goal.title")}
            </span>
            <span className="flex shrink-0 items-center gap-1.5">
              <span className="rounded-full bg-brand-soft px-2 py-0.5 text-xs font-extrabold text-brand-ink tabular-nums">
                {count} / {STARTER_GOAL}
              </span>
              <Icon name="chevronUp" size={18} className="text-ink-2" />
            </span>
          </span>
          <span className="mt-1 block text-[13px] font-semibold leading-snug text-ink-2">
            {t("firstRun.goal.body", { count: remaining })}
          </span>
        </span>
      </button>

      <div
        role="progressbar"
        aria-valuenow={count}
        aria-valuemin={0}
        aria-valuemax={STARTER_GOAL}
        aria-label={t("firstRun.goal.label")}
        className="h-2 overflow-hidden rounded-full bg-brand-soft"
      >
        <div
          className="h-full rounded-full bg-brand transition-[width] duration-300 ease-out"
          style={{ width: `${pct}%` }}
        />
      </div>

      <Link
        to="/h/$householdId/add"
        params={{ householdId }}
        className="pressable flex min-h-11 items-center justify-center gap-2 rounded-xl bg-brand px-4 text-sm font-extrabold text-white no-underline"
      >
        <Icon name="plus" size={18} />
        {t("firstRun.goal.cta")}
      </Link>
      <ReceiptDemoLink householdId={householdId} />
    </section>
  );
}
