import { createFileRoute, Link, useCanGoBack, useRouter } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Sheet } from "../../../add/FoodSearch";
import { takeOutCommand, undoCommand } from "../../../data/commands";
import { useCommands, useFoodMap, useHousehold, useStock } from "../../../data/queries";
import {
  type AnswerEffect,
  type CheckSession,
  canRestoreUndo,
  createCheckSession,
  type GoneLot,
  planAnswer,
  planCountedLess,
  resolveLiveCursor,
} from "../../../ui/checkSession";
import {
  type CheckScope,
  type DriftReason,
  expectedCountedLeft,
  skippedLotIds,
  smartQueue,
  snoozeLot,
} from "../../../ui/drift";
import { Icon, type IconName } from "../../../ui/Icon";
import {
  type FoodChoice,
  formatDayMonth,
  type Household,
  type IsoDate,
  type Language,
  relativeDay,
  type StockItem,
} from "../../../ui/model";
import {
  Avatar,
  EmptyState,
  LevelBars,
  Tile,
  useBadge,
  useLanguage,
  useLotName,
  useToday,
} from "../../../ui/parts";
import { Stepper } from "../../../ui/Stepper";
import { countLabel, showsTimes } from "../../../ui/StockCard";
import { SheetToast, useToast } from "../../../ui/toast";

type CheckSearch = { unsure?: boolean; scope?: "all" };

export const Route = createFileRoute("/h/$householdId/check")({
  validateSearch: (search: Record<string, unknown>): CheckSearch => ({
    ...(search.unsure === true || search.unsure === "true" ? { unsure: true } : {}),
    ...(search.scope === "all" ? { scope: "all" } : {}),
  }),
  component: FridgeCheck,
});

const sessions = new Map<string, CheckSession>();

/** Exposed for route tests to isolate in-memory resumable sessions between runs. */
export function clearCheckSessions(): void {
  sessions.clear();
}

function FridgeCheck() {
  const { t } = useTranslation();
  const { householdId } = Route.useParams();
  const { unsure = false, scope } = Route.useSearch();
  const checkScope: CheckScope = scope === "all" ? "all" : unsure ? "unsure" : "smart";
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const today = useToday();
  const stock = useStock(householdId);
  const foods = useFoodMap(householdId);
  const household = useHousehold(householdId).data;
  const sessionKey = `${householdId}:${checkScope}`;

  const navigateBack = () => {
    if (canGoBack) router.history.back();
    else void router.navigate({ to: "/h/$householdId/inventory", params: { householdId } });
  };

  if (!stock.data || !foods || !household) {
    return (
      <CheckShell
        title={t(checkScope === "unsure" ? "check.unsureTitle" : "check.title")}
        progressLabel=""
        done={0}
        total={0}
        onClose={navigateBack}
      >
        <div className="h-[440px] animate-skeleton rounded-[28px] bg-card" />
      </CheckShell>
    );
  }

  return (
    <CheckRunner
      key={sessionKey}
      sessionKey={sessionKey}
      householdId={householdId}
      checkScope={checkScope}
      today={today}
      stock={stock.data}
      foods={foods}
      household={household}
      onNavigateBack={navigateBack}
    />
  );
}

function CheckShell({
  title,
  progressLabel,
  done,
  total,
  onClose,
  children,
}: {
  title: string;
  progressLabel: string;
  done: number;
  total: number;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className="check-shell mx-auto flex min-h-dvh max-w-xl flex-col gap-3 bg-canvas pt-[max(16px,env(safe-area-inset-top))] pr-[max(16px,env(safe-area-inset-right))] pb-[calc(16px+env(safe-area-inset-bottom))] pl-[max(16px,env(safe-area-inset-left))] [@media(max-height:42rem)]:gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          aria-label={t("check.close")}
          onClick={onClose}
          className="pressable flex size-11 shrink-0 items-center justify-center rounded-full border border-line bg-card text-ink-3 pointer-hover:border-green-line"
        >
          <Icon name="close" size={22} />
        </button>
        <h1 className="app-display text-center text-[clamp(18px,5.25vw,20px)] text-brand-ink sm:text-[26px]">
          {title}
        </h1>
        <span className="min-w-11 shrink-0 text-right text-[15px] font-extrabold text-brand-ink tabular-nums">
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
          className="h-1.5 overflow-hidden rounded-full bg-line"
        >
          <div
            className="check-progress h-full rounded-full bg-bar-on"
            style={{ transform: `translateX(${(done / total - 1) * 100}%)` }}
          />
        </div>
      )}
      {children}
    </div>
  );
}

