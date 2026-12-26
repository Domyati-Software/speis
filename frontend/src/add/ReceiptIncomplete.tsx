import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import type { FoodChoice, Missing } from "../ui/model";
import { useOverlay } from "../ui/overlay";
import { PrimaryButton } from "../ui/parts";
import { Sheet } from "../ui/Sheet";
import { FoodSearchPanel } from "./FoodSearch";
import { useEuro } from "./ReceiptRows";
import type { ReceiptRow } from "./receipt";
import type { ReceiptSums } from "./receiptSums";

/** "2 Artikel auf dem Bon wurden nicht gelesen", or the amount the total has over the rows. */
function MissingText({ missing }: { missing: Missing }) {
  const { t } = useTranslation();
  const money = useEuro();
  if (missing.type === "items_missing") return t("add.receipt.unread", { count: missing.count });
  return t("add.receipt.amountMissing", { amount: money(missing.cents) });
}

/** What is missing still, in few words: "0,40 € fehlen", or that the member added it. */
function LeftText({ sums: { missing, byHand } }: { sums: ReceiptSums }) {
  const { t } = useTranslation();
  const money = useEuro();
  if (missing === null) return t("add.receipt.manualCount", { count: byHand });
  if (missing.type === "items_missing") return t("add.receipt.itemsLeft", { count: missing.count });
  return t("add.receipt.amountLeft", { amount: money(missing.cents) });
}

function PriceNote({ note }: { note: NonNullable<ReceiptSums["priceNote"]> }) {
  const { t } = useTranslation();
  const money = useEuro();
  if (note.type === "unread_prices") return t("add.receipt.unreadPrices", { count: note.count });
  return note.short_cents
    ? t("add.receipt.pricesShort", { amount: money(note.short_cents) })
    : t("add.receipt.priceMismatch");
}

const sumRow = "m-0 flex items-baseline justify-between gap-3 px-2.5";

/** What was read, what is missing and the printed total, beside a picture that opens the photo.
 * A figure that is not known has no row. */
export function SumCard({ sums, picture }: { sums: ReceiptSums; picture?: ReactNode }) {
  const { t } = useTranslation();
  const money = useEuro();
  const { readCents, totalCents, missing, priceNote, byHand } = sums;
  return (
    <div className="flex shrink-0 items-center gap-2.5 rounded-2xl bg-card p-3">
      {picture}
      <div
        role="status"
        className="flex min-w-0 flex-1 flex-col gap-0.5 text-sm font-semibold tabular-nums"
      >
        {readCents !== null && (
          <p className={`${sumRow} py-1`}>
            {t("add.receipt.sumRead")}
            <span>{money(readCents)}</span>
          </p>
        )}
        {priceNote && (
          <p className="m-0 px-2.5 py-1 text-ink-2">
            <PriceNote note={priceNote} />
          </p>
        )}
        {byHand > 0 && (
          <p className={`${sumRow} py-1`}>{t("add.receipt.manualCount", { count: byHand })}</p>
        )}
        {missing && (
          <p
            className={`${sumRow} rounded-xl bg-amber-fill py-1.5 font-extrabold text-amber-fill-ink`}
          >
            {missing.type === "amount_missing" ? (
              <>
                {t("add.receipt.sumMissing")}
                <span>{money(missing.cents)}</span>
              </>
            ) : (
              <LeftText sums={sums} />
            )}
          </p>
        )}
        {totalCents !== null && (
          <p className={`${sumRow} py-1 text-base font-extrabold`}>
            {t("add.receipt.sumTotal")}
            <span>{money(totalCents)}</span>
          </p>
        )}
      </div>
    </div>
  );
}

/** What is missing, under the photo, with the button that adds it. */
export function MissingBar({ sums, onAdd }: { sums: ReceiptSums; onAdd: () => void }) {
  const { t } = useTranslation();
  const money = useEuro();
  const { readCents, totalCents, missing } = sums;
  return (
    <div className="mt-2 flex items-center gap-2 rounded-2xl bg-card py-1.5 pr-1.5 pl-3.5">
      <div role="status" className="min-w-0 flex-1 tabular-nums">
        {sums.priceNote && (
          <p className="m-0 text-sm font-semibold text-ink-2">
            <PriceNote note={sums.priceNote} />
          </p>
        )}
        {(missing || sums.byHand > 0) && (
          <p className="m-0 text-sm font-extrabold leading-snug">
            <LeftText sums={sums} />
          </p>
        )}
        {totalCents !== null && (
          <p className="m-0 text-xs font-semibold text-ink-2">
            {readCents === null
              ? `${t("add.receipt.sumTotal")} ${money(totalCents)}`
              : t("add.receipt.readOf", { read: money(readCents), total: money(totalCents) })}
          </p>
        )}
      </div>
      <button
        type="button"
        aria-label={t("add.receipt.addMissing")}
        onClick={onAdd}
        className={`pressable action-inline shrink-0 ${missing ? "inline-flex items-center justify-center bg-amber-fill font-extrabold text-amber-fill-ink" : "action-outline"}`}
      >
        <Icon name="plus" size={18} />
        {t("add.receipt.addMissingShort")}
      </button>
    </div>
  );
}

/** Ends the foods of an incomplete receipt, for an item that Speis missed. */
export function AddMissingRow({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        className="flex min-h-14 w-full items-center gap-3 rounded-b-2xl px-3.5 py-2 text-left text-sm font-extrabold text-brand-ink"
      >
        <span className="flex size-6 shrink-0 items-center justify-center">
          <Icon name="plus" size={20} />
        </span>
        <span className="min-w-0 break-words">{t("add.receipt.addMissing")}</span>
      </button>
    </li>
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
          : missing?.type === "amount_missing"
            ? t("add.receipt.amountConfirmTitle")
            : t("add.receipt.missingConfirmTitle")
      }
      onClose={onClose}
      surface="card"
    >
      {missing && (
        <p
          role="status"
          className="m-0 rounded-2xl bg-amber-fill px-3.5 py-3 text-sm font-bold text-amber-fill-ink"
        >
          <MissingText missing={missing} />
        </p>
      )}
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
          className="pressable flex min-h-[58px] items-center justify-center rounded-2xl border-[1.5px] border-line bg-card px-4 text-base font-extrabold text-ink-2"
        >
          {anyway}
        </button>
      </div>
    </Sheet>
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
      data-toasts-above=""
      role="dialog"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="sheet-panel flex h-[46dvh] min-h-[270px] shrink-0 flex-col gap-2.5 rounded-t-3xl border-line border-t bg-canvas px-4 pt-3 pb-[max(12px,env(safe-area-inset-bottom))] shadow-2xl outline-none"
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
