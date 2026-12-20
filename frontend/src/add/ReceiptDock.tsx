import { Link } from "@tanstack/react-router";
import { type RefObject, useId } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import { Spinner } from "../ui/parts";
import { ReceiptStores } from "./ReceiptStores";
import { truncateFilename } from "./receiptFiles";

const DOCK_PRIMARY =
  "pressable flex cursor-pointer items-center justify-center gap-2 rounded-[18px] bg-brand font-extrabold text-white has-[:disabled]:cursor-default has-[:disabled]:opacity-50 has-[:focus-visible]:outline-2";
const DOCK_QUIET =
  "pressable flex items-center justify-center gap-2 rounded-2xl bg-card font-extrabold text-ink disabled:opacity-50 aria-pressed:bg-brand-soft aria-pressed:text-brand-ink";

/**
 * The ways in, in the thumb zone. Until a member's mail has arrived, a row asks to set up eBons
 * by mail, which need no tap at all. Then one unified receipt button that accepts an eBon PDF, a
 * receipt photo, or app screenshots and routes by file type. Once something is added or the camera
 * is on, the dock shrinks to one row so the list keeps the room.
 */
export function ReceiptDock({
  householdId,
  mailPrompt,
  hasItems,
  scanning,
  busy,
  onScanning,
  onFiles,
  receiptInput,
}: {
  householdId: string;
  /** Asks to set up eBons by mail, until a member's mail has arrived. */
  mailPrompt: boolean;
  hasItems: boolean;
  scanning: boolean;
  busy: boolean;
  onScanning: (on: boolean) => void;
  onFiles: (files: File[]) => void;
  receiptInput: RefObject<HTMLInputElement | null>;
}) {
  const { t } = useTranslation();
  const hint = useId();
  const compact = scanning || hasItems;
  const receiptButton = (className: string, label: string) => (
    <ReceiptFileInput
      inputRef={receiptInput}
      label={label}
      hint={hint}
      disabled={busy}
      onFiles={onFiles}
      className={className}
    />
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
  return (
    <div className="shrink-0 border-line border-t bg-canvas px-4 pt-3 pb-[max(16px,env(safe-area-inset-bottom))]">
      <p id={hint} className="sr-only">
        {t("add.receipt.hint")}
      </p>
      {compact ? (
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] gap-2">
          {barcode(`${DOCK_QUIET} min-h-14 min-w-0 px-2.5 text-[15px]`)}
          {receiptButton(
            `${DOCK_PRIMARY} min-h-14 min-w-0 px-3 text-[15px]`,
            t("add.receipt.importShort"),
          )}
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
              <span className="min-w-0 flex-1 text-[15px] font-extrabold leading-snug">
                {t("add.receipt.mailTitle")}
              </span>
              <span className="shrink-0 whitespace-nowrap text-[13px] font-bold">
                {t("add.receipt.mailSetUp")}
              </span>
              <Icon name="chevronRight" size={16} />
            </Link>
          )}
          {receiptButton(
            `${DOCK_PRIMARY} min-h-14 px-4 text-center text-[17px]`,
            t("add.receipt.import"),
          )}
          <div className="flex justify-center py-1 [@media(max-height:36rem)]:hidden">
            <ReceiptStores />
          </div>
          {barcode(`${DOCK_QUIET} min-h-14 px-4 text-[15px]`)}
        </div>
      )}
    </div>
  );
}

/**
 * Desktop receipt upload panel: drag-and-drop card and unified file picker for PDFs or photos,
 * with email setup and quiet camera/barcode fallbacks.
 */
