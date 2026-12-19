import { type ReactNode, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useOverlay } from "../ui/overlay";
import { PrimaryButton } from "../ui/parts";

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
        onKeep();
      }}
      aria-labelledby="leave-title"
      aria-describedby="leave-description"
      className="fixed inset-x-0 bottom-0 top-auto mx-auto mb-0 w-full max-w-xl rounded-t-[28px] bg-canvas px-5 pt-4 pb-[max(20px,env(safe-area-inset-bottom))] text-ink shadow-2xl backdrop:bg-cam/60 motion-safe:animate-[toast-in_180ms_ease-out]"
    >
      <div className="mx-auto mb-6 h-1 w-10 rounded-full bg-bar-off" />
      <h2
        id="leave-title"
        className="font-['Fraunces_Variable',Georgia,serif] text-[25px] leading-tight font-semibold tracking-tight text-brand-ink"
      >
        {receipt ? t("add.receipt.discard") : t("add.leaveBasket")}
      </h2>
      <p id="leave-description" className="mt-2 mb-6 text-base leading-snug text-ink-2">
        {receipt ? t("add.receipt.discardBody") : t("add.leaveBasketBody")}
      </p>
      <PrimaryButton onClick={onKeep}>
        {receipt ? t("add.receipt.keep") : t("add.keepUnpacking")}
      </PrimaryButton>
      {receipt && onPark && (
        <button
          type="button"
          disabled={parking}
          className="pressable mt-2 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl border-[1.5px] border-line bg-card font-extrabold text-brand-ink disabled:opacity-50"
          onClick={onPark}
        >
          {parking && (
            <span
              aria-hidden="true"
              className="size-4 shrink-0 rounded-full border-2 border-current border-t-transparent animate-spin"
            />
          )}
          {t("add.receipt.saveForLater")}
        </button>
      )}
      <button
        type="button"
        className="pressable mt-1 min-h-12 w-full rounded-2xl font-extrabold text-danger-ink"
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
      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-4 pt-[max(16px,env(safe-area-inset-top))] pb-4">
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

export function EstimateBox({
  title,
  body,
  badge,
  urgent = false,
}: {
  title: string;
  body: string;
  badge: string | null;
  urgent?: boolean;
}) {
  return (
    <div className="flex items-center gap-3 rounded-2xl bg-card px-3.5 py-3">
      <span className="min-w-0 flex-1">
        <span className="block text-xl font-extrabold leading-tight">{title}</span>
        <span className="mt-0.5 block text-[13px] font-semibold text-ink-2">{body}</span>
      </span>
      {badge && (
        <span
          className={`shrink-0 self-start whitespace-nowrap rounded-full border-[1.5px] px-[9px] py-[3px] text-xs font-extrabold ${urgent ? "border-transparent bg-amber-fill text-amber-fill-ink" : "border-brand text-brand"}`}
        >
          {badge}
        </span>
      )}
    </div>
  );
}
