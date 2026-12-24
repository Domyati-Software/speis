import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Sheet } from "../add/FoodSearch";
import {
  type AnswerChoice,
  type AnswerEffect,
  type CheckSession,
  type GoneLot,
  recap,
} from "./checkSession";
import { type CheckScope, countedRatePerDay, type DriftReason } from "./drift";
import { Icon, type IconName } from "./Icon";
import {
  type FoodChoice,
  formatDayMonth,
  type IsoDate,
  isDrink,
  type Language,
  relativeDay,
  type StockItem,
} from "./model";
import { Avatar, LevelBars, Tile, useBadge, useLanguage, useLotName, useToday } from "./parts";
import { Stepper } from "./Stepper";
import { countLabel, showsTimes } from "./StockCard";
import { SheetToast } from "./toast";

export function CheckShell({
  title,
  progressLabel,
  done,
  total,
  onClose,
  inert = false,
  overlay,
  children,
}: {
  title: string;
  progressLabel: string;
  done: number;
  total: number;
  onClose: () => void;
  inert?: boolean;
  overlay?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <>
      <div
        inert={inert}
        className="check-shell mx-auto flex min-h-dvh max-w-xl flex-col gap-3 bg-canvas pt-[max(16px,env(safe-area-inset-top))] pr-[max(16px,env(safe-area-inset-right))] pb-[calc(16px+env(safe-area-inset-bottom))] pl-[max(16px,env(safe-area-inset-left))] [@media(max-height:42rem)]:gap-1.5"
      >
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            aria-label={t("check.close")}
            onClick={onClose}
            className="pressable nav-button"
          >
            <Icon name="close" size={22} />
          </button>
          <h1 className="app-display text-center text-[clamp(18px,5.25vw,20px)] text-brand-ink sm:text-[26px]">
            {title}
          </h1>
          <span className="min-w-11 shrink-0 rounded-full bg-brand-soft px-2 py-1 text-center text-sm font-extrabold text-brand-ink tabular-nums">
            {progressLabel}
          </span>
        </div>
        {total > 0 && (
          <div
            role="progressbar"
            aria-label={t("check.progress")}
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={done}
            className="h-2 overflow-hidden rounded-full bg-[var(--progress-track)]"
            style={
              total > 1 && total <= 12
                ? {
                    maskImage: `repeating-linear-gradient(to right, black 0 calc(${100 / total}% - 3px), transparent calc(${100 / total}% - 3px) ${100 / total}%)`,
                  }
                : undefined
            }
          >
            <div
              className="check-progress h-full rounded-full bg-bar-on"
              style={{ transform: `translateX(${(done / total - 1) * 100}%)` }}
            />
          </div>
        )}
        {children}
      </div>
      {overlay}
    </>
  );
}

export function answerToastMessage(
  t: TFunction,
  label: string,
  item: StockItem,
  effect: Exclude<AnswerEffect, { kind: "still" }>,
): string {
  if (effect.kind === "gone") {
    if (effect.outcome === "eaten") {
      return t(isDrink(item) ? "actions.done.drunk" : "actions.done.eaten", { name: label });
    }
    if (effect.outcome === "discarded") {
      return t("actions.done.discarded", { name: label });
    }
    return t("check.goneDone", { name: label });
  }
  if (effect.outcome.kind === "gone") {
    return t("check.goneDone", { name: label });
  }
  if (effect.outcome.kind === "level") {
    return t("check.lessDone", {
      name: label,
      level: t(`level.${effect.outcome.next}`).toLowerCase(),
    });
  }
  const left =
    countLabel(t, { ...item, units: effect.outcome.left }) ?? String(effect.outcome.left);
  return t("check.lessCounted", { name: label, left });
}

/** The whole fridge is the next step after a short check, not after the fridge or one place. */
export function offersFullCheck(scope: CheckScope): boolean {
  return scope === "smart" || scope === "unsure";
}