function CheckRunner({
  sessionKey,
  householdId,
  checkScope,
  today,
  stock,
  foods,
  household,
  onNavigateBack,
}: {
  sessionKey: string;
  householdId: string;
  checkScope: CheckScope;
  today: IsoDate;
  stock: readonly StockItem[];
  foods: ReadonlyMap<string, FoodChoice>;
  household: Household;
  onNavigateBack: () => void;
}) {
  const { t } = useTranslation();
  const { send, undo } = useCommands(householdId);
  const toast = useToast();
  const lotName = useLotName();

  const [session, setSession] = useState<CheckSession>(() => {
    const saved = sessions.get(sessionKey);
    if (saved && saved.finishedAt === null && saved.slots.length > 0) return saved;
    const queue = smartQueue(
      stock,
      foods,
      household.locations,
      today,
      checkScope,
      skippedLotIds(householdId, today),
    );
    const created = createCheckSession(
      queue,
      stock.map((item) => item.id),
    );
    sessions.set(sessionKey, created);
    return created;
  });

  const [countedSheetLotId, setCountedSheetLotId] = useState<string | null>(null);

  const closingRef = useRef(false);
  const mountedRef = useRef(true);
  const sessionRef = useRef(session);
  sessionRef.current = session;

  const update = (next: CheckSession) => {
    sessions.set(sessionKey, next);
    setSession(next);
  };

  const liveStock = useMemo(() => new Map(stock.map((item) => [item.id, item])), [stock]);
  const cursor = useMemo(
    () =>
      session.finishedAt === null
        ? resolveLiveCursor(session.slots, session.done, liveStock)
        : { done: session.done, current: null, locationRemaining: 0 },
    [session.finishedAt, session.slots, session.done, liveStock],
  );

  // Live multi-member skip: persist cursor advancement past lots removed or confirmed externally.
  useEffect(() => {
    if (session.finishedAt !== null || cursor.done === session.done) return;
    const next: CheckSession = {
      ...session,
      done: cursor.done,
      finishedAt: cursor.done >= session.slots.length ? Date.now() : null,
    };
    sessions.set(sessionKey, next);
    setSession(next);
  }, [session, cursor.done, sessionKey]);

  // Clear finished, empty, or closed runs on unmount so re-entering starts fresh.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const active = sessionRef.current;
      if (closingRef.current || active.finishedAt !== null || active.slots.length === 0) {
        sessions.delete(sessionKey);
      }
    };
  }, [sessionKey]);

  const { done, current, locationRemaining } = cursor;
  const total = session.slots.length;

  const close = () => {
    closingRef.current = true;
    sessions.delete(sessionKey);
    onNavigateBack();
  };

  const skip = () => {
    if (!current) return;
    snoozeLot(householdId, current.item.id, today);
    const nextDone = done + 1;
    update({
      ...session,
      transition: session.transition + 1,
      done: nextDone,
      skipped: session.skipped + 1,
      finishedAt: nextDone >= session.slots.length ? Date.now() : null,
    });
  };

  const applyPlan = (
    previous: CheckSession,
    item: StockItem,
    plan: ReturnType<typeof planAnswer>,
  ) => {
    const { command, next, effect } = plan;
    send(command);
    update(next);
    if (effect.kind === "still") return;

    const label = lotName(item, item.variant);
    toast({
      message: answerToastMessage(t, label, item, effect),
      undo: () => {
        undo(command.id);
        if (
          mountedRef.current &&
          canRestoreUndo(sessions.get(sessionKey) ?? null, previous.runId, next.transition)
        ) {
          update({ ...previous, done, finishedAt: null });
        }
      },
    });
  };

  const currentFood = current ? foods.get(current.item.foodId) : undefined;
  const currentExpectedLeft = current
    ? expectedCountedLeft(current.item, currentFood, today)
    : null;

  const answer = (kind: "still" | "less" | "gone") => {
    if (!current) return;
    if (
      kind === "less" &&
      current.item.counted &&
      current.item.units > 1 &&
      currentExpectedLeft !== null
    ) {
      setCountedSheetLotId(current.item.id);
      return;
    }
    applyPlan(session, current.item, planAnswer(session, done, current.item, kind));
  };

  const submitCountedLess = (remaining: number) => {
    if (!current) return;
    setCountedSheetLotId(null);
    applyPlan(session, current.item, planCountedLess(session, done, current.item, remaining));
  };

  const reclassify = (lot: GoneLot, outcome: "eaten" | "discarded") => {
    if (lot.outcome === outcome) return;
    const command = takeOutCommand(lot.item, outcome, lot.item.units);
    send(undoCommand(lot.commandId), command);
    update({
      ...session,
      gone: session.gone.map((g) =>
        g.item.id === lot.item.id ? { ...g, commandId: command.id, outcome } : g,
      ),
    });
  };

  const added = stock.filter(
    (item) => !session.before.has(item.id) && item.addedOn === today && item.openedOn === null,
  ).length;

  return (
    <CheckShell
      title={t(checkScope === "unsure" ? "check.unsureTitle" : "check.title")}
      progressLabel={current ? `${done + 1}/${total}` : total > 0 ? t("common.done") : ""}
      done={done}
      total={total}
      onClose={close}
    >
      {current ? (
        <>
          <div className="relative mb-4 flex grow flex-col">
            {total - done > 2 && (
              <div
                aria-hidden="true"
                className="absolute inset-x-7 top-6 -bottom-3.5 rounded-[26px] border border-line bg-brand-soft"
              />
            )}
            {total - done > 1 && (
              <div
                aria-hidden="true"
                className="absolute inset-x-3.5 top-3 -bottom-2 rounded-[26px] border border-line bg-card shadow-sm"
              />
            )}
            <CheckCard
              item={current.item}
              reason={current.reason}
              locationRemaining={locationRemaining}
            />
          </div>
          <div>
            <div className="-mx-4 flex justify-center">
              <SheetToast />
            </div>
            <div className="flex gap-2.5">
              <BigButton
                icon="check"
                label={t("check.still")}
                className="border-brand bg-brand text-white"
                onClick={() => answer("still")}
              />
              <BigButton
                icon="down"
                label={t("check.less")}
                className="border-amber-line/35 bg-amber-fill/35 text-amber-ink dark:bg-amber-fill/15"
                onClick={() => answer("less")}
              />
              <BigButton
                icon="close"
                label={t("check.gone")}
                className="border-line bg-card text-ink-3"
                onClick={() => answer("gone")}
              />
            </div>
          </div>
        </>
      ) : total > 0 ? (
        <CheckDone
          householdId={householdId}
          session={session}
          scope={checkScope}
          added={added}
          onReclassify={reclassify}
        />
      ) : (
        <EmptyState
          icon="fridgeCheck"
          title={t("check.nothingTitle")}
          body={t("check.nothingBody")}
        >
          {checkScope !== "all" && <FullCheckLink householdId={householdId} />}
        </EmptyState>
      )}

      {current && (
        <div className="flex flex-col items-center gap-1.5">
          <button
            type="button"
            onClick={skip}
            className="check-answer pressable inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-card pr-4 pl-5 text-[15px] font-extrabold text-ink-3 shadow-xs pointer-hover:border-green-line"
          >
            {t("check.skip")}
            <Icon name="chevronRight" size={18} />
          </button>
          <Link
            to="/h/$householdId/add"
            params={{ householdId }}
            className="pressable inline-flex min-h-11 items-center gap-1.5 rounded-xl px-3 text-[15px] font-extrabold text-brand-ink no-underline pointer-hover:bg-brand-soft"
          >
            <Icon name="plus" size={18} />
            {t("check.addMissing")}
          </Link>
        </div>
      )}
      {current &&
        countedSheetLotId === current.item.id &&
        currentExpectedLeft !== null &&
        currentFood?.cadenceDays != null && (
          <CountedLessSheet
            key={current.item.id}
            item={current.item}
            food={currentFood}
            expectedLeft={currentExpectedLeft}
            onConfirm={submitCountedLess}
            onClose={() => setCountedSheetLotId(null)}
          />
        )}
    </CheckShell>
  );
}

