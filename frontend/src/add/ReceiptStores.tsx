import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { Language } from "../ui/model";

/** In display order. Each key names a backend parser and a logo in public/stores. */
export const STORES = [
  { key: "aldi", name: "Aldi", pdf: false, photo: true, byEmail: false },
  { key: "lidl", name: "Lidl", pdf: false, photo: true, byEmail: false },
  { key: "netto", name: "Netto", pdf: false, photo: true, byEmail: false },
  { key: "kaufland", name: "Kaufland", pdf: true, photo: false, byEmail: false },
  { key: "rewe", name: "REWE", pdf: true, photo: true, byEmail: true },
  { key: "nahkauf", name: "Nahkauf", pdf: true, photo: true, byEmail: true },
  { key: "edeka", name: "EDEKA", pdf: true, photo: true, byEmail: true },
  { key: "dm", name: "dm", pdf: true, photo: true, byEmail: false },
  { key: "rossmann", name: "Rossmann", pdf: true, photo: true, byEmail: false },
  { key: "billa", name: "BILLA", pdf: true, photo: true, byEmail: false },
  { key: "spar", name: "SPAR", pdf: false, photo: true, byEmail: false },
  { key: "hofer", name: "HOFER", pdf: false, photo: true, byEmail: false },
  { key: "wolt", name: "Wolt Market", pdf: true, photo: false, byEmail: true },
  { key: "flink", name: "Flink", pdf: true, photo: false, byEmail: true },
] as const;

export type Store = (typeof STORES)[number];
export const RECEIPT_STORES = STORES.filter((store) => store.pdf);
export const PHOTO_STORES = STORES.filter((store) => store.photo);
export const EMAIL_STORES = STORES.filter((store) => store.byEmail);

/** Stores without rules of their own yet, whose receipts only a model reads and names. */
const MODEL_STORES = [
  { key: "penny", name: "PENNY" },
  { key: "norma", name: "NORMA" },
  { key: "globus", name: "Globus" },
  { key: "tegut", name: "tegut" },
  { key: "alnatura", name: "Alnatura" },
  { key: "mueller", name: "Müller" },
] as const;

/** The backend's key for a receipt of a store whose name it does not know. */
export const OTHER_STORE = "other";

/** "REWE" for the backend's store key `rewe`, "dm" for `dm`, null for `other`. */
export function storeName(key: string): string | null {
  if (key === OTHER_STORE) return null;
  return [...STORES, ...MODEL_STORES].find((store) => store.key === key)?.name ?? key;
}

/** Names the change that throws a receipt away, for a message about how it ended. */
export function throwAwayWords(t: TFunction, key: string | null) {
  const store = key && storeName(key);
  return store ? t("ended.change.receipt", { store }) : t("ended.change.receiptOther");
}

/** "Kaufland und REWE": the stores as one phrase, for a message. */
export function storeList(language: Language, stores: readonly string[]) {
  return new Intl.ListFormat(language, { type: "conjunction" }).format(stores);
}

export function StoreLogo({ store, className }: { store: Store; className?: string }) {
  return (
    <img
      src={`/stores/${store.key}.svg`}
      alt={store.name}
      title={store.name}
      className={`block h-5 w-auto shrink-0 rounded-[4px] ${className ?? ""}`}
    />
  );
}

/** A row of store logos, by default every store whose PDF receipt Speis reads. */
export function ReceiptStores({
  stores = RECEIPT_STORES,
  label,
  compact = false,
}: {
  stores?: readonly Store[];
  label?: string;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <ul
      aria-label={label ?? t("add.receipt.stores")}
      className={`m-0 flex list-none flex-wrap items-center justify-center gap-1.5 p-0 ${compact ? "max-[360px]:gap-1" : ""}`}
    >
      {stores.map((store) => (
        <li key={store.key} className="flex shrink-0">
          <StoreLogo store={store} className={compact ? "max-[360px]:h-4" : undefined} />
        </li>
      ))}
    </ul>
  );
}
