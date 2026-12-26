import { Link, useMatch } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useChangeCheckReminder } from "../data/checkReminder";
import { useServerChange } from "../household/parts";
import type { Name, State } from "../ui/changes";
import { Icon } from "../ui/Icon";
import { listMotion } from "../ui/motion";
import { PrimaryButton, useLanguage, useToday } from "../ui/parts";
import { Sheet } from "../ui/Sheet";
import { StorageArt } from "../ui/StorageArt";
import { scrollClearOfToast } from "../ui/toastPlace";
import {
  forgetShop,
  formatBookedAt,
  formatQuickDelay,
  MAX_CUSTOM_AHEAD_MS,
  MIN_CUSTOM_AHEAD_MS,
  nextReminderClock,
  parseCustomReminderTime,
  rememberAnswer,
  toDatetimeLocal,
  useShopState,
} from "./afterShop";
import { EbonImportList, useEbonImports } from "./EbonImports";
import { ReplacementPrompt } from "./ReplacementPrompt";
import { useAfterShopView } from "./useAfterShop";

const MINUTE = 60 * 1000;
const ACTION = "pressable action-inline";
const REMINDER = `${ACTION} action-outline min-w-max grow basis-[calc(50%-0.25rem)] px-2.5 @lg:grow-0 @lg:basis-auto`;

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
    if ((await onBookAt(chosen)).kind === "saved") onClose();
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
          onClick={() => void onBookNext().then(({ kind }) => kind === "saved" && onClose())}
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

/**
 * After a receipt was added: steps through the older lots it probably replaced one at a time, and
 * offers the fridge check now, a configurable quick reminder, or a custom time picker. Every
 * answer is one tap, and none is needed: what stays unanswered is asked by the next fridge check.
 * A reminder that is booked shows on Home until it goes out, with a way to cancel it.
 */
export function AfterShopCard({
  householdId,
  className = "",
}: {
  householdId: string;
  className?: string;
}) {
  const { t } = useTranslation();
  const today = useToday();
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
  const currentQuestion = view?.questions[0] ?? null;
  const question = useRef<HTMLFieldSetElement>(null);
  const answered = useRef(false);
  const asked = currentQuestion?.id;
  // The answer to one question shows a toast, which on a small phone lies over the answers to the
  // next one. It has found its place before the page is painted.
  useEffect(() => {
    if (!asked || !answered.current) return;
    answered.current = false;
    const frame = requestAnimationFrame(() => {
      if (question.current) scrollClearOfToast(question.current);
    });
    return () => cancelAnimationFrame(frame);
  }, [asked]);

  if (!me || !household || !view) return null;

  const step = view.total - view.questions.length + 1;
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
      className={`card-reveal surface-group flex flex-col overflow-hidden ${className}`}
    >
      {activeShop && (
        <div className="flex items-center gap-2 px-3.5 pt-1.5">
          <Icon name="basket" size={18} className="shrink-0 text-brand-ink" />
          <h2 className="section-label m-0 min-w-0">{t("afterShop.label")}</h2>
          {view.questions.length > 1 && (
            <span className="inline-flex h-6 shrink-0 items-center rounded-full bg-chip px-2 text-xs font-extrabold text-chip-ink tabular-nums">
              {step} / {view.total}
            </span>
          )}
          <button
            type="button"
            aria-label={t("afterShop.close")}
            onClick={() => forgetShop(householdId)}
            className="pressable icon-button -mr-2 ml-auto"
          >
            <Icon name="close" size={16} />
          </button>
        </div>
      )}
      {hostedCandidates.length > 0 && (
        <div className="px-3.5 has-[article]:pt-1 has-[article]:pb-3.5">
          <EbonImportList
            householdId={householdId}
            candidates={hostedCandidates}
            variant="inline"
          />
        </div>
      )}
      {currentQuestion && (
        <ReplacementPrompt
          key={currentQuestion.id}
          householdId={householdId}
          item={currentQuestion}
          illustrated
          ref={question}
          onAnswer={(commandId) => {
            answered.current = true;
            rememberAnswer(householdId, currentQuestion.id, commandId);
          }}
          className="px-3.5 pt-1 pb-3.5"
        />
      )}
      {view.check > 0 && (
        <div
          data-motion
          className="@container flex flex-col gap-3 border-divider border-t bg-amber-soft p-3.5"
        >
          <div className="flex items-center gap-3">
            <span className="w-14 shrink-0">
              <StorageArt kind="fridge" />
            </span>
            <p className="m-0 min-w-0 text-base font-extrabold leading-snug text-amber-ink">
              {t("afterShop.check", { count: view.check })}
            </p>
          </div>
          {/* The check takes a row and the reminders share the next in equal halves. When a label
              does not fit its half, each reminder takes a whole row. */}
          <div className="flex flex-wrap gap-2">
            <Link
              to="/h/$householdId/check"
              params={{ householdId }}
              onClick={() => forgetShop(householdId)}
              className={`${ACTION} action-secondary w-full @lg:w-auto`}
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
                  className={`${REMINDER} tabular-nums`}
                >
                  {formatQuickDelay(delayMinutes, t)}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setPickingTime(true)}
                  className={REMINDER}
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
          className={`flex flex-wrap items-center gap-x-3 gap-y-1 px-3.5 py-2 ${activeShop ? "border-divider border-t" : ""}`}
        >
          <span className="flex min-w-0 flex-1 items-center gap-2 text-sm font-bold tabular-nums">
            <Icon name="bell" size={18} className="shrink-0 text-brand-ink" />
            {formatBookedAt(view.bookedAt, today, language, t)}
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() => void act(change.cancel, (t) => t("ended.change.checkReminderCancel"))}
            className="pressable action-text -mr-2 disabled:opacity-50"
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

/** The card above the page on every tab but Home, which places it among its own notices. */
export function TabAfterShopCard({ householdId }: { householdId: string }) {
  const shop = useShopState(householdId, useToday());
  const onHome = useMatch({
    from: "/h/$householdId/_tabs/",
    shouldThrow: false,
    select: () => true,
  });
  if (onHome || !shop) return null;
  return <AfterShopCard householdId={householdId} className="mx-4 mt-4" />;
}
