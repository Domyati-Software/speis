import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "./Icon";
import { useOverlay } from "./overlay";

export function BottomSheet({
  label,
  onClose,
  closeLabel,
  onBack,
  children,
  footer,
  tall,
  fullHeight,
  standalone,
  handle,
}: {
  label: string;
  onClose: () => void;
  closeLabel?: string;
  onBack?: () => void;
  children: ReactNode;
  footer?: ReactNode;
  tall?: boolean;
  fullHeight?: boolean;
  standalone?: boolean;
  handle?: ReactNode;
}) {
  const { t } = useTranslation();
  useOverlay(onClose, !standalone);
  useOverlay(onBack ?? onClose, !!onBack);
  const height = fullHeight
    ? "h-[calc(100dvh-env(safe-area-inset-top))]"
    : tall
      ? "h-[88dvh]"
      : "max-h-[92dvh]";
  return (
    <div
      data-bottom-sheet
      className={`fixed inset-0 flex flex-col justify-end ${standalone ? "z-40" : "z-[60]"}`}
    >
      {!standalone && (
        <button
          type="button"
          aria-hidden="true"
          tabIndex={-1}
          onClick={onClose}
          className="absolute inset-0 bg-black/35 backdrop-blur-[3px] motion-safe:animate-[fade-in_150ms_ease-out]"
        />
      )}
      <section
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className={`relative mx-auto flex w-full max-w-md flex-col gap-3 rounded-t-3xl bg-canvas px-4 pb-[max(16px,env(safe-area-inset-bottom))] text-ink shadow-2xl motion-safe:animate-[sheet-in_220ms_ease-out] ${height}`}
      >
        <div className="relative -mb-3 flex h-9 shrink-0 items-center justify-center">
          {handle ?? <span aria-hidden="true" className="h-1 w-9 rounded-sm bg-[#d1cfc9]" />}
          <button
            type="button"
            aria-label={onBack ? t("common.back") : (closeLabel ?? t("common.close"))}
            onClick={onBack ?? onClose}
            className={`pressable absolute top-0 flex size-10 items-center justify-center rounded-full text-ink-2 ${onBack ? "-left-2" : "-right-2"}`}
          >
            <Icon name={onBack ? "back" : "close"} size={20} />
          </button>
        </div>
        {children}
        {footer && <div className="mt-auto flex shrink-0 flex-col gap-2">{footer}</div>}
      </section>
    </div>
  );
}
