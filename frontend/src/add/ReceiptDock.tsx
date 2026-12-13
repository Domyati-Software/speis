import { Link } from "@tanstack/react-router";
import { type RefObject, useId } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import { ReceiptStores } from "./ReceiptStores";

const DOCK_PRIMARY =
  "pressable flex cursor-pointer items-center justify-center gap-2 rounded-[18px] bg-brand font-extrabold text-white has-[:disabled]:cursor-default has-[:disabled]:opacity-50 has-[:focus-visible]:outline-2";
const DOCK_QUIET =
  "pressable flex items-center justify-center gap-2 rounded-2xl bg-card font-extrabold text-ink disabled:opacity-50 aria-pressed:bg-brand-soft aria-pressed:text-brand-ink";

/**
 * The ways in, in the thumb zone. Until a member's mail has arrived, a row asks to set up eBons
 * by mail, which need no tap at all. Then the eBon PDF, which adds a whole shop at once. Once
 * something is added or the camera is on, the dock shrinks to one row so the list keeps the room.
 */
export function ReceiptDock({
  householdId,
  mailPrompt,
  hasItems,
  scanning,
  busy,
  onScanning,
  onPdf,
  photoButton,
  onPhoto,
}: {
  householdId: string;
  /** Asks to set up eBons by mail, until a member's mail has arrived. */
  mailPrompt: boolean;
  hasItems: boolean;
  scanning: boolean;
  busy: boolean;
  onScanning: (on: boolean) => void;
  onPdf: (file: File) => void;
  photoButton: RefObject<HTMLButtonElement | null>;
  onPhoto: () => void;
}) {
  const { t } = useTranslation();
  const hint = useId();
  const compact = scanning || hasItems;
  const pdf = (className: string, label: string) => (
    <PdfInput label={label} hint={hint} disabled={busy} onFile={onPdf} className={className} />
  );
  const barcode = (className: string) => (
    <button
      type="button"
      aria-pressed={scanning}
      onClick={() => onScanning(!scanning)}
      className={className}
    >
      <Icon name="scan" size={20} />
      {t("add.scanBarcode")}
    </button>
  );
  const photo = (className: string) => (
    <button
      type="button"
      aria-describedby={hint}
      disabled={busy}
      ref={photoButton}
      onClick={onPhoto}
      className={className}
    >
      <Icon name="camera" size={20} />
      {t("add.receipt.photo")}
    </button>
  );
  return (
    <div className="shrink-0 border-line border-t bg-canvas px-4 pt-3 pb-[max(16px,env(safe-area-inset-bottom))]">
      <p id={hint} className="sr-only">
        {t("add.receipt.hint")}
      </p>
      {compact ? (
        <div className="grid grid-cols-[1fr_1.3fr_1fr] gap-2">
          {barcode(`${DOCK_QUIET} min-h-14 flex-col gap-0.5 text-[13px]`)}
          {pdf(
            `${DOCK_PRIMARY} min-h-14 flex-col gap-0.5 text-[13px]`,
            t("add.receipt.importShort"),
          )}
          {photo(`${DOCK_QUIET} min-h-14 flex-col gap-0.5 text-[13px]`)}
        </div>
      ) : (
        <div className="receipt-options flex flex-col gap-2">
          {mailPrompt && (
            <Link
              to="/h/$householdId/settings"
              params={{ householdId }}
              className="receipt-mail pressable flex min-h-12 items-center gap-2.5 rounded-2xl border border-brand bg-brand-soft px-3.5 text-brand-ink"
            >
              <Icon name="mail" size={20} />
              <span className="flex-1 text-[15px] font-extrabold">
                {t("add.receipt.mailTitle")}
              </span>
              <span className="text-[13px] font-bold">{t("add.receipt.mailSetUp")}</span>
              <Icon name="chevronRight" size={16} />
            </Link>
          )}
          {pdf(`${DOCK_PRIMARY} min-h-14 text-[17px]`, t("add.receipt.import"))}
          <div className="flex justify-center py-1 [@media(max-height:36rem)]:hidden">
            <ReceiptStores />
          </div>
          <div className="grid grid-cols-2 gap-2">
            {barcode(`${DOCK_QUIET} min-h-14 text-[15px]`)}
            {photo(`${DOCK_QUIET} min-h-14 text-[15px]`)}
          </div>
        </div>
      )}
    </div>
  );
}

/** A button that opens a file picker for a receipt PDF. */
function PdfInput({
  label,
  hint,
  disabled,
  onFile,
  className,
}: {
  label: string;
  hint: string;
  disabled: boolean;
  onFile: (file: File) => void;
  className: string;
}) {
  const { t } = useTranslation();
  return (
    <label className={`receipt-pdf ${className}`}>
      <Icon name="receipt" size={20} />
      {label}
      <input
        type="file"
        accept="application/pdf"
        aria-label={t("add.receipt.import")}
        aria-describedby={hint}
        disabled={disabled}
        className="sr-only"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) onFile(file);
        }}
      />
    </label>
  );
}
