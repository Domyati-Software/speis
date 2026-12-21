import { createFileRoute, Link, useCanGoBack, useRouter } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { takeOutCommand, undoCommand } from "../../../data/commands";
import { useCommands, useFoodMap, useHousehold, useStock } from "../../../data/queries";
import {
  answerToastMessage,
  BigButton,
  CheckCard,
  CheckDone,
  CheckShell,
  CountedLessSheet,
  FullCheckLink,
} from "../../../ui/CheckParts";
import {
  type CheckSession,
  canRestoreUndo,
  createCheckSession,
  type GoneLot,
  type Outcome,
  planAnswer,
  planCountedLess,
  planSkip,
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
import { Icon } from "../../../ui/Icon";
import {
  type FoodChoice,
  type Household,
  type IsoDate,
  isLiquid,
  type StockItem,
} from "../../../ui/model";
import { EmptyState, useLotName, useToday } from "../../../ui/parts";
import { SheetToast, useToast } from "../../../ui/toast";

type CheckSearch = { unsure?: boolean; scope?: "all" };

type CountedSheetBasis = {
  id: string;
  units: number;
  counted: boolean;
  confirmedAt: string;
};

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

  const [countedSheet, setCountedSheet] = useState<CountedSheetBasis | null>(null);

  const closingRef = useRef(false);
  const mountedRef = useRef(true);
  const undoneByBackRef = useRef(new Set<string>());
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
    sessions.delete(sessionKey);
    onNavigateBack();
  };

  const skip = () => {
    if (!current) return;
    const previousSnoozeUntil = snoozeLot(householdId, current.item.id, today);
    update(planSkip(session, done, current.item.id, previousSnoozeUntil));
  };

  const goBack = () => {
    const result = stepBack(session);
    if (!result) return;
    if (result.step.kind === "answer") {
      undoneByBackRef.current.add(result.step.commandId);
      undo(result.step.commandId);
    } else {
      unsnoozeLot(householdId, result.step.lotId, today, result.step.previousSnoozeUntil);
    }
    update(result.next);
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
        if (undoneByBackRef.current.has(command.id)) return;
        undo(command.id);
        const active = sessions.get(sessionKey) ?? null;
        if (!mountedRef.current || !active || active.runId !== previous.runId) return;
        if (canRestoreUndo(active, previous.runId, next.transition)) {
          update({ ...previous, done, finishedAt: null });
        } else {
          update(undoSessionAnswer(active, command.id));
        }
      },
    });
  };

  const answer = (kind: "still" | "less" | Outcome) => {
    if (!current) return;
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
    applyPlan(session, current.item, planAnswer(session, done, current.item, kind));
  };

  const submitCountedLess = (remaining: number) => {
    if (!current || !countedSheetOpen) return;
    setCountedSheet(null);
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
      history: session.history.map((entry) =>
        entry.kind === "answer" && entry.commandId === lot.commandId
          ? { ...entry, commandId: command.id }
          : entry,
      ),
    });
  };

  const added = stock.filter(
    (item) => !session.before.has(item.id) && item.addedOn === today && item.openedOn === null,
  ).length;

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
      title={t(checkScope === "unsure" ? "check.unsureTitle" : "check.title")}
      progressLabel={current ? `${done + 1}/${total}` : total > 0 ? t("common.done") : ""}
      done={done}
      total={total}
      onClose={close}
      inert={countedSheetOpen}
      overlay={countedOverlay}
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
            <div className="flex flex-col gap-2">
              <div className="flex gap-2">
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
              </div>
              <div className="flex gap-2">
                <BigButton
                  compact
                  icon={isLiquid(current.item) ? "drink" : "utensils"}
                  label={t(isLiquid(current.item) ? "actions.drunk" : "actions.eaten")}
                  className="border-green-line/30 bg-brand-soft text-brand-ink"
                  onClick={() => answer("eaten")}
                />
                <BigButton
                  compact
                  icon="bin"
                  label={t("actions.discarded")}
                  className="border-danger/30 bg-danger/10 text-danger-ink dark:bg-danger/15"
                  onClick={() => answer("discarded")}
                />
                <BigButton
                  compact
                  icon="question"
                  label={t("check.unknown")}
                  className="border-line bg-card text-ink-3"
                  onClick={() => answer("gone")}
                />
              </div>
            </div>
          </div>
        </>
      ) : total > 0 ? (
        <CheckDone
          householdId={householdId}
          session={session}
          scope={checkScope}
          added={added}
          canGoBack={session.history.length > 0}
          onStepBack={goBack}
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
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            {session.history.length > 0 && (
              <button
                type="button"
                onClick={goBack}
                className="check-answer pressable inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-card pr-5 pl-4 text-[15px] font-extrabold text-ink-3 shadow-xs pointer-hover:border-green-line"
              >
                <Icon name="back" size={18} />
                {t("check.previous")}
              </button>
            )}
            <button
              type="button"
              onClick={skip}
              className="check-answer pressable inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-card pr-4 pl-5 text-[15px] font-extrabold text-ink-3 shadow-xs pointer-hover:border-green-line"
            >
              {t("check.skip")}
              <Icon name="chevronRight" size={18} />
            </button>
          </div>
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
    </CheckShell>
  );
}
