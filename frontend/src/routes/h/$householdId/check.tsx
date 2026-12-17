import { createFileRoute, Link, useCanGoBack, useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  confirmCommand,
  goneCommand,
  setLevelCommand,
  takeOutCommand,
  undoCommand,
} from "../../../data/commands";
import { useCommands, useStock } from "../../../data/queries";
import type { Command } from "../../../data/speis";
import { Icon, type IconName } from "../../../ui/Icon";
import {
  formatDayMonth,
  isUnsure,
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

type CheckSearch = { unsure?: boolean };

export const Route = createFileRoute("/h/$householdId/check")({
  validateSearch: (search: Record<string, unknown>): CheckSearch =>
    search.unsure === true || search.unsure === "true" ? { unsure: true } : {},
  component: FridgeCheck,
});

const LOWER: Record<Level, Level | null> = { full: "half", half: "low", low: null };

type Outcome = "gone" | "eaten" | "discarded";
type GoneLot = { item: StockItem; commandId: string; outcome: Outcome };

/** One run through the fridge. It survives a detour to the add screen for something missing. */
type CheckSession = {
  queue: StockItem[];
  before: ReadonlySet<string>;
  done: number;
  confirmed: number;
  gone: GoneLot[];
  startedAt: number;
  finishedAt: number | null;
};

const sessions = new Map<string, CheckSession>();

function FridgeCheck() {
  const { t } = useTranslation();
  const { householdId } = Route.useParams();
  const { unsure = false } = Route.useSearch();
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const today = useToday();
  const stock = useStock(householdId);
  const { send, undo } = useCommands(householdId);
  const toast = useToast();
  const lotName = useLotName();
  const sessionKey = `${householdId}:${unsure ? "unsure" : "fridge"}`;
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
    if (closingRef.current || session || !stock.data) return;
    const queue = stock.data
      .filter((item) => (unsure ? isUnsure(item, today) : item.location.kind === "fridge"))
      .sort((a, b) => (a.confirmedOn < b.confirmedOn ? -1 : a.confirmedOn > b.confirmedOn ? 1 : 0));
    const next: CheckSession = {
      queue,
      before: new Set(stock.data.map((item) => item.id)),
      done: 0,
      confirmed: 0,
      gone: [],
      startedAt: Date.now(),
      finishedAt: queue.length === 0 ? Date.now() : null,
    };
    sessions.set(sessionKey, next);
    setSession(next);
  }, [session, stock.data, unsure, today, sessionKey]);

  // Clear finished or empty sessions on unmount (including browser Back) so re-entering starts fresh.
  useEffect(() => {
    return () => {
      const active = sessionRef.current;
      if (!active || active.finishedAt !== null || active.queue.length === 0) {
        sessions.delete(sessionKey);
      }
    };
  }, [sessionKey]);

  const lots = session?.queue ?? null;
  const current = session ? lots?.[session.done] : undefined;
  const total = lots?.length ?? 0;
  const done = session?.done ?? 0;

  const close = () => {
    closingRef.current = true;
    sessions.delete(sessionKey);
    if (canGoBack) router.history.back();
    else void router.navigate({ to: "/h/$householdId/inventory", params: { householdId } });
  };

  const answer = (kind: "still" | "less" | "gone") => {
    if (!current || !session) return;
    // A lot counted by the piece has no level: less is one piece fewer.
    const lower = current.counted ? null : LOWER[current.level];
    const next = { ...session, done: session.done + 1 };
    let commands: Command[];
    if (kind === "still") {
      commands = [confirmCommand(current)];
      next.confirmed += 1;
    } else if (kind === "less" && lower) {
      commands = [setLevelCommand(current, lower), confirmCommand(current)];
      next.confirmed += 1;
    } else if (kind === "less") {
      commands = [takeOutCommand(current, "eaten", 1)];
      if (current.units > 1) {
        commands.push(confirmCommand(current));
        next.confirmed += 1;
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
        kind === "gone"
          ? t("check.goneDone", { name: label })
          : lower
            ? t("check.lessDone", { name: label, level: t(`level.${lower}`).toLowerCase() })
            : current.counted && remaining > 0
              ? t("check.lessCounted", {
                  name: label,
                  left: countLabel(t, { ...current, units: remaining }),
                })
              : t("actions.done.eaten", { name: label }),
      undo: () => {
        for (const command of commands) undo(command.id);
        update(session);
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
          {t(unsure ? "check.unsureTitle" : "check.title")}
        </h1>
        <span className="min-w-11 text-right text-[15px] font-extrabold text-brand-ink">
          {lots && current ? `${done + 1}/${total}` : total > 0 ? t("common.done") : ""}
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

      {!lots ? (
        <div className="h-[440px] animate-skeleton rounded-[28px] bg-card" />
      ) : current ? (
        <>
          <div className="relative h-[min(440px,52dvh)]">
            <div
              aria-hidden="true"
              className="absolute inset-x-6 top-6 -bottom-4 rounded-[28px] bg-line"
            />
            <div
              aria-hidden="true"
              className="absolute inset-x-3 top-3 -bottom-2 rounded-[28px] bg-track"
            />
            <CheckCard key={current.id} item={current} />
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
        <CheckDone session={session} added={added} onReclassify={reclassify} />
      ) : (
        <div className="flex h-[min(440px,52dvh)] flex-col items-center justify-center gap-3 rounded-[28px] bg-card p-6 text-center">
          <span className="flex size-[88px] items-center justify-center rounded-full bg-brand-soft text-brand-ink">
            <Icon name="check" size={44} />
          </span>
          <h2 className="m-0 text-[26px] font-extrabold">{t("check.nothingTitle")}</h2>
          <p className="m-0 text-[15px] text-ink-2">{t("check.nothingBody")}</p>
        </div>
      )}

      {current && (
        <Link
          to="/h/$householdId/add"
          params={{ householdId }}
          className="inline-flex min-h-11 items-center gap-1.5 self-center rounded-xl px-2 text-[15px] font-extrabold text-brand-ink no-underline"
        >
          <Icon name="plus" size={18} />
          {t("check.addMissing")}
        </Link>
      )}
    </div>
  );
}

function CheckDone({
  session,
  added,
  onReclassify,
}: {
  session: CheckSession;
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
    { label: t("flows.check.gone"), count: session.gone.length, className: "bg-track text-ink-3" },
    { label: t("flows.check.added"), count: added, className: "bg-[var(--tb)] text-[var(--tf)]" },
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
      <div className="flex gap-2">
        {stats.map((stat) => (
          <div
            key={stat.label}
            data-tile="blue"
            className={`flex flex-1 flex-col items-center gap-0.5 rounded-2xl px-1.5 py-3 ${stat.className}`}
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
      <Link
        to="/h/$householdId"
        params={{ householdId }}
        replace
        className="pressable mt-auto flex min-h-14 items-center justify-center rounded-[18px] bg-brand text-[17px] font-extrabold text-white"
      >
        {t("flows.check.back")}
      </Link>
    </>
  );
}

function CheckCard({ item }: { item: StockItem }) {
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
  return (
    <article className="absolute inset-0 flex flex-col items-center justify-center gap-3.5 rounded-[28px] bg-card p-6 text-center shadow-[0_8px_24px_rgba(30,38,33,.10)] motion-safe:animate-[toast-in_180ms_ease-out]">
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