function answerToastMessage(
  t: TFunction,
  label: string,
  item: StockItem,
  effect: Exclude<AnswerEffect, { kind: "still" }>,
): string {
  if (effect.kind === "gone" || effect.outcome.kind === "gone") {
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

function FullCheckLink({ householdId }: { householdId: string }) {
  const { t } = useTranslation();
  return (
    <Link
      to="/h/$householdId/check"
      params={{ householdId }}
      search={{ scope: "all" }}
      className="pressable mt-1 flex min-h-12 items-center justify-center gap-2 rounded-2xl bg-brand-soft px-3 text-center text-[15px] font-extrabold text-brand-ink no-underline pointer-hover:bg-brand-soft/70"
    >
      <Icon name="fridgeCheck" size={20} />
      {t("check.checkAll")}
    </Link>
  );
}

function CheckDone({
  householdId,
  session,
  scope,
  added,
  onReclassify,
}: {
  householdId: string;
  session: CheckSession;
  scope: CheckScope;
  added: number;
  onReclassify: (lot: GoneLot, outcome: "eaten" | "discarded") => void;
}) {
  const { t } = useTranslation();
  const lotName = useLotName();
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
      count: session.confirmed,
      className: "bg-brand-soft text-brand-ink",
    },
    {
      label: t("flows.check.corrected"),
      count: session.corrected,
      className: "bg-amber-fill/30 text-amber-ink dark:bg-amber-fill/20",
      hide: !session.corrected,
    },
    {
      label: t("flows.check.gone"),
      count: session.gone.length,
      className: "bg-track text-ink-3",
    },
    {
      label: t("flows.check.skipped"),
      count: session.skipped,
      className: "border border-line bg-card text-ink-2",
      hide: !session.skipped,
    },
    {
      label: t("flows.check.added"),
      count: added,
      tile: "blue" as const,
      className: "bg-[var(--tb)] text-[var(--tf)]",
      hide: !added && (session.corrected > 0 || session.skipped > 0),
    },
  ].filter((stat) => !stat.hide);

  return (
    <>
      <div className="flex flex-col items-center gap-2 py-3 text-center">
        <span
          aria-hidden="true"
          className="mb-1 flex size-16 items-center justify-center rounded-full bg-brand-soft text-brand-ink"
        >
          <Icon name="check" size={36} strokeWidth={2.5} />
        </span>
        <h2 className="app-display text-[28px] text-brand-ink">{t("check.doneTitle")}</h2>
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
      {session.gone.length > 0 && (
        <section className="mt-2 flex flex-col gap-2">
          <h3 className="mx-1 text-base font-extrabold text-ink">
            {t("flows.check.goneTitle", { count: session.gone.length })}
          </h3>
          <div className="overflow-hidden rounded-2xl border border-line bg-card shadow-xs">
            {session.gone.map((lot) => {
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
                        {t(`actions.${outcome}`)}
                      </button>
                    ))}
                  </fieldset>
                </div>
              );
            })}
          </div>
          <p className="mx-1 text-pretty text-sm font-semibold text-ink-2">
            {t("flows.check.optional")}
          </p>
        </section>
      )}
      <div className="mt-auto flex flex-col gap-1.5">
        <Link
          to="/h/$householdId"
          params={{ householdId }}
          replace
          className="pressable flex min-h-14 items-center justify-center rounded-2xl bg-brand text-[17px] font-extrabold text-white no-underline"
        >
          {t("flows.check.back")}
        </Link>
        {scope !== "all" && <FullCheckLink householdId={householdId} />}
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

