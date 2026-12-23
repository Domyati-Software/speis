import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { type FoodGuide, FoodSearchPanel, Sheet } from "../add/FoodSearch";
import { NewProduct, type NewProductAdd } from "../add/NewProduct";
import { storeName } from "../add/ReceiptStores";
import { creationCommands, setFoodCommand } from "../data/commands";
import { codeTail } from "../data/map";
import { useHousehold, useRememberedLinks } from "../data/queries";
import type { Command } from "../data/speis";
import { Icon } from "./Icon";
import type { FoodChoice, LinkKey, RememberedLink, StockItem } from "./model";
import { useName } from "./parts";
import { useUndoable } from "./toast";

/** The amber mark of a link Speis guessed and nobody checked. */
export function GuessMark() {
  const { t } = useTranslation();
  return (
    <span
      role="img"
      aria-label={t("add.receipt.guessed")}
      title={t("add.receipt.guessed")}
      className="flex size-5 shrink-0 items-center justify-center rounded-full bg-amber-fill text-xs font-extrabold text-amber-fill-ink"
    >
      ?
    </span>
  );
}

/** The household's link for a lot's code or line, once the list has loaded. */
export function useLinkOf(householdId: string, key: LinkKey | null): RememberedLink | undefined {
  const links = useRememberedLinks(householdId);
  if (!key) return undefined;
  return links?.find((link) => link.source === key.source && link.key === key.key);
}

/**
 * What a person calls a code or line, and the search title for it: "MEERSALZSCHINKEN" and "Was
 * ist MEERSALZSCHINKEN?", or for an Aldi line known only by its article number "Aldi-Artikel"
 * and "Was ist dieser Aldi-Artikel?".
 */
export function useLinkWords(name: string | null, store: string | null) {
  const { t } = useTranslation();
  const label =
    name ?? t("fix.unnamed", { store: (store ? storeName(store) : null) ?? t("fix.receipt") });
  return { label, title: name ? t("fix.title", { name }) : t("fix.titleUnnamed", { what: label }) };
}

/**
 * A lot's code or line by its link's name, else the variety, else the last digits of a code.
 * A line's key is no name: Aldi's is an article number.
 */
function sourceName(
  key: LinkKey | null,
  link: RememberedLink | undefined,
  variant: string | null,
): string | null {
  if (link) return link.name;
  if (key?.source === "barcode") return variant ?? codeTail(key.key);
  return variant;
}

/** Where a lot came from, under "Nicht Salz?": "Vom Bon bei REWE" or "Gescannt: …0613". */
export function useSourceLine(householdId: string, item: StockItem): string | null {
  const { t } = useTranslation();
  const link = useLinkOf(householdId, item.source);
  const { label } = useLinkWords(sourceName(item.source, link, item.variant), null);
  if (!item.source) return null;
  if (item.source.source === "barcode") {
    return t("fix.scanned", { code: codeTail(item.source.key) });
  }
  const store = link?.store ? storeName(link.store) : null;
  return store ? t("fix.fromReceiptAt", { store }) : t("fix.fromReceipt", { name: label });
}

export function FixHeading({
  title,
  hint,
  receiptSearch,
}: {
  title: string;
  hint: string;
  receiptSearch?: boolean;
}) {
  return (
    <div>
      <h2 className="sheet-title">{title}</h2>
      <p
        className={
          receiptSearch
            ? "mt-2 rounded-xl bg-amber-fill/25 px-3 py-2 text-sm font-bold text-amber-ink [overflow-wrap:anywhere]"
            : "mt-1 mb-0 break-words text-sm font-semibold text-ink-2"
        }
      >
        {hint}
      </p>
    </div>
  );
}

/**
 * "Was ist MEERSALZSCHINKEN?" with the food search: which food a receipt line or code is, for a
 * lot, a remembered link or a line of the receipt under review. `children` sit under the search
 * and stay in view while something is typed.
 */
export function FixSearchSheet({
  guide,
  householdId,
  title,
  hint,
  initialQuery = "",
  newName,
  receiptSearch = false,
  onPick,
  onCreate,
  onClose,
  children,
}: {
  householdId: string;
  title: string;
  guide?: FoodGuide;
  /** The line under the title: what to do, or what the receipt printed. */
  hint: string;
  initialQuery?: string;
  /** What a new food is called before anything is typed. */
  newName?: string;
  /** Offers a new food after the matches, since a match is what the line most likely is. */
  receiptSearch?: boolean;
  onPick: (food: FoodChoice) => void;
  onCreate: (text: string) => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  return (
    <Sheet label={title} onClose={onClose} tall>
      <FixHeading title={title} hint={hint} receiptSearch={receiptSearch} />
      <FoodSearchPanel
        guide={guide}
        householdId={householdId}
        initialQuery={initialQuery}
        title={title}
        newName={newName}
        receiptSearch={receiptSearch}
        onPick={onPick}
        onCreate={onCreate}
        onClose={onClose}
      />
      {children}
    </Sheet>
  );
}

/** "Kein Lebensmittel" under the search of a fix sheet. */
export function NotFoodButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={onClick}
      className="pressable flex min-h-14 shrink-0 items-center gap-3 rounded-2xl border-[1.5px] border-dashed border-line px-3.5 text-left text-base font-extrabold"
    >
      <Icon name="ban" className="text-ink-3" />
      <span className="flex-1">{t("add.receipt.notFood")}</span>
    </button>
  );
}

/**
 * "Was ist MEERSALZSCHINKEN?": the lot is another food, or no food at all. Speis moves the lot
 * and links its code or line to the answer, with undo.
 */
export function FixLotSheet({
  householdId,
  item,
  onClose,
}: {
  householdId: string;
  item: StockItem & { source: LinkKey };
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const name = useName();
  const undoable = useUndoable(householdId);
  const locations = useHousehold(householdId).data?.locations ?? [];
  const [creating, setCreating] = useState<string | null>(null);
  const link = useLinkOf(householdId, item.source);
  const { label: what, title } = useLinkWords(
    sourceName(item.source, link, item.variant),
    link?.store ?? null,
  );

  const move = (foodId: string | null, message: string, before: Command[] = []) => {
    onClose();
    undoable(setFoodCommand(item, foodId), message, before);
  };
  const pick = (food: FoodChoice) =>
    food.id === item.foodId
      ? onClose()
      : move(food.id, t("fix.moved", { name: what, food: name(food.names) }));
  const addNew = (product: NewProductAdd) =>
    move(
      product.create.id,
      t("fix.moved", { name: what, food: product.create.name }),
      creationCommands(product),
    );

  if (creating !== null) {
    return (
      <NewProduct
        householdId={householdId}
        barcode={null}
        initialName={creating}
        locations={locations}
        backLabel={t("common.back")}
        submitLabel={t("flows.manual.createAndUse")}
        showDate={false}
        onBack={() => setCreating(null)}
        onPickExisting={pick}
        onAdd={addNew}
      />
    );
  }

  return (
    <FixSearchSheet
      householdId={householdId}
      title={title}
      hint={t(item.source.source === "barcode" ? "fix.hintCode" : "fix.hintLine")}
      onPick={pick}
      onCreate={setCreating}
      onClose={onClose}
    >
      <NotFoodButton onClick={() => move(null, t("fix.notFood", { name: what }))} />
    </FixSearchSheet>
  );
}
