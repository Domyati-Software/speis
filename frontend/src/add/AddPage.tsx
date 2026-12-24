import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import { useOverlay } from "../ui/overlay";
import { PrimaryButton } from "../ui/parts";
import { Sheet } from "../ui/Sheet";

/** Leaving with items still in the basket loses the changes made to them. */
export function LeaveSheet({ onKeep, onDiscard }: { onKeep: () => void; onDiscard: () => void }) {
  const { t } = useTranslation();
  return (
    <BottomSheet
      title={t("add.leaveBasket")}
      body={t("add.leaveBasketBody")}
      onCancel={onKeep}
      held
    >
      <PrimaryButton onClick={onKeep}>{t("add.keepUnpacking")}</PrimaryButton>
      <DangerButton onClick={onDiscard}>{t("add.leaveDiscard")}</DangerButton>
    </BottomSheet>
  );
}

/**
 * Closing a receipt review. A waiting receipt stays saved, so closing loses nothing but the
 * changes made in the review, and throwing it away is the one destructive choice.
 */
export function LeaveReceiptSheet({
  waiting,
  edited,
  onKeep,
  onLater,
  onThrowAway,
}: {
  waiting: boolean;
  edited: boolean;
  onKeep: () => void;
  onLater: () => void;
  onThrowAway: () => void;
}) {
  const { t } = useTranslation();
  const body = waiting
    ? [t("add.receipt.closeBody"), edited ? t("add.receipt.closeEdited") : ""].join(" ").trim()
    : t("add.receipt.discardBody");
  return (
    <BottomSheet title={t("add.receipt.discard")} body={body} onCancel={onKeep}>
      <PrimaryButton onClick={onKeep}>{t("add.receipt.keep")}</PrimaryButton>
      {waiting && (
        <button
          type="button"
          className="pressable action-outline action-compact mt-1"
          onClick={onLater}
        >
          <Icon name="clock" size={18} />
          {t("add.receipt.later")}
        </button>
      )}
      <DangerButton onClick={onThrowAway}>
        {waiting ? t("add.receipt.throwAway") : t("add.leaveDiscard")}
      </DangerButton>
    </BottomSheet>
  );
}

/** A question asked before something is lost: what happens, then the choices, the safe one first. */
export function BottomSheet({
  title,
  body,
  onCancel,
  held = false,
  children,
}: {
  title: string;
  body: string;
  onCancel: () => void;
  /** True when the router is holding a navigation until this is answered. */
  held?: boolean;
  children: ReactNode;
}) {
  return (
    <Sheet title={title} subtitle={body} onClose={onCancel} back={!held}>
      <div className="flex flex-col gap-1">{children}</div>
    </Sheet>
  );
}

export function DangerButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      className="pressable action-text w-full text-base text-danger-ink"
      onClick={onClick}
    >
      {children}
    </button>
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
          <h1 className="detail-title sm:text-display">{title}</h1>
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
          className={`pressable ${
            scanning
              ? "flex size-11 shrink-0 items-center justify-center rounded-full bg-black/40"
              : "nav-button"
          }`}
        >
          <Icon name="close" size={22} />
        </button>
        {!scanning && (
          <h1
            className={`app-display pointer-events-none absolute inset-x-14 text-center text-display text-brand-ink ${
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
          className={`pressable inline-flex h-11 min-w-0 items-center gap-1.5 rounded-full bg-brand px-3.5 text-sm font-extrabold tabular-nums text-white transition-opacity duration-150 ${!hasSession ? "invisible opacity-0" : "opacity-100"}`}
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