function CheckCard({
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
    <article className="relative flex grow flex-col items-center justify-evenly gap-3 rounded-[28px] [@media(max-height:47rem)]:gap-1.5 [@media(max-height:47rem)]:py-2 border border-line bg-card px-4 py-4 text-center shadow-[0_2px_4px_rgb(30_55_38/0.04),0_8px_20px_rgb(30_55_38/0.05)]">
      <span className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-brand-soft px-3 py-1.5 text-[13px] font-extrabold text-brand-ink tabular-nums [overflow-wrap:anywhere]">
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
        <h2 className="app-display min-w-0 text-[clamp(26px,8vw,32px)] text-ink hyphens-auto">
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
      <div className="flex w-full flex-col items-center gap-2 border-divider border-t pt-3 tabular-nums [@media(max-height:47rem)]:gap-1 [@media(max-height:47rem)]:pt-1.5">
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

function CountedLessSheet({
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
  const maxRemaining = Math.max(0, item.units - 1);
  const preset = Math.min(maxRemaining, Math.max(0, expectedLeft));
  const [remaining, setRemaining] = useState(preset);

  const pack = food.packSize && food.packSize > 0 ? food.packSize : item.units;
  const cadenceDays = food.cadenceDays ?? 1;
  const perDay = (pack / cadenceDays).toLocaleString(language, {
    maximumFractionDigits: 1,
  });

  return (
    <Sheet label={t("check.countedLess.title", { name })} onClose={onClose} surface="card">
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
          <h2 className="app-display text-[22px] leading-tight text-ink">
            {t("check.countedLess.title", { name })}
          </h2>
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
          fewer={t("check.countedLess.fewer")}
          more={t("check.countedLess.more")}
        />
      </div>

      <div className="flex flex-col gap-2 pt-1">
        <button
          type="button"
          onClick={() => onConfirm(remaining)}
          className="pressable flex min-h-14 items-center justify-center rounded-2xl bg-brand text-[17px] font-extrabold text-white"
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

function BigButton({
  icon,
  label,
  className,
  onClick,
}: {
  icon: IconName;
  label: string;
  className: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`check-answer pressable flex min-h-[clamp(72px,11dvh,96px)] min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-[20px] border text-base font-extrabold shadow-xs [overflow-wrap:anywhere] ${className}`}
    >
      <Icon name={icon} size={28} strokeWidth={2.5} />
      {label}
    </button>
  );
}
