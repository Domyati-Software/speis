import { createFileRoute, Link, useCanGoBack, useRouter } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { takeOutCommand, undoCommand } from "../../../data/commands";
import { useCommands, useFoodMap, useHousehold, useStock } from "../../../data/queries";
import {
  type AnswerEffect,
  type CheckSession,
  canRestoreUndo,
  createCheckSession,
  type GoneLot,
  planAnswer,
  resolveLiveCursor,
} from "../../../ui/checkSession";
import {
  type CheckScope,
  type DriftReason,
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
  LevelBars,
  Tile,
  useBadge,
  useLanguage,
  useLotName,
  useToday,
} from "../../../ui/parts";
import { countLabel, showsTimes } from "../../../ui/StockCard";
import { useToast } from "../../../ui/toast";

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
    <div className="mx-auto flex min-h-dvh max-w-xl flex-col gap-4 bg-canvas px-4 pt-[max(16px,env(safe-area-inset-top))] pb-[max(24px,env(safe-area-inset-bottom))]">
      <div className="flex items-center justify-between">
        <button
          type="button"
          aria-label={t("check.close")}
          onClick={onClose}
          className="pressable flex size-11 items-center justify-center rounded-full bg-track text-ink-3"
        >
          <Icon name="close" size={22} />
        </button>
        <h1 className="app-display text-center text-xl text-brand-ink sm:text-[26px]">{title}</h1>
        <span className="min-w-11 text-right text-[15px] font-extrabold text-brand-ink">
          {progressLabel}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={t("check.progress")}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        className="h-2 overflow-hidden rounded bg-line"
      >
        <div
          className="h-full rounded bg-brand transition-[width] duration-200"
          style={{ width: `${total ? (done / total) * 100 : 0}%` }}
        />
      </div>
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

  const answer = (kind: "still" | "less" | "gone") => {
    if (!current) return;
    const previous = session;
    const { command, next, effect } = planAnswer(previous, done, current.item, kind);
    send(command);
    update(next);
    if (effect.kind === "still") return;

    const label = lotName(current.item, current.item.variant);
    toast({
      message: answerToastMessage(t, label, current.item, effect),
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
          <div className="flex justify-center">
            <span className="inline-flex items-center rounded-full bg-chip px-3 py-1 text-xs font-extrabold text-chip-ink">
              {current.item.location.name} · {locationRemaining}
            </span>
          </div>
          <div className="relative h-[min(440px,52dvh)]">
            <div
              aria-hidden="true"
              className="absolute inset-x-6 top-6 -bottom-4 rounded-[28px] bg-line"
            />
            <div
              aria-hidden="true"
              className="absolute inset-x-3 top-3 -bottom-2 rounded-[28px] bg-track"
            />
            <CheckCard key={current.item.id} item={current.item} reason={current.reason} />
          </div>
          <div className="mt-2 flex gap-2.5">
            <BigButton
              icon="check"
              label={t("check.still")}
              className="bg-brand text-white"
              onClick={() => answer("still")}
            />
            <BigButton
              icon="down"
              label={t("check.less")}
              className="bg-[#fcebcc] text-[#6b4100]"
              onClick={() => answer("less")}
            />
            <BigButton
              icon="close"
              label={t("check.gone")}
              className="border-bar-off bg-card text-ink-3"
              onClick={() => answer("gone")}
            />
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
        <div className="flex h-[min(440px,52dvh)] flex-col items-center justify-center gap-3 rounded-[28px] bg-card p-6 text-center">
          <span className="flex size-[88px] items-center justify-center rounded-full bg-brand-soft text-brand-ink">
            <Icon name="check" size={44} />
          </span>
          <h2 className="m-0 text-[26px] font-extrabold">{t("check.nothingTitle")}</h2>
          <p className="m-0 max-w-[320px] text-[15px] text-ink-2">{t("check.nothingBody")}</p>
          {checkScope !== "all" && (
            <FullCheckLink
              householdId={householdId}
              className="pressable mt-2 inline-flex min-h-11 items-center rounded-full bg-brand-soft px-4 text-sm font-extrabold text-brand-ink no-underline"
            />
          )}
        </div>
      )}

      {current && (
        <div className="flex flex-col items-center gap-2">
          <button
            type="button"
            onClick={skip}
            className="pressable inline-flex min-h-11 items-center gap-1.5 rounded-full border-[1.5px] border-line bg-card px-5 text-[15px] font-extrabold text-ink-3 shadow-[0_1px_2px_rgba(30,38,33,.06)]"
          >
            {t("check.skip")}
            <Icon name="chevronRight" size={18} />
          </button>
          <Link
            to="/h/$householdId/add"
            params={{ householdId }}
            className="pressable inline-flex min-h-11 items-center gap-1.5 rounded-xl px-3 text-[15px] font-extrabold text-brand-ink no-underline"
          >
            <Icon name="plus" size={18} />
            {t("check.addMissing")}
          </Link>
        </div>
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

function FullCheckLink({ householdId, className }: { householdId: string; className: string }) {
  const { t } = useTranslation();
  return (
    <Link
      to="/h/$householdId/check"
      params={{ householdId }}
      search={{ scope: "all" }}
      className={className}
    >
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
      show: true,
    },
    {
      label: t("flows.check.corrected"),
      count: session.corrected,
      className: "bg-[#fcebcc] text-[#6b4100]",
      show: session.corrected > 0,
    },
    {
      label: t("flows.check.gone"),
      count: session.gone.length,
      className: "bg-track text-ink-3",
      show: true,
    },
    {
      label: t("flows.check.skipped"),
      count: session.skipped,
      className: "bg-chip text-chip-ink",
      show: session.skipped > 0,
    },
    {
      label: t("flows.check.added"),
      count: added,
      className: "bg-[var(--tb)] text-[var(--tf)]",
      show: added > 0 || (session.corrected === 0 && session.skipped === 0),
    },
  ].filter((stat) => stat.show);

  return (
    <>
      <div className="flex flex-col items-center gap-2.5 px-3 pt-3.5 text-center">
        <span
          aria-hidden="true"
          className="flex size-24 items-center justify-center rounded-full bg-brand-soft text-brand-ink"
        >
          <Icon name="check" size={48} />
        </span>
        <h2 className="app-display text-[28px] text-brand-ink">{t("check.doneTitle")}</h2>
        <p className="m-0 max-w-[300px] text-[15px] text-ink-2">{took}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {stats.map((stat) => (
          <div
            key={stat.label}
            data-tile="blue"
            className={`flex min-w-[84px] flex-1 flex-col items-center gap-0.5 rounded-2xl px-1.5 py-3 ${stat.className}`}
          >
            <span className="text-[28px] font-extrabold leading-tight">{stat.count}</span>
            <span className="text-[13px] font-extrabold">{stat.label}</span>
          </div>
        ))}
      </div>
      {session.gone.length > 0 && (
        <section className="flex flex-col gap-1.5">
          <h3 className="mx-1 my-0 text-[13px] font-extrabold uppercase tracking-[0.04em] text-ink-3">
            {t("flows.check.goneTitle", { count: session.gone.length })}
          </h3>
          <div className="overflow-hidden rounded-2xl bg-card">
            {session.gone.map((lot) => {
              const label = lotName(lot.item, lot.item.variant);
              return (
                <div
                  key={lot.item.id}
                  className="flex min-h-16 items-center gap-3 border-divider border-t px-3.5 first:border-t-0"
                >
                  <Tile
                    short={lot.item.short}
                    icon={lot.item.icon}
                    variant={lot.item.variant}
                    tile={lot.item.tile}
                    size="md"
                    homemade={lot.item.homemade}
                  />
                  <span className="min-w-0 flex-1 line-clamp-2 break-words font-bold leading-snug hyphens-auto">
                    {label}
                  </span>
                  <fieldset
                    aria-label={t("flows.check.whatHappened", { name: label })}
                    className="m-0 flex shrink-0 gap-[3px] rounded-xl border-0 bg-track p-[3px]"
                  >
                    {(["eaten", "discarded"] as const).map((outcome) => (
                      <button
                        key={outcome}
                        type="button"
                        aria-pressed={lot.outcome === outcome}
                        onClick={() => onReclassify(lot, outcome)}
                        className={`min-h-9 rounded-[9px] px-2.5 text-[13px] font-extrabold ${lot.outcome === outcome ? "bg-thumb text-brand-ink shadow-[0_1px_3px_rgba(30,38,33,.14)]" : "text-ink-3"}`}
                      >
                        {t(`actions.${outcome}`)}
                      </button>
                    ))}
                  </fieldset>
                </div>
              );
            })}
          </div>
          <p className="mx-1 my-0 text-[13px] font-semibold text-ink-2">
            {t("flows.check.optional")}
          </p>
        </section>
      )}
      <div className="mt-auto flex flex-col gap-2">
        <Link
          to="/h/$householdId"
          params={{ householdId }}
          replace
          className="pressable flex min-h-14 items-center justify-center rounded-[18px] bg-brand text-[17px] font-extrabold text-white no-underline"
        >
          {t("flows.check.back")}
        </Link>
        {scope !== "all" && (
          <FullCheckLink
            householdId={householdId}
            className="pressable flex min-h-11 items-center justify-center rounded-xl text-[15px] font-extrabold text-brand-ink no-underline"
          />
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

function CheckCard({ item, reason }: { item: StockItem; reason: DriftReason }) {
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
    <article className="absolute inset-0 flex flex-col items-center justify-center gap-3.5 rounded-[28px] bg-card p-6 text-center shadow-[0_8px_24px_rgba(30,38,33,.10)] animate-[toast-in_180ms_ease-out]">
      <Tile
        short={item.short}
        icon={item.icon}
        variant={item.variant}
        tile={item.tile}
        size="card"
        homemade={item.homemade}
        count={showsTimes(item) ? item.units : undefined}
      />
      <h2 className="m-0 text-[28px] font-extrabold">{name}</h2>
      {why && (
        <p className="m-0 max-w-[300px] rounded-full bg-brand-soft px-3 py-1 text-[13px] font-bold text-brand-ink">
          {why}
        </p>
      )}
      <span className="inline-flex items-center gap-2.5 text-[15px] font-bold text-ink-3">
        {item.counted ? (
          countLabel(t, item)
        ) : (
          <>
            <LevelBars level={item.level} large />
            {t(`level.${item.level}`)}
          </>
        )}
      </span>
      <span className="text-sm font-semibold text-ink-2">
        {[item.location.name, state, expiry].filter(Boolean).join(" · ")}
      </span>
      {item.addedBy && (
        <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-ink-2">
          {t("check.addedBy")} <Avatar member={item.addedBy} size={22} />
        </span>
      )}
    </article>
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
      className={`pressable flex min-h-[88px] flex-1 flex-col items-center justify-center gap-1.5 rounded-[20px] border-2 border-transparent text-base font-extrabold ${className}`}
    >
      <Icon name={icon} size={26} />
      {label}
    </button>
  );
}
