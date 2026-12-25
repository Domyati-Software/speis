import { Link, useMatch } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useChangeCheckReminder } from "../data/checkReminder";
import { useServerChange } from "../household/parts";
import { mayBeSaved, type Name, type State } from "../ui/changes";
import { Icon } from "../ui/Icon";
import type { IsoDate } from "../ui/model";
import { listMotion } from "../ui/motion";
import { PrimaryButton, useLanguage, useToday } from "../ui/parts";
import { Sheet } from "../ui/Sheet";
import {
  forgetShop,
  formatBookedAt,
  formatQuickDelay,
  MAX_CUSTOM_AHEAD_MS,
  MIN_CUSTOM_AHEAD_MS,
  nextReminderClock,
  parseCustomReminderTime,
  toDatetimeLocal,
  useShopState,
} from "./afterShop";
import { EbonImportList, useEbonImports } from "./EbonImports";
import type { Bought } from "./overlap";
import { ReplacementPrompt } from "./ReplacementPrompt";
import { useAfterShopView } from "./useAfterShop";

const MINUTE = 60 * 1000;
const ACTION = "pressable action-inline";

/**
 * After a receipt was added: steps through the older lots it probably replaced one at a time, and
 * offers the fridge check now, a configurable quick reminder, or a custom time picker. Every
 * answer is one tap, and none is needed: what stays unanswered is asked by the next fridge check.
 * A reminder that is booked shows on Eat soon until it goes out, with a way to cancel it.
 */
export function AfterShopCard({ householdId }: { householdId: string }) {
  const today = useToday();
  const shop = useShopState(householdId, today);
  const onEatSoon = useMatch({
    from: "/h/$householdId/_tabs/",
    shouldThrow: false,
    select: () => true,
  });
  if (!shop && !onEatSoon) return null;
  return <AfterShopCardBody householdId={householdId} today={today} />;
}

function defaultCustomTime(delayMinutes: number): string {
  const base = Date.now() + Math.max(delayMinutes, 120) * MINUTE;
  const rounded = Math.ceil(base / (5 * MINUTE)) * (5 * MINUTE);
  return toDatetimeLocal(new Date(rounded));
}

function PickReminderTimeSheet({
  next,
  delayMinutes,
  busy,
  onClose,
  onBookNext,
  onBookAt,
}: {
  next: string | null;
  delayMinutes: number;
  busy: boolean;
  onClose: () => void;
  onBookNext: () => Promise<State>;
  onBookAt: (at: Date) => Promise<State>;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState(() => defaultCustomTime(delayMinutes));
  const [error, setError] = useState(false);

  const now = new Date();
  const minValue = toDatetimeLocal(new Date(now.getTime() + MIN_CUSTOM_AHEAD_MS));
  const maxValue = toDatetimeLocal(new Date(now.getTime() + MAX_CUSTOM_AHEAD_MS));

  const submitCustom = async () => {
    const chosen = parseCustomReminderTime(value, new Date());
    if (!chosen) {
      setError(true);
      return;
    }
    setError(false);
    if (mayBeSaved(await onBookAt(chosen))) onClose();
  };

  return (
    <Sheet
      title={t("afterShop.pickTimeTitle")}
      subtitle={t("afterShop.pickTimeSubtitle")}
      surface="card"
      onClose={onClose}
    >
      {next && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void onBookNext().then((state) => mayBeSaved(state) && onClose())}
          className="pressable action-secondary action-compact w-full"
        >
          <Icon name="bell" size={18} />
          {t("afterShop.atNext", { time: next })}
        </button>
      )}
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void submitCustom();
        }}
      >
        <label className="flex flex-col gap-1.5">
          <span className="text-note font-extrabold text-ink-2">
            {t("afterShop.pickTimeCustomLabel")}
          </span>
          <span className="field">
            <Icon name="calendar" size={18} />
            <input
              type="datetime-local"
              value={value}
              min={minValue}
              max={maxValue}
              disabled={busy}
              onChange={(event) => {
                setValue(event.target.value);
                setError(false);
              }}
              className="tabular-nums"
            />
          </span>
        </label>
        {error && (
          <p role="alert" className="m-0 text-note font-semibold text-danger-ink">
            {t("afterShop.pickTimeRange")}
          </p>
        )}
        <PrimaryButton type="submit" disabled={busy}>
          {t("afterShop.pickTimeSave")}
        </PrimaryButton>
      </form>
    </Sheet>
  );
}

