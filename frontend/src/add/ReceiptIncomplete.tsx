import { useTranslation } from "react-i18next";
import type { Missing } from "../ui/model";
import { PrimaryButton, useLanguage } from "../ui/parts";
import { Sheet } from "../ui/Sheet";
import type { ReceiptRow } from "./receipt";

/** "2 Artikel auf dem Bon wurden nicht gelesen", or the amount the total has over the rows. */
export function MissingNotice({ missing }: { missing: Missing }) {
  const { t } = useTranslation();
  const language = useLanguage();
  if (missing.type === "items_missing") return t("add.receipt.unread", { count: missing.count });
  const amount = new Intl.NumberFormat(language, { style: "currency", currency: "EUR" });
  return t("add.receipt.amountMissing", { amount: amount.format(missing.cents / 100) });
}

/** Asks before a receipt is added without the lines that still need a food. */
export function SkipSheet({
  needsFood,
  anyway,
  onAdd,
  onClose,
}: {
  needsFood: readonly { index: number; row: ReceiptRow }[];
  anyway: string;
  onAdd: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Sheet
      title={t("add.receipt.skipTitle", { count: needsFood.length })}
      onClose={onClose}
      surface="card"
    >
      <p className="m-0 text-sm font-semibold text-ink-2">
        {t("add.receipt.skipBody", { count: needsFood.length })}
      </p>
      <ul className="m-0 flex list-disc flex-col gap-1 overflow-y-auto pl-5 text-sm font-bold">
        {needsFood.map(({ row, index }) => (
          <li key={index} className="break-words">
            {row.name}
          </li>
        ))}
      </ul>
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