export function FullCheckLink({
  householdId,
  compact = false,
}: {
  householdId: string;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <Link
      to="/h/$householdId/check"
      params={{ householdId }}
      search={{ scope: "all" }}
      className={
        compact
          ? secondaryAction
          : "pressable mt-1 flex min-h-12 items-center justify-center gap-2 rounded-2xl bg-brand-soft px-3 text-center text-[15px] font-extrabold text-brand-ink no-underline pointer-hover:bg-brand-soft/70"
      }
    >
      <Icon name="fridgeCheck" size={18} />
      {t(compact ? "check.checkAllShort" : "check.checkAll")}
    </Link>
  );
}

export function CheckDone({
  householdId,
  session,
  scope,
  place,
  added,
  onStepBack,
  onReclassify,
}: {
  householdId: string;
  session: CheckSession;
  scope: CheckScope;
  /** The name of the one place that was checked. */
  place?: string;
  added: number;
  onStepBack?: () => void;
  onReclassify: (lot: GoneLot, outcome: "eaten" | "discarded") => void;
}) {
  const { t } = useTranslation();
  const lotName = useLotName();
  const totals = useMemo(() => recap(session.history), [session.history]);
  const seconds = Math.max(
    1,
    Math.round(((session.finishedAt ?? Date.now()) - session.startedAt) / 1000),
  );
  const took =
    seconds < 90
      ? t("flows.check.tookSeconds", { count: seconds })
      : t("flows.check.tookMinutes", { count: Math.round(seconds / 60) });
  const stats = [
    {
      label: t("flows.check.confirmed"),
      count: totals.confirmed,
      className: "bg-brand-soft text-brand-ink",
    },
    {
      label: t("flows.check.corrected"),
      count: totals.corrected,
      className: "bg-amber-fill/30 text-amber-ink dark:bg-amber-fill/20",
      hide: !totals.corrected,
    },
    {
      label: t("flows.check.gone"),
      count: totals.gone.length,
      className: "bg-track text-ink-3",
    },
    {
      label: t("flows.check.skipped"),
      count: totals.skipped,
      className: "border border-line bg-card text-ink-2",
      hide: !totals.skipped,
    },
    {
      label: t("flows.check.added"),
      count: added,
      tile: "blue" as const,
      className: "bg-[var(--tb)] text-[var(--tf)]",
      hide: !added && (totals.corrected > 0 || totals.skipped > 0),
    },
  ].filter((stat) => !stat.hide);

  return (
    <>
      <div className="flex flex-col items-center gap-2 rounded-3xl bg-panel py-4 text-center">
        <span
          aria-hidden="true"
          className="mb-1 flex size-16 items-center justify-center rounded-full bg-brand text-white"
        >
          <Icon name="check" size={36} strokeWidth={2.5} />
        </span>
        <h2 className="detail-title">
          {place ? t("check.placeDone", { place }) : t("check.doneTitle")}
        </h2>
        <p className="flex items-center gap-1.5 text-sm font-bold text-ink-2 tabular-nums">
          <Icon name="clock" size={16} />
          {took}
        </p>
      </div>
      <dl
        className={`grid auto-rows-fr gap-2 ${stats.length === 4 || stats.length === 2 ? "grid-cols-2" : "grid-cols-3"}`}
      >
        {stats.map((stat) => (
          <div
            key={stat.label}
            data-tile={stat.tile}
            className={`flex flex-col-reverse items-center justify-center gap-0.5 rounded-2xl px-1 py-3 text-center hyphens-auto [overflow-wrap:anywhere] ${stat.className}`}
          >
            <dt className="text-sm font-extrabold">{stat.label}</dt>
            <dd className="app-display text-[28px] leading-tight tabular-nums">{stat.count}</dd>
          </div>
        ))}
      </dl>
      <div className="-mx-4 flex justify-center has-[>div:empty]:hidden">
        <SheetToast />
      </div>
      {totals.gone.length > 0 && (
        <section className="mt-2 flex flex-col gap-2">
          <h3 className="mx-1 text-base font-extrabold text-ink">
            {t("flows.check.goneTitle", { count: totals.gone.length })}
          </h3>
          <div className="overflow-hidden surface-group shadow-xs">
            {totals.gone.map((lot) => {
              const label = lotName(lot.item, lot.item.variant);
              return (
                <div
                  key={lot.item.id}
                  className="flex flex-wrap items-center gap-2 border-divider border-t px-2.5 py-2.5 first:border-t-0"
                >
                  <div className="flex min-w-0 flex-auto items-center gap-2">
                    <Tile
                      short={lot.item.short}
                      icon={lot.item.icon}
                      variant={lot.item.variant}
                      tile={lot.item.tile}
                      size="sm"
                      homemade={lot.item.homemade}
                    />
                    <span className="min-w-0 text-[15px] font-extrabold leading-snug hyphens-auto [overflow-wrap:anywhere]">
                      {label}
                    </span>
                  </div>
                  <fieldset
                    aria-label={t("flows.check.whatHappened", { name: label })}
                    className="flex min-w-0 grow gap-1 rounded-[14px] bg-chip p-1"
                  >
                    {(["eaten", "discarded"] as const).map((outcome) => (
                      <button
                        key={outcome}
                        type="button"
                        aria-pressed={lot.outcome === outcome}
                        onClick={() => onReclassify(lot, outcome)}
                        className={`pressable min-h-11 min-w-11 grow rounded-[10px] px-2 text-[13px] font-extrabold ${lot.outcome === outcome ? "bg-brand text-white shadow-sm" : "text-ink-3"}`}
                      >
                        {t(
                          outcome === "eaten" && isDrink(lot.item)
                            ? "actions.drunk"
                            : `actions.${outcome}`,
                        )}
                      </button>
                    ))}
                  </fieldset>
                </div>
              );
            })}
          </div>
          {totals.gone.some((lot) => lot.outcome === "gone") && (
            <p className="mx-1 text-pretty text-sm font-semibold text-ink-2">
              {t("flows.check.optional")}
            </p>
          )}
        </section>
      )}
      <div className="mt-auto flex flex-col gap-1.5">
        <Link
          to="/h/$householdId"
          params={{ householdId }}
          replace
          className="pressable action-primary"
        >
          {t("flows.check.back")}
        </Link>
        {(onStepBack || offersFullCheck(scope)) && (
          <div
            className={
              onStepBack && offersFullCheck(scope)
                ? "flex justify-between gap-2"
                : "flex justify-center"
            }
          >
            {onStepBack && (
              <button type="button" onClick={onStepBack} className={secondaryAction}>
                <Icon name="back" size={18} />
                {t("check.backToLast")}
              </button>
            )}
            {offersFullCheck(scope) && <FullCheckLink householdId={householdId} compact />}
          </div>
        )}
      </div>
    </>
  );
}

