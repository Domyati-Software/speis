import { useTranslation } from "react-i18next";
import type { Language } from "../ui/model";

/** A store as a logo row shows it. Without a logo it shows its name. */
export type Store = { name: string; logo?: string };

type ReceiptStore = Store &
  (
    | { key: "kaufland" | "billa"; byEmail: false }
    | { key: "rewe" | "nahkauf" | "edeka" | "wolt"; byEmail: true }
  );

/**
 * The stores whose PDF receipts the backend parses, keyed like `PARSERS` in `receipts/stores.py`.
 * A store without a logo shows its name. `byEmail`: the store mails the eBon, so it can be
 * forwarded to the household's receipt address. Wolt counts only for Wolt Market orders.
 */
export const RECEIPT_STORES: readonly ReceiptStore[] = [
  { key: "kaufland", name: "Kaufland", logo: "/stores/kaufland.svg", byEmail: false },
  { key: "rewe", name: "REWE", logo: "/stores/rewe.svg", byEmail: true },
  { key: "nahkauf", name: "Nahkauf", logo: "/stores/nahkauf.svg", byEmail: true },
  { key: "edeka", name: "EDEKA", logo: "/stores/edeka.svg", byEmail: true },
  { key: "wolt", name: "Wolt Market", logo: "/stores/wolt.svg", byEmail: true },
  { key: "billa", name: "BILLA", byEmail: false },
];

/** The stores whose receipts the backend reads from a photo or screenshots, in `PHOTO_PARSERS`
 * order. Aldi is read only from a photo. */
export const PHOTO_STORES: readonly (Store & { key: string })[] = [
  { key: "aldi", name: "Aldi", logo: "/stores/aldi.svg" },
  ...["rewe", "edeka", "billa"].map(
    (key) => RECEIPT_STORES.find((store) => store.key === key) as ReceiptStore,
  ),
];

const STORES = [...RECEIPT_STORES, ...PHOTO_STORES];

/** The stores that mail their eBon, each with a forwarding guide on the Household screen. */
export const EMAIL_STORES = RECEIPT_STORES.filter(
  (store): store is Extract<ReceiptStore, { byEmail: true }> => store.byEmail,
);

/** The backend's key for a receipt of a store without rules of its own, whose name it does
 * not know. */
export const OTHER_STORE = "other";

/** "REWE" for the backend's store key `rewe`, "Aldi" for `aldi`, null for `other`. */
export function storeName(key: string): string | null {
  if (key === OTHER_STORE) return null;
  return STORES.find((store) => store.key === key)?.name ?? key;
}

/** "Kaufland und REWE": the stores as one phrase, for a message. */
export function storeList(language: Language, stores: readonly string[]) {
  return new Intl.ListFormat(language, { type: "conjunction" }).format(stores);
}

/** A store's logo, or its name where Speis has no logo. */
export function StoreLogo({ store }: { store: Store }) {
  return store.logo ? (
    <img
      src={store.logo}
      alt={store.name}
      title={store.name}
      className="h-5 w-auto rounded-[4px]"
    />
  ) : (
    <span className="flex h-5 items-center rounded-[4px] bg-chip px-1 text-[11px] font-extrabold text-chip-ink">
      {store.name}
    </span>
  );
}

/** A row of store logos, by default every store whose PDF receipt Speis reads. */
export function ReceiptStores({
  stores = RECEIPT_STORES,
  label,
}: {
  stores?: readonly Store[];
  label?: string;
}) {
  const { t } = useTranslation();
  return (
    <ul
      aria-label={label ?? t("add.receipt.stores")}
      className="m-0 flex list-none flex-wrap items-center gap-1.5 p-0"
    >
      {stores.map((store) => (
        <li key={store.name} className="flex">
          <StoreLogo store={store} />
        </li>
      ))}
    </ul>
  );
}
