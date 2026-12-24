import { createFileRoute, useCanGoBack, useRouter } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { takeOutCommand, undoCommand } from "../../../data/commands";
import { useCommands, useFoodMap, useHousehold, useStock } from "../../../data/queries";
import {
  answerToastMessage,
  CheckActions,
  CheckCard,
  CheckDone,
  CheckShell,
  CountedLessSheet,
  FullCheckLink,
  offersFullCheck,
} from "../../../ui/CheckParts";
import {
  type AnswerChoice,
  type CheckSession,
  createCheckSession,
  type GoneLot,
  hasSessionAnswer,
  planAnswer,
  planCountedLess,
  planSkip,
  reclassifySessionAnswer,
  resolveLiveCursor,
  stepBack,
  undoSessionAnswer,
} from "../../../ui/checkSession";
import {
  type CheckScope,
  expectedCountedLeft,
  skippedLotIds,
  smartQueue,
  snoozeLot,
  unsnoozeLot,
} from "../../../ui/drift";
import { haptic } from "../../../ui/haptics";
import type { FoodChoice, Household, IsoDate, Location, StockItem } from "../../../ui/model";
import { EmptyState, useLotName, useToday } from "../../../ui/parts";
import { SheetToast, useDismissToast, useRestockActions, useToast } from "../../../ui/toast";

type CheckSearch = { unsure?: boolean; scope?: "all"; location?: string };

type CountedSheetBasis = {
  id: string;
  units: number;
  counted: boolean;
  confirmedAt: string;
};

type RunRecord = {
  session: CheckSession;
  pendingReversal: boolean;
};

export const Route = createFileRoute("/h/$householdId/check")({
  validateSearch: (search: Record<string, unknown>): CheckSearch => ({
    ...(search.unsure === true || search.unsure === "true" ? { unsure: true } : {}),
    ...(search.scope === "all" ? { scope: "all" } : {}),
    ...(typeof search.location === "string" && search.location
      ? { location: search.location }
      : {}),
  }),
  component: FridgeCheck,
});

const runStore = new Map<string, RunRecord>();
const runListeners = new Map<string, Set<() => void>>();

function notifyRun(sessionKey: string) {
  const listeners = runListeners.get(sessionKey);
  if (!listeners) return;
  for (const listener of listeners) listener();
}