function whyLine(
  reason: DriftReason,
  name: string,
  today: IsoDate,
  t: TFunction,
  language: Language,
): string | null {
  switch (reason.kind) {
    case "opened":
      return t("check.why.opened", { count: reason.days });
    case "rebought":
      return t("check.why.rebought", {
        name,
        when: relativeDay(reason.on, today, t, language),
      });
    case "list":
      return t("check.why.list", { name });
    case "estimatedExpiry":
      return t("check.why.estimatedExpiry", {
        when: relativeDay(reason.on, today, t, language),
      });
    case "needsReview":
      return t("check.why.needsReview");
    case "pace":
      return reason.seenDays > 0
        ? t("check.why.pace", { usual: reason.usual, seenDays: reason.seenDays })
        : null;
    case "stale":
      return reason.seenDays > 0
        ? t("check.why.stale", { seenDays: reason.seenDays, horizon: reason.horizon })
        : null;
    default: {
      const _exhaustive: never = reason;
      return _exhaustive;
    }
  }
}

export function CheckCard({
  item,
  reason,
  locationRemaining,
}: {
  item: StockItem;
  reason: DriftReason;
  locationRemaining: number;
}) {
  const { t } = useTranslation();
  const name = useLotName()(item, item.variant);
  const badge = useBadge()(item);
  const language = useLanguage();
  const today = useToday();
  const state = item.counted
    ? null
    : item.openedOn
      ? t("stock.openedWhenCap", { when: relativeDay(item.openedOn, today, t, language) })
      : t("stock.sealed");
  const expiry =
    item.expiresOn && badge.caption
      ? `${badge.caption} ${formatDayMonth(item.expiresOn, language)}`
      : badge.label;
  const why = whyLine(reason, name, today, t, language);
  return (
    <article className="relative flex grow flex-col items-center justify-evenly gap-3 rounded-[28px] [@media(max-height:47rem)]:gap-1.5 [@media(max-height:47rem)]:py-2 border border-line bg-panel px-4 py-4 text-center">
      <span className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-card px-3 py-1.5 text-[13px] font-extrabold text-brand-ink tabular-nums [overflow-wrap:anywhere]">
        <Icon name="fridgeCheck" size={16} />
        {item.location.name} · {locationRemaining}
      </span>
      <div className="check-product flex w-full flex-col items-center gap-3">
        <Tile
          short={item.short}
          icon={item.icon}
          variant={item.variant}
          tile={item.tile}
          size="card"
          homemade={item.homemade}
          count={showsTimes(item) ? item.units : undefined}
        />
        <h2 className="app-display min-w-0 text-[clamp(26px,8vw,35px)] text-brand-ink hyphens-auto [overflow-wrap:anywhere]">
          {name}
        </h2>
        {why && (
          <p
            data-tile="amber"
            className="col-span-full max-w-full justify-self-center rounded-2xl bg-[var(--tb)] px-3 py-1.5 text-sm font-extrabold leading-snug text-balance text-[var(--tf)] tabular-nums [overflow-wrap:anywhere]"
          >
            <Icon
              name={
                reason.kind === "list" || reason.kind === "rebought"
                  ? "basket"
                  : reason.kind === "needsReview"
                    ? "question"
                    : "clock"
              }
              size={16}
              className="mr-1.5 inline-block align-[-3px]"
            />
            {why}
          </p>
        )}
      </div>
      <div className="flex w-full flex-col items-center gap-1.5 rounded-2xl bg-card p-3 tabular-nums [@media(max-height:47rem)]:gap-1 [@media(max-height:47rem)]:py-1.5">
        <span className="inline-flex items-center gap-2 text-base font-extrabold text-ink">
          {item.counted ? (
            countLabel(t, item)
          ) : (
            <>
              <LevelBars level={item.level} large />
              {t(`level.${item.level}`)}
            </>
          )}
        </span>
        <span className="text-balance text-sm font-semibold text-ink-2">
          {[state, expiry].filter(Boolean).join(" · ")}
        </span>
        {item.addedBy && (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-chip py-1 pr-1 pl-3 text-xs font-bold text-chip-ink">
            {t("check.addedBy")} <Avatar member={item.addedBy} size={22} />
          </span>
        )}
      </div>
    </article>
  );
}

