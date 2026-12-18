import { createFileRoute, Link, useCanGoBack, useRouter } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  checkStockCommand,
  confirmCommand,
  goneCommand,
  lotEdit,
  setLevelCommand,
  takeOutCommand,
  undoCommand,
} from "../../../data/commands";
import { useCommands, useFoodMap, useHousehold, useStock } from "../../../data/queries";
import type { Command } from "../../../data/speis";
import {
  type CheckScope,
  type DriftReason,
  type SmartCheckEntry,
  skippedLotIds,
  smartQueue,
  snoozeLot,
} from "../../../ui/drift";
import { Icon, type IconName } from "../../../ui/Icon";
import {
  formatDayMonth,
  type IsoDate,
  type Language,
  type Level,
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

const LOWER: Record<Level, Level | null> = { full: "half", half: "low", low: null };

type Outcome = "gone" | "eaten" | "discarded";
type GoneLot = { item: StockItem; commandId: string; outcome: Outcome };

/** One run through the fridge. It survives a detour to the add screen for something missing. */
type CheckSession = {
  queue: SmartCheckEntry[];
  before: ReadonlySet<string>;
  done: number;
  confirmed: number;
  corrected: number;
  skipped: number;
  gone: GoneLot[];
  startedAt: number;
  finishedAt: number | null;
};

const sessions = new Map<string, CheckSession>();

function isResolvedLive(
  entry: SmartCheckEntry,
  liveStock: ReadonlyMap<string, StockItem>,
): boolean {
  const live = liveStock.get(entry.item.id);
  return !live || live.confirmedOn > entry.item.confirmedOn;
}

function nextActiveIndex(
  queue: readonly SmartCheckEntry[],
  from: number,
  liveStock: ReadonlyMap<string, StockItem>,
): number {
  let index = from;
  while (index < queue.length) {
    const entry = queue[index];
    if (!entry || !isResolvedLive(entry, liveStock)) break;
    index += 1;
  }
  return index;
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
  const { send, undo } = useCommands(householdId);
  const toast = useToast();
  const lotName = useLotName();
  const sessionKey = `${householdId}:${checkScope}`;
  const [session, setSession] = useState<CheckSession | null>(
    () => sessions.get(sessionKey) ?? null,
  );
  const closingRef = useRef(false);
  const sessionRef = useRef(session);
  sessionRef.current = session;

  const update = (next: CheckSession | null) => {
    if (next) sessions.set(sessionKey, next);
    else sessions.delete(sessionKey);
    setSession(next);
  };

  useEffect(() => {
    setSession(sessions.get(sessionKey) ?? null);
  }, [sessionKey]);

  useEffect(() => {
    if (closingRef.current || session || !stock.data || !foods || !household) return;
    const queue = smartQueue(
      stock.data,
      foods,
      household.locations,
      today,
      checkScope,
      skippedLotIds(householdId, today),
    );
    const next: CheckSession = {
      queue,
      before: new Set(stock.data.map((item) => item.id)),
      done: 0,
      confirmed: 0,
      corrected: 0,
      skipped: 0,
      gone: [],
      startedAt: Date.now(),
      finishedAt: queue.length === 0 ? Date.now() : null,
    };
    sessions.set(sessionKey, next);
    setSession(next);
  }, [session, stock.data, foods, household, checkScope, today, householdId, sessionKey]);

  // Live multi-member skip: advance past lots removed or confirmed since this session started.
  useEffect(() => {
    if (!session || session.finishedAt !== null || !stock.data) return;
    const liveStock = new Map(stock.data.map((item) => [item.id, item]));
    const nextDone = nextActiveIndex(session.queue, session.done, liveStock);
    if (nextDone === session.done) return;
    const next: CheckSession = {
      ...session,
      done: nextDone,
      finishedAt: nextDone >= session.queue.length ? Date.now() : null,
    };
    sessions.set(sessionKey, next);
    setSession(next);
  }, [session, stock.data, sessionKey]);

  // Clear finished or empty sessions on unmount (including browser Back) so re-entering starts fresh.
  useEffect(() => {
    return () => {
      const active = sessionRef.current;
      if (!active || active.finishedAt !== null || active.queue.length === 0) {
        sessions.delete(sessionKey);
      }
    };
  }, [sessionKey]);

  const liveStock = stock.data ? new Map(stock.data.map((item) => [item.id, item])) : null;
  const entries = session?.queue ?? null;
  const done =
    session && liveStock && session.finishedAt === null
      ? nextActiveIndex(session.queue, session.done, liveStock)
      : (session?.done ?? 0);
  const currentEntry = session ? entries?.[done] : undefined;
  const current = currentEntry?.item;
  const total = entries?.length ?? 0;

  let locationRemaining = 0;
  if (entries && current) {
    for (let i = done; i < entries.length; i++) {
      if (entries[i]?.item.location.id !== current.location.id) break;
      locationRemaining += 1;
    }
  }

  const close = () => {
    closingRef.current = true;
    sessions.delete(sessionKey);
    if (canGoBack) router.history.back();
    else void router.navigate({ to: "/h/$householdId/inventory", params: { householdId } });
  };

  const skip = () => {
    if (!current || !session) return;
    snoozeLot(householdId, current.id, today);
    const next: CheckSession = {
      ...session,
      done: done + 1,
      skipped: session.skipped + 1,
    };
    if (next.done >= next.queue.length) next.finishedAt = Date.now();
    update(next);
  };

  const answer = (kind: "still" | "less" | "gone") => {
    if (!current || !session) return;
    // A lot counted by the piece has no level: less is one piece fewer.
    const lower = current.counted ? null : LOWER[current.level];
    const next: CheckSession = { ...session, done: done + 1 };
    let commands: Command[];
    if (kind === "still") {
      commands = [confirmCommand(current)];
      next.confirmed += 1;
    } else if (kind === "less" && lower) {
      commands = [setLevelCommand(current, lower)];
      next.corrected += 1;
    } else if (kind === "less") {
      const remaining = current.units - 1;
      const command = checkStockCommand(current.foodId, [lotEdit(current, remaining)]);
      commands = [command];
      if (remaining === 0) {
        next.gone = [...session.gone, { item: current, commandId: command.id, outcome: "gone" }];
      } else {
        next.corrected += 1;
      }
    } else {
      const command = goneCommand(current);
      commands = [command];
      next.gone = [...session.gone, { item: current, commandId: command.id, outcome: "gone" }];
    }
    if (next.done >= next.queue.length) next.finishedAt = Date.now();
    send(...commands);
    update(next);
    if (kind === "still") return;
    const label = lotName(current, current.variant);
    const remaining = current.units - 1;
    toast({
      message:
        kind === "gone" || (!lower && remaining === 0)
          ? t("check.goneDone", { name: label })
          : lower
            ? t("check.lessDone", { name: label, level: t(`level.${lower}`).toLowerCase() })
            : t("check.lessCounted", {
                name: label,
                left: countLabel(t, { ...current, units: remaining }),
              }),
      undo: () => {
        for (const command of commands) undo(command.id);
        update({ ...session, done });
      },
    });
  };

  const reclassify = (lot: GoneLot, outcome: "eaten" | "discarded") => {
    if (!session || lot.outcome === outcome) return;
    const command = takeOutCommand(lot.item, outcome, lot.item.units);
    send(undoCommand(lot.commandId), command);
    update({
      ...session,
      gone: session.gone.map((g) =>
        g.item.id === lot.item.id ? { ...g, commandId: command.id, outcome } : g,
      ),
    });
  };

  const added = (stock.data ?? []).filter(
    (item) =>
      session !== null &&
      !session.before.has(item.id) &&
      item.addedOn === today &&
      item.openedOn === null,
  ).length;

  return (
    <div className="mx-auto flex min-h-dvh max-w-xl flex-col gap-4 bg-canvas px-4 pt-[max(16px,env(safe-area-inset-top))] pb-[max(24px,env(safe-area-inset-bottom))]">
      <div className="flex items-center justify-between">
        <button
          type="button"
          aria-label={t("check.close")}
          onClick={close}
          className="pressable flex size-11 items-center justify-center rounded-full bg-track text-ink-3"
        >
          <Icon name="close" size={22} />
        </button>
        <h1 className="app-display text-center text-xl text-brand-ink sm:text-[26px]">
          {t(checkScope === "unsure" ? "check.unsureTitle" : "check.title")}
        </h1>
        <span className="min-w-11 text-right text-[15px] font-extrabold text-brand-ink">
          {entries && current ? `${done + 1}/${total}` : total > 0 ? t("common.done") : ""}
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

      {!entries ? (
        <div className="h-[440px] animate-skeleton rounded-[28px] bg-card" />
      ) : currentEntry && current ? (
        <>
          <div className="flex justify-center">
            <span className="inline-flex items-center rounded-full bg-chip px-3 py-1 text-xs font-extrabold text-chip-ink">
              {current.location.name} · {locationRemaining}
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
            <CheckCard key={current.id} entry={currentEntry} />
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
      ) : total > 0 && session ? (
        <CheckDone session={session} scope={checkScope} added={added} onReclassify={reclassify} />
      ) : (
        <div className="flex h-[min(440px,52dvh)] flex-col items-center justify-center gap-3 rounded-[28px] bg-card p-6 text-center">
          <span className="flex size-[88px] items-center justify-center rounded-full bg-brand-soft text-brand-ink">
            <Icon name="check" size={44} />
          </span>
          <h2 className="m-0 text-[26px] font-extrabold">{t("check.nothingTitle")}</h2>
          <p className="m-0 max-w-[320px] text-[15px] text-ink-2">{t("check.nothingBody")}</p>
          {checkScope !== "all" && (
            <Link
              to="/h/$householdId/check"
              params={{ householdId }}
              search={{ scope: "all" }}
              className="pressable mt-2 inline-flex min-h-11 items-center rounded-full bg-brand-soft px-4 text-sm font-extrabold text-brand-ink no-underline"
            >
              {t("check.checkAll")}
            </Link>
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
    </div>
  );
}

function CheckDone({
  session,
  scope,
  added,
  onReclassify,
}: {
  session: CheckSession;
  scope: CheckScope;
  added: number;
  onReclassify: (lot: GoneLot, outcome: "eaten" | "discarded") => void;
}) {
  const { t } = useTranslation();
  const { householdId } = Route.useParams();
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
    ...(session.corrected > 0
      ? [
          {
            label: t("flows.check.corrected"),
            count: session.corrected,
            className: "bg-[#fcebcc] text-[#6b4100]",
          },
        ]
      : []),
    { label: t("flows.check.gone"), count: session.gone.length, className: "bg-track text-ink-3" },
    ...(session.skipped > 0
      ? [
          {
            label: t("flows.check.skipped"),
            count: session.skipped,
            className: "bg-chip text-chip-ink",
          },
        ]
      : []),
    ...(added > 0 || (session.corrected === 0 && session.skipped === 0)
      ? [
          {
            label: t("flows.check.added"),
            count: added,
            className: "bg-[var(--tb)] text-[var(--tf)]",
          },
        ]
      : []),
  ];

  return (
    <>
      <div className="flex flex-col items-center gap-2.5 px-3 pt-3.5 text-center">
        <span
          aria-hidden="true"
          className="flex size-24 items-center justify-center rounded-full bg-brand-soft text-brand"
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
          <Link
            to="/h/$householdId/check"
            params={{ householdId }}
            search={{ scope: "all" }}
            className="pressable flex min-h-11 items-center justify-center rounded-xl text-[15px] font-extrabold text-brand-ink no-underline"
          >
            {t("check.checkAll")}
          </Link>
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

function CheckCard({ entry }: { entry: SmartCheckEntry }) {
  const { item, assessment } = entry;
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
  const why = whyLine(assessment.reason, name, today, t, language);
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