function subscribeRun(sessionKey: string, listener: () => void): () => void {
  let listeners = runListeners.get(sessionKey);
  if (!listeners) {
    listeners = new Set();
    runListeners.set(sessionKey, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners?.delete(listener);
    if (listeners?.size === 0) runListeners.delete(sessionKey);
  };
}

function getRun(sessionKey: string): RunRecord | undefined {
  return runStore.get(sessionKey);
}

function setRun(sessionKey: string, record: RunRecord) {
  runStore.set(sessionKey, record);
  notifyRun(sessionKey);
}

function deleteRun(sessionKey: string) {
  if (!runStore.delete(sessionKey)) return;
  notifyRun(sessionKey);
}

function FridgeCheck() {
  const { t } = useTranslation();
  const { householdId } = Route.useParams();
  const { unsure = false, scope, location } = Route.useSearch();
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const today = useToday();
  const stock = useStock(householdId);
  const foods = useFoodMap(householdId);
  const household = useHousehold(householdId).data;
  // A place that is gone, in an old link, gets the usual check.
  const place = household?.locations.find((each) => each.id === location);
  const checkScope: CheckScope = place
    ? "place"
    : scope === "all"
      ? "all"
      : unsure
        ? "unsure"
        : "smart";
  const sessionKey = `${householdId}:${checkScope}${place ? `:${place.id}` : ""}`;
  const title = place
    ? t("check.placeTitle", { place: place.name })
    : t(checkScope === "unsure" ? "check.unsureTitle" : "check.title");

  const navigateBack = () => {
    if (canGoBack) router.history.back();
    else void router.navigate({ to: "/h/$householdId/inventory", params: { householdId } });
  };

  if (!stock.data || !foods || !household) {
    return (
      <CheckShell title={title} progressLabel="" done={0} total={0} onClose={navigateBack}>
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
      place={place}
      title={title}
      today={today}
      stock={stock.data}
      foods={foods}
      household={household}
      onNavigateBack={navigateBack}
    />
  );
}

function CheckRunner({
  sessionKey,
  householdId,
  checkScope,
  place,
  title,
  today,
  stock,
  foods,
  household,
  onNavigateBack,
}: {
  sessionKey: string;
  householdId: string;
  checkScope: CheckScope;
  /** The one place a `place` check is about. */
  place?: Location;
  title: string;
  today: IsoDate;
  stock: readonly StockItem[];
  foods: ReadonlyMap<string, FoodChoice>;
  household: Household;
  onNavigateBack: () => void;
}) {
  const { t } = useTranslation();
  const { send, undo } = useCommands(householdId);
  const toast = useToast();
  const dismissToast = useDismissToast();
  const restock = useRestockActions(householdId);
  const lotName = useLotName();

  const newRun = (): RunRecord => ({
    session: createCheckSession(
      smartQueue(
        stock,
        foods,
        household.locations,
        today,
        checkScope,
        skippedLotIds(householdId, today),
        place?.id,
      ),
      stock.map((item) => item.id),
    ),
    pendingReversal: false,
  });

  const initialRef = useRef<RunRecord | null>(null);
  if (!initialRef.current) {
    const saved = getRun(sessionKey);
    if (saved && saved.session.finishedAt === null && saved.session.slots.length > 0) {
      initialRef.current = saved;
    } else {
      const created = newRun();
      runStore.set(sessionKey, created);
      initialRef.current = created;
    }
  }

  const subscribe = useCallback(
    (listener: () => void) => subscribeRun(sessionKey, listener),
    [sessionKey],
  );
  const snapshot = useCallback(() => getRun(sessionKey), [sessionKey]);
  const record = useSyncExternalStore(subscribe, snapshot) ?? initialRef.current;
  const { session, pendingReversal } = record;

  // A run with nothing to check is a guess from the copy of the stock the phone held when the
  // check opened. After a tap on a reminder that copy can be days old, so stock that arrives
  // later starts the run.
  const empty = session.slots.length === 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only new stock can fill an empty run
  useEffect(() => {
    if (!empty) return;
    const fresh = newRun();
    if (fresh.session.slots.length > 0) setRun(sessionKey, fresh);
  }, [empty, stock, foods]);

  const [countedSheet, setCountedSheet] = useState<CountedSheetBasis | null>(null);
  const closingRef = useRef(false);

  const updateSession = (next: CheckSession) => {
    setRun(sessionKey, { session: next, pendingReversal: false });
  };

  const liveStock = useMemo(() => new Map(stock.map((item) => [item.id, item])), [stock]);
  const cursor = useMemo(
    () =>
      session.finishedAt === null
        ? resolveLiveCursor(session.slots, session.done, liveStock)
        : { done: session.done, current: null, locationRemaining: 0 },
    [session.finishedAt, session.slots, session.done, liveStock],
  );

  // Live multi-member skip: persist cursor advancement past lots removed or confirmed externally,
  // but never while an async local undo/cancellation is still settling.
  useEffect(() => {
    if (pendingReversal || session.finishedAt !== null || cursor.done === session.done) return;
    const next: CheckSession = {
      ...session,
      done: cursor.done,
      finishedAt: cursor.done >= session.slots.length ? Date.now() : null,
    };
    setRun(sessionKey, { session: next, pendingReversal: false });
  }, [pendingReversal, session, cursor.done, sessionKey]);

  // Clear finished, empty, or closed runs on unmount so re-entering starts fresh.
  useEffect(() => {
    return () => {
      const active = getRun(sessionKey);
      if (!active) return;
      if (
        closingRef.current ||
        (!active.pendingReversal &&
          (active.session.finishedAt !== null || active.session.slots.length === 0))
      ) {
        deleteRun(sessionKey);
      }
    };
  }, [sessionKey]);

  const { done, current, locationRemaining } = cursor;
  const total = session.slots.length;
  const currentFood = current ? foods.get(current.item.foodId) : undefined;
  const currentExpectedLeft = current
    ? expectedCountedLeft(current.item, currentFood, today)
    : null;

  const countedSheetOpen =
    countedSheet !== null &&
    current !== null &&
    current.item.id === countedSheet.id &&
    current.item.units === countedSheet.units &&
    current.item.counted === countedSheet.counted &&
    current.item.confirmedAt === countedSheet.confirmedAt &&
    current.item.units > 1 &&
    currentExpectedLeft !== null &&
    currentFood?.cadenceDays != null;

  // Close the counted editor immediately if live stock changes units, counting mode, or sighting.
  useEffect(() => {
    if (countedSheet !== null && !countedSheetOpen) {
      setCountedSheet(null);
    }
  }, [countedSheet, countedSheetOpen]);

  const close = () => {
    closingRef.current = true;
    deleteRun(sessionKey);
    onNavigateBack();
  };

  const skip = () => {
    if (pendingReversal || !current) return;
    const snooze = snoozeLot(householdId, current.item.id, today);
    updateSession(planSkip(session, done, snooze));
  };

  const reverseAnswer = async (key: string, runId: string, commandId: string) => {
    const active = getRun(key);
    if (!active || active.session.runId !== runId) {
      // Closed run or replaced by another scope: undo stock without touching the new run.
      void undo(commandId).catch(() => undefined);
      return;
    }
    if (active.pendingReversal || !hasSessionAnswer(active.session, commandId)) return;
    setRun(key, { ...active, pendingReversal: true });
    try {
      await undo(commandId);
    } catch {
      const latest = getRun(key);
      if (latest && latest.session.runId === runId) {
        setRun(key, { ...latest, pendingReversal: false });
      }
      return;
    }
    const latest = getRun(key);
    if (!latest || latest.session.runId !== runId) return;
    setRun(key, {
      session: undoSessionAnswer(latest.session, commandId),
      pendingReversal: false,
    });
  };

  const goBack = () => {
    if (pendingReversal) return;
    const result = stepBack(session);
    if (!result) return;
    if (result.step.kind === "skip") {
      unsnoozeLot(householdId, result.step.snooze, today);
      updateSession(result.next);
      return;
    }
    dismissToast(result.step.commandId);
    void reverseAnswer(sessionKey, session.runId, result.step.commandId);
  };

  const applyPlan = (item: StockItem, plan: ReturnType<typeof planAnswer>) => {
    const { command, next, effect } = plan;
    const runId = next.runId;
    // The last answer of a check feels like one: it is done.
    haptic(next.finishedAt === null ? "tap" : "confirm");
    send(command);
    updateSession(next);
    if (effect.kind === "still") return;

    const label = lotName(item, item.variant);
    toast({
      commandId: command.id,
      restock: restock([command]),
      message: answerToastMessage(t, label, item, effect),
      undo: () => {
        void reverseAnswer(sessionKey, runId, command.id);
      },
    });
  };

  const answer = (kind: AnswerChoice) => {
    if (pendingReversal || !current) return;
    if (
      kind === "less" &&
      current.item.counted &&
      current.item.units > 1 &&
      currentExpectedLeft !== null
    ) {
      setCountedSheet({
        id: current.item.id,
        units: current.item.units,
        counted: current.item.counted,
        confirmedAt: current.item.confirmedAt,
      });
      return;
    }
    applyPlan(current.item, planAnswer(session, done, current.item, kind));
  };

  const submitCountedLess = (remaining: number) => {
    if (pendingReversal || !current || !countedSheetOpen) return;
    setCountedSheet(null);
    applyPlan(current.item, planCountedLess(session, done, current.item, remaining));
  };

  const reclassify = (lot: GoneLot, outcome: "eaten" | "discarded") => {
    if (pendingReversal || lot.outcome === outcome) return;
    dismissToast(lot.commandId);
    const undoCmd = undoCommand(lot.commandId);
    const command = takeOutCommand(lot.item, outcome, lot.item.units, undoCmd.id);
    send(undoCmd, command);
    updateSession(reclassifySessionAnswer(session, lot.commandId, command.id, outcome));
  };

  const added = stock.filter(
    (item) => !session.before.has(item.id) && item.addedOn === today && item.openedOn === null,
  ).length;

  const announcement = current
    ? `${lotName(current.item, current.item.variant)}, ${done + 1} / ${total}`
    : total > 0
      ? t("check.doneTitle")
      : "";

  const onStepBack = session.history.length > 0 ? goBack : undefined;

  const countedOverlay =
    countedSheetOpen && current && currentFood && currentExpectedLeft !== null ? (
      <CountedLessSheet
        key={`${current.item.id}:${current.item.units}`}
        item={current.item}
        food={currentFood}
        expectedLeft={currentExpectedLeft}
        onConfirm={submitCountedLess}
        onClose={() => setCountedSheet(null)}
      />
    ) : null;

  return (
    <CheckShell
      title={title}
      progressLabel={current ? `${done + 1}/${total}` : total > 0 ? t("common.done") : ""}
      done={done}
      total={total}
      onClose={close}
      inert={countedSheetOpen}
      overlay={countedOverlay}
    >
      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </p>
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
            <CheckActions
              householdId={householdId}
              item={current.item}
              onAnswer={answer}
              onStepBack={onStepBack}
              onSkip={skip}
            />
          </div>
        </>
      ) : total > 0 ? (
        <CheckDone
          householdId={householdId}
          session={session}
          scope={checkScope}
          place={place?.name}
          added={added}
          onStepBack={onStepBack}
          onReclassify={reclassify}
        />
      ) : (
        <EmptyState
          icon="fridgeCheck"
          title={t("check.nothingTitle")}
          body={place ? t("check.placeNothing", { place: place.name }) : t("check.nothingBody")}
        >
          {offersFullCheck(checkScope) && <FullCheckLink householdId={householdId} />}
        </EmptyState>
      )}
    </CheckShell>
  );
}
