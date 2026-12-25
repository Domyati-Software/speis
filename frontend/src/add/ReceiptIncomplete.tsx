import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import type { FoodChoice, Missing } from "../ui/model";
import { useOverlay } from "../ui/overlay";
import { PrimaryButton, useLanguage } from "../ui/parts";
import { Sheet } from "../ui/Sheet";
import { FoodSearchPanel } from "./FoodSearch";
import type { ReceiptRow } from "./receipt";

/** "2 Artikel auf dem Bon wurden nicht gelesen", or the amount the total has over the rows. */
function MissingText({ missing }: { missing: Missing }) {
  const { t } = useTranslation();
  const language = useLanguage();
  if (missing.type === "items_missing") return t("add.receipt.unread", { count: missing.count });
  const amount = new Intl.NumberFormat(language, { style: "currency", currency: "EUR" });
  return t("add.receipt.amountMissing", { amount: amount.format(missing.cents / 100) });
}

/** Says what was not read, and where to look for it when the review has the photo. */
export function MissingNotice({
  missing,
  hint,
  onInspect,
}: {
  missing: Missing;
  hint?: string;
  /** Opens the photo. */
  onInspect?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex shrink-0 items-center gap-3 rounded-2xl bg-amber-fill px-3.5 py-3 text-amber-fill-ink">
      <div role="status" className="min-w-0 flex-1 text-sm font-bold">
        <p className="m-0">
          <MissingText missing={missing} />
        </p>
        {hint && <p className="m-0 text-note font-semibold">{hint}</p>}
      </div>
      {onInspect && (
        <button
          type="button"
          aria-label={t("add.receipt.inspectPhoto")}
          onClick={onInspect}
          className="pressable flex size-11 shrink-0 items-center justify-center rounded-full border-[1.5px] border-amber-fill-ink/30"
        >
          <Icon name="search" size={20} />
        </button>
      )}
    </div>
  );
}

/** Asks before a receipt is added without the lines that still need a food, or without the items
 * that Speis could not read. */
export function AddAnywaySheet({
  needsFood,
  missing,
  anyway,
  onAdd,
  onClose,
}: {
  needsFood: readonly { index: number; row: ReceiptRow }[];
  missing: Missing | null;
  anyway: string;
  onAdd: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const skips = needsFood.length > 0;
  return (
    <Sheet
      title={
        skips
          ? t("add.receipt.skipTitle", { count: needsFood.length })
          : t("add.receipt.missingConfirmTitle")
      }
      onClose={onClose}
      surface="card"
    >
      {missing && <MissingNotice missing={missing} />}
      <p className="m-0 text-sm font-semibold text-ink-2">
        {skips
          ? t("add.receipt.skipBody", { count: needsFood.length })
          : t("add.receipt.missingConfirmBody")}
      </p>
      {skips && (
        <ul className="m-0 flex list-disc flex-col gap-1 overflow-y-auto pl-5 text-sm font-bold">
          {needsFood.map(({ row, index }) => (
            <li key={index} className="break-words">
              {row.name}
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-col gap-2 pt-1">
        <PrimaryButton size="lg" onClick={onClose}>
          {t("add.receipt.back")}
        </PrimaryButton>
        <button
          type="button"
          onClick={onAdd}
          className="pressable flex min-h-[58px] items-center justify-center rounded-[18px] border-[1.5px] border-line bg-card px-4 text-base font-extrabold text-ink-2"
        >
          {anyway}
        </button>
      </div>
    </Sheet>
  );
}

/** The button beside the one that adds the receipt, for an item that Speis missed. It is the main
 * one while something is missing. */
export function AddMissingButton({ main, onClick }: { main: boolean; onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      aria-label={t("add.receipt.addMissing")}
      onClick={onClick}
      className={`pressable shrink-0 ${main ? "action-primary shadow-md" : "action-outline"}`}
    >
      <Icon name="plus" size={20} />
      {t("add.receipt.addMissingShort")}
    </button>
  );
}

/**
 * The food search for an item that Speis missed, docked below the receipt, so its photo stays in
 * view and scrolls. It opens on the frequent foods without the keyboard, which would cover it.
 */
export function AddMissingPanel({
  householdId,
  onPick,
  onCreate,
  onClose,
}: {
  householdId: string;
  onPick: (food: FoodChoice) => void;
  onCreate: (name: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const titleId = "add-missing-title";
  const panel = useRef<HTMLElement>(null);
  // Read before the button that opened the panel is hidden, which takes its focus.
  const [opener] = useState(() => document.activeElement);
  useOverlay(onClose);
  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [opener]);
  return (
    <section
      ref={panel}
      role="dialog"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="sheet-panel flex h-[46dvh] min-h-[270px] shrink-0 flex-col gap-2.5 rounded-t-[28px] border-line border-t bg-canvas px-4 pt-3 pb-[max(12px,env(safe-area-inset-bottom))] shadow-2xl outline-none"
    >
      <header className="sheet-header">
        <h2 id={titleId} className="sheet-title min-w-0 flex-1 self-center">
          {t("add.receipt.addMissing")}
        </h2>
        <button
          type="button"
          className="pressable icon-button"
          aria-label={t("common.close")}
          onClick={onClose}
        >
          <Icon name="close" size={20} />
        </button>
      </header>
      <FoodSearchPanel
        householdId={householdId}
        title={t("add.receipt.addMissing")}
        autoFocus={false}
        onPick={onPick}
        onCreate={onCreate}
        onClose={onClose}
      />
    </section>
  );
}