export function DesktopReceiptPanel({
  householdId,
  mailPrompt,
  scanning,
  busy,
  dragging,
  importStatus,
  importFileName,
  onScanning,
  onFiles,
  onPhoto,
}: {
  householdId: string;
  mailPrompt: boolean;
  scanning: boolean;
  busy: boolean;
  dragging: boolean;
  importStatus: string | null;
  importFileName?: string | null;
  onScanning: (on: boolean) => void;
  onFiles: (files: File[]) => void;
  onPhoto: () => void;
}) {
  const { t } = useTranslation();
  const hint = useId();
  return (
    <aside
      aria-label={t("add.receipt.title")}
      className="hidden lg:flex lg:min-h-0 lg:min-w-0 lg:flex-col lg:gap-4 lg:overflow-y-auto lg:border-r lg:border-line lg:bg-card/50 lg:p-6"
    >
      <p id={hint} className="sr-only">
        {t("add.receipt.hint")}
      </p>
      <h2 className="m-0 text-[13px] font-extrabold uppercase tracking-[0.04em] text-ink-3">
        {t("add.receipt.title")}
      </h2>
      <div
        data-dragging={dragging ? "true" : undefined}
        className={`flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed p-6 text-center transition-[transform,border-color,background-color,box-shadow] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-colors ${
          dragging
            ? "scale-[1.01] border-brand bg-brand-soft/60 ring-4 ring-brand/15 motion-reduce:scale-100"
            : "border-line bg-card [@media(hover:hover)_and_(pointer:fine)]:hover:border-brand/60"
        }`}
      >
        <span
          className={`flex size-12 shrink-0 items-center justify-center rounded-2xl transition-[transform,background-color,color] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-colors ${
            dragging
              ? "-translate-y-0.5 scale-105 bg-brand text-white motion-reduce:transform-none"
              : "bg-brand-soft text-brand-ink"
          }`}
        >
          <Icon name="cloudUp" size={24} />
        </span>
        <div className="flex min-w-0 max-w-full flex-col gap-1">
          <p className="m-0 text-base font-extrabold text-ink">
            {dragging ? t("add.receipt.dropActive") : t("add.receipt.dropTitle")}
          </p>
          <p className="m-0 text-[13px] font-semibold leading-snug text-ink-2">
            {t("add.receipt.dropSubtitle")}
          </p>
        </div>
        <label className={`${DOCK_PRIMARY} mt-1 min-h-11 px-5 text-[15px]`}>
          <Icon name="receipt" size={18} />
          {t("add.receipt.chooseFile")}
          <input
            type="file"
            accept="application/pdf,image/*"
            multiple
            aria-label={t("add.receipt.chooseFile")}
            aria-describedby={hint}
            disabled={busy}
            className="sr-only"
            onChange={(event) => {
              const files = [...(event.currentTarget.files ?? [])];
              event.currentTarget.value = "";
              if (files.length > 0) onFiles(files);
            }}
          />
        </label>
        {importStatus && (
          <div
            role="status"
            className="mt-1 flex max-w-full min-w-0 flex-col items-center gap-0.5 rounded-xl bg-chip px-3 py-2 text-sm font-extrabold text-brand-ink"
          >
            <span className="inline-flex max-w-full items-center gap-2">
              <Spinner className="shrink-0" />
              <span className="min-w-0 truncate">{importStatus}</span>
            </span>
            {importFileName && (
              <span
                title={importFileName}
                className="max-w-full truncate text-xs font-semibold text-ink-2"
              >
                {truncateFilename(importFileName)}
              </span>
            )}
          </div>
        )}
      </div>
      <div className="flex justify-center py-0.5">
        <ReceiptStores />
      </div>
      {mailPrompt && (
        <Link
          to="/h/$householdId/settings"
          params={{ householdId }}
          className="pressable flex min-h-12 items-center gap-2.5 rounded-2xl border border-brand bg-brand-soft px-3.5 text-brand-ink"
        >
          <Icon name="mail" size={20} />
          <span className="min-w-0 flex-1 text-[14px] font-extrabold leading-snug">
            {t("add.receipt.mailTitle")}
          </span>
          <span className="shrink-0 whitespace-nowrap text-[13px] font-bold">
            {t("add.receipt.mailSetUp")}
          </span>
          <Icon name="chevronRight" size={16} />
        </Link>
      )}
      <div className="mt-auto grid grid-cols-2 gap-2 pt-2">
        <button
          type="button"
          aria-pressed={scanning}
          onClick={() => onScanning(!scanning)}
          className={`${DOCK_QUIET} min-h-11 min-w-0 border border-line px-3 text-[14px] [@media(hover:hover)_and_(pointer:fine)]:hover:border-brand/40 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-chip/60`}
        >
          <Icon name="scan" size={18} />
          <span className="truncate">{t("add.scanBarcode")}</span>
        </button>
        <button
          type="button"
          aria-describedby={hint}
          disabled={busy}
          onClick={onPhoto}
          className={`${DOCK_QUIET} min-h-11 min-w-0 border border-line px-3 text-[14px] [@media(hover:hover)_and_(pointer:fine)]:hover:border-brand/40 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-chip/60`}
        >
          <Icon name="camera" size={18} />
          <span className="truncate">{t("add.receipt.camera")}</span>
        </button>
      </div>
    </aside>
  );
}

/** A button that opens a unified file picker for a receipt PDF or receipt photos/screenshots. */
function ReceiptFileInput({
  inputRef,
  label,
  hint,
  disabled,
  onFiles,
  className,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  label: string;
  hint: string;
  disabled: boolean;
  onFiles: (files: File[]) => void;
  className: string;
}) {
  const { t } = useTranslation();
  return (
    <label className={`receipt-pdf ${className}`}>
      <Icon name="receipt" size={20} />
      {label}
      <input
        ref={inputRef}
        type="file"
        accept="application/pdf,image/*"
        multiple
        aria-label={t("add.receipt.import")}
        aria-describedby={hint}
        disabled={disabled}
        className="sr-only"
        onChange={(event) => {
          const files = [...(event.currentTarget.files ?? [])];
          event.currentTarget.value = "";
          if (files.length > 0) onFiles(files);
        }}
      />
    </label>
  );
}
