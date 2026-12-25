import { useTranslation } from "react-i18next";
import type { Language } from "../ui/model";

/** In display order. Each key names a backend parser and a logo in public/stores. `ratio` is the
 * logo's width to its height. */
export const STORES = [
  { key: "aldi", name: "Aldi", ratio: 0.833, pdf: false, photo: true, byEmail: false },
  { key: "lidl", name: "Lidl", ratio: 1, pdf: false, photo: true, byEmail: false },
  { key: "netto", name: "Netto", ratio: 2.265, pdf: false, photo: true, byEmail: false },
  { key: "kaufland", name: "Kaufland", ratio: 1, pdf: true, photo: false, byEmail: false },
  { key: "rewe", name: "REWE", ratio: 2.878, pdf: true, photo: true, byEmail: true },
  { key: "nahkauf", name: "Nahkauf", ratio: 2.104, pdf: true, photo: true, byEmail: true },
  { key: "edeka", name: "EDEKA", ratio: 0.824, pdf: true, photo: true, byEmail: true },
  { key: "dm", name: "dm", ratio: 1.511, pdf: true, photo: true, byEmail: false },
  { key: "rossmann", name: "Rossmann", ratio: 1, pdf: true, photo: true, byEmail: false },
  { key: "billa", name: "BILLA", ratio: 2.35, pdf: true, photo: true, byEmail: false },
  { key: "spar", name: "SPAR", ratio: 5.04, pdf: false, photo: true, byEmail: false },
  { key: "hofer", name: "HOFER", ratio: 0.833, pdf: false, photo: true, byEmail: false },
  { key: "wolt", name: "Wolt Market", ratio: 1, pdf: true, photo: false, byEmail: true },
  { key: "flink", name: "Flink", ratio: 2.99, pdf: true, photo: false, byEmail: true },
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

/** "Kaufland und REWE": the stores as one phrase, for a message. */
export function storeList(language: Language, stores: readonly string[]) {
  return new Intl.ListFormat(language, { type: "conjunction" }).format(stores);
}

export const storeLogo = (store: Store) => `/stores/${store.key}.svg`;

export function StoreLogo({ store, className }: { store: Store; className?: string }) {
  return (
    <img
      loading="lazy"
      src={storeLogo(store)}
      // Holds the logo's place until it is there. The classes set the size.
      width={Math.round(store.ratio * 1000)}
      height={1000}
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