function AfterShopCardBody({ householdId, today }: { householdId: string; today: IsoDate }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const { me, household, activeShop, view, now } = useAfterShopView(householdId, today);
  const { data: imports } = useEbonImports(householdId, {
    enabled: Boolean(activeShop?.importIds.length),
    refetchOnMount: false,
  });
  const change = useChangeCheckReminder(householdId);
  const server = useServerChange();
  const [busy, setBusy] = useState(false);
  const [pickingTime, setPickingTime] = useState(false);
  const activeBought = activeShop?.bought ?? null;
  const [questionPeak, setQuestionPeak] = useState<{ shop: Bought[] | null; count: number }>({
    shop: activeBought,
    count: 0,
  });

  if (!me || !household || !view) return null;

  const peakCount =
    questionPeak.shop === activeBought
      ? Math.max(questionPeak.count, view.questions.length)
      : view.questions.length;
  if (questionPeak.shop !== activeBought || questionPeak.count !== peakCount) {
    setQuestionPeak({ shop: activeBought, count: peakCount });
  }

  const currentQuestion = view.questions[0] ?? null;
  const stepIndex = Math.max(1, peakCount - view.questions.length + 1);
  const canHostImports =
    Boolean(activeShop?.importIds.length) && (view.questions.length > 0 || view.check > 0);
  const hostedCandidates = canHostImports
    ? (imports ?? []).filter((row) => activeShop?.importIds.includes(row.id) && !row.undone)
    : [];

  const act = async (
    action: () => Promise<unknown>,
    what: Name = (t) => t("ended.change.checkReminder"),
  ): Promise<State> => {
    setBusy(true);
    const state = await server(what, action);
    setBusy(false);
    return state;
  };
  const next = view.canRemind ? nextReminderClock(me.digestTimes, now) : null;
  const delayMinutes = household.checkReminderDelayMinutes;

  return (
    <section
      ref={listMotion}
      aria-label={t("afterShop.label")}
      className="card-reveal surface-group mx-4 mt-4 flex flex-col gap-3 p-3.5"
    >
      {activeShop && (
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-ink">
              <Icon name="basket" size={16} />
            </span>
            <h2 className="section-label m-0">{t("afterShop.label")}</h2>
            {view.questions.length > 1 && (
              <span className="inline-flex h-6 items-center rounded-full bg-chip px-2 text-xs font-extrabold text-chip-ink tabular-nums">
                {stepIndex} / {peakCount}
              </span>
            )}
          </div>
          <button
            type="button"
            aria-label={t("afterShop.close")}
            onClick={() => forgetShop(householdId)}
            className="pressable -m-2 flex size-11 shrink-0 items-center justify-center rounded-full text-ink-2 pointer-hover:bg-chip"
          >
            <Icon name="close" size={16} />
          </button>
        </div>
      )}
      {hostedCandidates.length > 0 && (
        <EbonImportList householdId={householdId} candidates={hostedCandidates} variant="inline" />
      )}
      {currentQuestion && (
        <ReplacementPrompt
          key={currentQuestion.id}
          householdId={householdId}
          item={currentQuestion}
          className={hostedCandidates.length > 0 ? "" : "border-divider border-t pt-3"}
        />
      )}
      {view.check > 0 && (
        <div data-motion className="flex flex-col gap-2.5 rounded-2xl bg-panel/70 p-3">
          <p className="m-0 text-sm font-bold text-ink">
            {t("afterShop.check", { count: view.check })}
          </p>
          <div className="flex flex-wrap gap-2">
            <Link
              to="/h/$householdId/check"
              params={{ householdId }}
              onClick={() => forgetShop(householdId)}
              className={`${ACTION} action-secondary`}
            >
              <Icon name="fridgeCheck" size={18} />
              {t("afterShop.now")}
            </Link>
            {view.canRemind && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void act(() => change.at(new Date(Date.now() + delayMinutes * MINUTE)))
                  }
                  className={`${ACTION} action-outline tabular-nums`}
                >
                  {formatQuickDelay(delayMinutes, t)}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setPickingTime(true)}
                  className={`${ACTION} action-outline`}
                >
                  {t("afterShop.pickTime")}
                </button>
              </>
            )}
          </div>
        </div>
      )}
      {view.bookedAt && (
        <div
          data-motion
          className={`flex flex-wrap items-center gap-x-3 gap-y-1 ${activeShop ? "border-divider border-t pt-3" : ""}`}
        >
          <span className="flex min-w-0 flex-1 items-center gap-2 text-sm font-bold tabular-nums">
            <Icon name="bell" size={18} className="shrink-0 text-brand-ink" />
            {formatBookedAt(view.bookedAt, today, language, t)}
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() => void act(change.cancel, (t) => t("ended.change.checkReminderCancel"))}
            className="pressable min-h-11 px-1 text-sm font-extrabold text-brand-ink disabled:opacity-50"
          >
            {t("afterShop.cancel")}
          </button>
        </div>
      )}
      {pickingTime && (
        <PickReminderTimeSheet
          next={next}
          delayMinutes={delayMinutes}
          busy={busy}
          onClose={() => setPickingTime(false)}
          onBookNext={() => act(change.withNextReminder)}
          onBookAt={(at) => act(() => change.at(at))}
        />
      )}
    </section>
  );
}
