import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon, type IconName } from "./Icon";

export const STARTER_GOAL = 10;

/** Compact collapsed bar shown when the starter goal is tucked away for this session. */
export function StarterBar({ count, onExpand }: { count: number; onExpand: () => void }) {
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

/** What a household sees while logging its first 10 items: same calm layout as progress fills. */
export function FirstRun({
  householdId,
  title,
  count = 0,
  as = "h1",
}: {
  householdId: string;
  title: string;
  count?: number;
  as?: "h1" | "h2";
}) {
  const { t } = useTranslation();
  const Heading = as;
  const pct = Math.min(100, Math.round((count / STARTER_GOAL) * 100));
  const ways: { icon: IconName; title: string; body: string }[] = [
    { icon: "receipt", title: t("firstRun.photoTitle"), body: t("firstRun.photoBody") },
    { icon: "scan", title: t("firstRun.scanTitle"), body: t("firstRun.scanBody") },
    { icon: "search", title: t("firstRun.typeTitle"), body: t("firstRun.typeBody") },
  ];
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col items-center gap-3 px-3 pt-4 text-center">
        <span className="flex size-[96px] items-center justify-center rounded-full bg-brand-soft text-brand">
          <Icon name="basket" size={48} strokeWidth={1.6} />
        </span>
        <Heading className="m-0 text-balance text-[28px] font-extrabold leading-[1.15]">
          {title}
        </Heading>
        <p className="m-0 max-w-[330px] text-base text-ink-2">{t("firstRun.body")}</p>
        <div className="mt-1 flex w-full max-w-[260px] flex-col gap-1.5">
          <div className="flex items-center justify-between text-xs font-extrabold text-brand-ink">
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
            className="h-2 overflow-hidden rounded-full bg-brand-soft"
          >
            <div
              className="h-full rounded-full bg-brand transition-[width] duration-300 ease-out"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      </div>
      <ul className="m-0 flex list-none flex-col overflow-hidden rounded-2xl bg-card p-0">
        {ways.map((way) => (
          <li
            key={way.icon}
            className="flex items-start gap-3 border-divider border-t px-3.5 py-3 first:border-t-0"
          >
            <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-ink">
              <Icon name={way.icon} size={20} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-extrabold">{way.title}</span>
              <span className="block text-sm font-semibold text-ink-2">{way.body}</span>
            </span>
          </li>
        ))}
      </ul>
      <Link
        to="/h/$householdId/add"
        params={{ householdId }}
        className="pressable flex min-h-[58px] items-center justify-center gap-2.5 rounded-[18px] bg-brand text-lg font-extrabold text-white no-underline shadow-[0_6px_16px_rgba(31,77,54,.25)]"
      >
        <Icon name="plus" size={22} />
        {count > 0 ? t("firstRun.goal.cta") : t("firstRun.button")}
      </Link>
    </div>
  );
}

/** Collapsible progress nudge on Inventory while a household has fewer than 10 items in stock. */
export function StarterGoal({ householdId, count }: { householdId: string; count: number }) {
  const { t } = useTranslation();
  const [collapsed, setCollapsed] = useState(false);
  if (count <= 0 || count >= STARTER_GOAL) return null;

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
    </section>
  );
}