export function CountedLessSheet({
  item,
  food,
  expectedLeft,
  onConfirm,
  onClose,
}: {
  item: StockItem;
  food: FoodChoice;
  expectedLeft: number;
  onConfirm: (remaining: number) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const name = useLotName()(item, item.variant);
  const title = t("check.countedLess.title", { name });
  const maxRemaining = Math.max(0, item.units - 1);
  const preset = Math.min(maxRemaining, Math.max(0, expectedLeft));
  const [remaining, setRemaining] = useState(preset);

  const rate = countedRatePerDay(item, food) ?? item.units;
  const perDay = rate.toLocaleString(language, {
    maximumFractionDigits: 1,
  });

  return (
    <Sheet label={title} onClose={onClose} surface="card">
      <div className="flex items-center gap-3 pt-1">
        <Tile
          short={item.short}
          icon={item.icon}
          variant={item.variant}
          tile={item.tile}
          size="md"
          homemade={item.homemade}
        />
        <div className="min-w-0 flex-1">
          <h2 className="form-title leading-tight text-ink">{title}</h2>
          <p className="mt-0.5 text-sm font-bold text-ink-2 tabular-nums">
            {t("check.countedLess.hint", { perDay, expected: expectedLeft })}
          </p>
        </div>
      </div>

      <div className="flex items-center justify-between rounded-2xl border border-line bg-canvas px-4 py-3">
        <span className="text-sm font-bold text-ink-2 tabular-nums">
          {t("check.countedLess.recorded", { count: countLabel(t, item) ?? String(item.units) })}
        </span>
        <Stepper
          value={remaining}
          onChange={setRemaining}
          min={0}
          max={maxRemaining}
          editable
          label={title}
          fewer={t("check.countedLess.fewer")}
          more={t("check.countedLess.more")}
        />
      </div>

      <div className="flex flex-col gap-2 pt-1">
        <button
          type="button"
          onClick={() => onConfirm(remaining)}
          className="pressable action-primary"
        >
          {t("check.countedLess.confirm")}
        </button>
        <button
          type="button"
          onClick={() => onConfirm(0)}
          className="pressable flex min-h-12 items-center justify-center rounded-2xl border border-line bg-canvas text-[15px] font-extrabold text-ink-3 pointer-hover:border-green-line"
        >
          {t("check.countedLess.noneLeft")}
        </button>
      </div>
    </Sheet>
  );
}

const secondaryAction =
  "pressable inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-xl px-1 text-center text-sm font-extrabold text-ink-3 no-underline [overflow-wrap:anywhere] pointer-hover:bg-brand-soft";

function AnswerButton({
  icon,
  className,
  onClick,
  children,
}: {
  icon: IconName;
  className: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`check-answer pressable flex min-h-[clamp(64px,9dvh,76px)] min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-[18px] border px-1 py-2 text-center font-extrabold leading-tight shadow-xs text-balance [overflow-wrap:anywhere] pointer-hover:border-green-line ${className}`}
    >
      <Icon name={icon} size={22} strokeWidth={2.5} />
      {children}
    </button>
  );
}

