import { type ReactNode, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import { useOverlay } from "../ui/overlay";
import { PrimaryButton, Spinner } from "../ui/parts";

export function LeaveSheet({
  receipt,
  onKeep,
  onDiscard,
  onPark,
  parking = false,
}: {
  receipt: boolean;
  onKeep: () => void;
  onDiscard: () => void;
  onPark?: () => void;
  parking?: boolean;
}) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    return () => element.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      closedby="any"
      onCancel={(event) => {
        event.preventDefault();
        if (!parking) onKeep();
      }}
      aria-labelledby="leave-title"
      aria-describedby="leave-description"
      className="fixed inset-x-0 bottom-0 top-auto mx-auto mb-0 w-full max-w-xl rounded-t-[28px] bg-canvas px-5 pt-4 pb-[max(20px,env(safe-area-inset-bottom))] text-ink shadow-2xl backdrop:bg-cam/60 motion-safe:animate-[toast-in_180ms_ease-out]"
    >
      <div className="mx-auto mb-6 h-1 w-10 rounded-full bg-bar-off" />
      <h2
        id="leave-title"
        className="font-display text-[25px] leading-tight font-semibold tracking-tight text-brand-ink"
      >
        {receipt ? t("add.receipt.discard") : t("add.leaveBasket")}
      </h2>
      <p id="leave-description" className="mt-2 mb-6 text-base leading-snug text-ink-2">
        {receipt ? t("add.receipt.discardBody") : t("add.leaveBasketBody")}
      </p>
      <PrimaryButton disabled={parking} onClick={onKeep}>
        {receipt ? t("add.receipt.keep") : t("add.keepUnpacking")}
      </PrimaryButton>
      {onPark && (
        <button
          type="button"
          disabled={parking}
          className="pressable mt-2 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl border-[1.5px] border-brand/35 bg-brand-soft font-extrabold text-brand-ink disabled:opacity-50"
          onClick={onPark}
        >
          {parking ? <Spinner /> : <Icon name="clock" size={18} />}
          {t("add.receipt.saveForLater")}
        </button>
      )}
      <button
        type="button"
        disabled={parking}
        className="pressable mt-1 min-h-12 w-full rounded-2xl font-extrabold text-danger-ink disabled:opacity-50"
        onClick={onDiscard}
      >
        {t("add.leaveDiscard")}
      </button>
    </dialog>
  );
}

export function AddPage({
  title,
  backLabel,
  onBack,
  children,
  footer,
}: {
  title: string;
  backLabel: string;
  onBack: () => void;
  children: ReactNode;
  footer: ReactNode;
}) {
  const { t } = useTranslation();
  useOverlay(onBack);
  return (
    <section
      aria-label={title}
      className="unpack-page z-50 bg-canvas text-ink animate-[fade-in_150ms_ease-out]"
    >
      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto overscroll-contain px-4 pt-[max(16px,env(safe-area-inset-top))] pb-4">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            aria-label={backLabel}
            onClick={onBack}
            className="pressable min-h-11 shrink-0 rounded-full bg-track px-4 text-sm font-extrabold text-brand-ink"
          >
            {t("common.back")}
          </button>
          <h1 className="m-0 min-w-0 text-[22px] font-extrabold leading-tight">{title}</h1>
        </div>
        {children}
      </div>
      {footer}
    </section>
  );
}

export function UnpackHeader({
  scanning,
  hasDraft,
  hasSession,
  pill,
  camera,
  statusText,
  onClose,
  onOpenSession,
}: {
  scanning: boolean;
  hasDraft: boolean;
  hasSession: boolean;
  pill: string;
  camera?: ReactNode;
  statusText?: ReactNode;
  onClose: () => void;
  onOpenSession: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      className={`relative shrink-0 pt-[env(safe-area-inset-top)] transition-[height] duration-200 ${!scanning ? "h-[calc(84px+env(safe-area-inset-top))] lg:h-[72px] lg:border-b lg:border-line lg:bg-card" : hasDraft ? "h-[min(350px,44dvh)]" : "h-[min(290px,38dvh)]"}`}
    >
      {camera}
      <div
        className={`absolute inset-x-4 top-[max(16px,env(safe-area-inset-top))] flex items-center justify-between gap-2 lg:inset-x-6 ${
          !scanning ? "lg:top-1/2 lg:-translate-y-1/2" : ""
        }`}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label={t("add.close")}
          className={`pressable flex size-11 shrink-0 items-center justify-center rounded-full ${
            scanning ? "bg-black/40" : "bg-black/40 lg:bg-chip lg:text-ink"
          }`}
        >
          <Icon name="close" size={22} />
        </button>
        {!scanning && (
          <h1
            className={`app-display pointer-events-none absolute inset-x-14 text-center text-2xl lg:text-brand-ink ${
              hasSession ? "hidden lg:block" : ""
            }`}
          >
            {t("tabs.unpack")}
          </h1>
        )}
        <button
          type="button"
          onClick={onOpenSession}
          disabled={!hasSession}
          aria-live="polite"
          className={`pressable inline-flex h-9 min-w-0 items-center gap-1.5 rounded-full bg-[#e2ece3] px-3.5 text-sm font-extrabold tabular-nums text-[#1f4d36] transition-opacity duration-150 ${!hasSession ? "invisible opacity-0" : "opacity-100"}`}
        >
          <Icon name="check" size={16} />
          <span key={pill} className="min-w-0 truncate animate-[fade-in_180ms_ease-out]">
            {pill}
          </span>
        </button>
      </div>
      {statusText}
    </div>
  );
}

export function EstimateBox({
  title,
  body,
  badge,
  urgent = false,
  danger = false,
  action,
}: {
  title: string;
  body: string;
  badge: string | null;
  urgent?: boolean;
  danger?: boolean;
  action?: ReactNode;
}) {
  const badgeTone = urgent
    ? "border-transparent bg-amber-fill text-amber-fill-ink"
    : danger
      ? "border-danger-ink text-danger-ink"
      : "border-green-line text-brand-ink";
  return (
    <div className="card-reveal overflow-hidden rounded-2xl bg-card">
      <div className="flex items-start gap-3 px-3.5 py-3">
        <span className="min-w-0 flex-1">
          <span className="block text-xl font-extrabold leading-tight">{title}</span>
          <span className="mt-0.5 block text-[13px] font-semibold leading-snug text-ink-2">
            {body}
          </span>
        </span>
        {badge && (
          <span
            className={`shrink-0 whitespace-nowrap rounded-full border-[1.5px] px-[9px] py-[3px] text-xs font-extrabold tabular-nums ${badgeTone}`}
          >
            {badge}
          </span>
        )}
      </div>
      {action}
    </div>
  );
}