export function CheckActions({
  householdId,
  item,
  onAnswer,
  onStepBack,
  onSkip,
}: {
  householdId: string;
  item: StockItem;
  onAnswer: (kind: AnswerChoice) => void;
  onStepBack?: () => void;
  onSkip: () => void;
}) {
  const { t } = useTranslation();
  const drink = isDrink(item);

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex gap-2 text-[clamp(13px,3.6vw,15px)]">
        <AnswerButton
          icon={drink ? "drink" : "utensils"}
          className="border-green-line/50 bg-card text-brand-ink"
          onClick={() => onAnswer("eaten")}
        >
          {t(drink ? "actions.drunk" : "actions.eaten")}
        </AnswerButton>
        <AnswerButton
          icon="check"
          className="border-brand bg-brand text-white"
          onClick={() => onAnswer("still")}
        >
          {t("check.still")}
        </AnswerButton>
        <AnswerButton
          icon="bin"
          className="border-danger/25 bg-danger/10 text-danger-ink max-[375px]:flex-[1.15]"
          onClick={() => onAnswer("discarded")}
        >
          {t("actions.discarded")}
        </AnswerButton>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-0.5">
        <button
          type="button"
          onClick={() => onAnswer("less")}
          className={`${secondaryAction} px-2`}
        >
          <Icon name="down" size={17} />
          {t("check.less")}
        </button>
        <button
          type="button"
          onClick={() => onAnswer("gone")}
          className={`${secondaryAction} px-2`}
        >
          <Icon name="question" size={17} />
          {t("check.unknown")}
        </button>
      </div>
      <div className="flex flex-wrap justify-between gap-1">
        {onStepBack && (
          <button type="button" onClick={onStepBack} className={secondaryAction}>
            <Icon name="back" size={18} className="max-[360px]:hidden" />
            {t("check.previous")}
          </button>
        )}
        <Link
          to="/h/$householdId/add"
          params={{ householdId }}
          aria-label={t("check.addMissing")}
          className={secondaryAction}
        >
          <Icon name="plus" size={18} />
          {t("check.addMissingShort")}
        </Link>
        <button type="button" onClick={onSkip} className={secondaryAction}>
          {t("check.skip")}
          <Icon name="chevronRight" size={18} className="max-[360px]:hidden" />
        </button>
      </div>
    </div>
  );
}
