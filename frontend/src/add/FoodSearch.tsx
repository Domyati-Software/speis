import { type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useCategoryName, useFoods } from "../data/queries";
import { Icon } from "../ui/Icon";
import { type FoodChoice, namedCompactly, namedExactly, searchFoods } from "../ui/model";
import { type CloseOverlay, useOverlay } from "../ui/overlay";
import { SKELETON_KEYS, Tile, useLanguage, useName } from "../ui/parts";

import { receiptMatches } from "./lineSearch";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** A sheet over the add screen. Closes on Escape, browser Back, and on the backdrop. */
export function Sheet({
  label,
  onClose,
  children,
  tall = false,
  surface = "canvas",
  above,
}: {
  label: string;
  onClose: CloseOverlay;
  children: ReactNode;
  tall?: boolean;
  surface?: "canvas" | "card";
  above?: ReactNode;
}) {
  useOverlay(onClose);
  const dialogRef = useRef<HTMLElement>(null);
  const previousFocusRef = useRef<HTMLElement | null | undefined>(undefined);
  if (previousFocusRef.current === undefined && typeof document !== "undefined") {
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.contains(document.activeElement)) {
      const target =
        dialog.querySelector<HTMLElement>("[data-autofocus]") ??
        dialog.querySelector<HTMLElement>(FOCUSABLE) ??
        dialog;
      target.focus();
    }
    return () => {
      const previous = previousFocusRef.current;
      if (!previous) return;
      queueMicrotask(() => {
        // Strict Mode replays this effect while the sheet is still open.
        if (!dialog?.isConnected && previous.isConnected) previous.focus();
      });
    };
  }, []);

  const trapTab = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Tab") return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusables = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
      (el) => el.offsetParent !== null,
    );
    if (focusables.length === 0) {
      event.preventDefault();
      dialog.focus();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (!first || !last) return;
    if (event.shiftKey) {
      if (document.activeElement === first || !dialog.contains(document.activeElement)) {
        event.preventDefault();
        last.focus();
      }
    } else if (document.activeElement === last || !dialog.contains(document.activeElement)) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex flex-col items-center justify-end sm:justify-center">
      <button
        type="button"
        aria-label={label}
        tabIndex={-1}
        onClick={onClose}
        className={`absolute inset-0 animate-[fade-in_150ms_ease-out] ${surface === "card" ? "bg-black/40" : "bg-black/45"}`}
      />
      {above}
      <section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        onKeyDown={trapTab}
        className={`relative flex ${above ? "min-h-0 overflow-y-auto" : ""} w-full max-w-xl flex-col gap-3 rounded-t-[28px] px-4 text-ink outline-none sm:rounded-3xl sm:p-6 animate-[toast-in_180ms_ease-out] ${surface === "card" ? "max-h-[92dvh] bg-card pt-3 pb-[max(20px,env(safe-area-inset-bottom))] shadow-2xl" : `bg-canvas pt-2.5 pb-[max(16px,env(safe-area-inset-bottom))] ${tall ? "h-[88dvh]" : "max-h-[80dvh]"}`}`}
      >
        <span
          aria-hidden="true"
          className={`w-10 shrink-0 self-center rounded-full sm:hidden ${surface === "card" ? "h-1 bg-track" : "h-[5px] bg-bar-off"}`}
        />
        {children}
      </section>
    </div>
  );
}

export type FoodGuide = {
  foodId: string;
  prompt?: string;
  label: string;
  retry: string | undefined;
  clearRetry: () => void;
};
const guidedChoice = "rounded-2xl bg-amber-fill/15 ring-2 ring-inset ring-amber-line";

export function FoodGrid({
  guide,
  foods,
  onPick,
  limit = 8,
}: {
  foods: readonly FoodChoice[];
  onPick: (food: FoodChoice) => void;
  limit?: number;
  guide?: FoodGuide;
}) {
  const name = useName();
  return (
    <div className="grid grid-cols-4 gap-2">
      {foods.slice(0, limit).map((food) => (
        <button
          key={food.id}
          type="button"
          onClick={() => onPick(food)}
          className={`pressable flex min-h-[84px] flex-col items-center justify-center gap-1.5 food-row px-1 text-[13px] font-bold text-ink ${guide?.foodId === food.id ? guidedChoice : ""}`}
        >
          <Tile short={food.short} icon={food.icon} tile={food.tile} homemade={food.homemade} />
          <span className="w-full line-clamp-2 break-words hyphens-auto text-center leading-tight">
            {name(food.names)}
          </span>
        </button>
      ))}
    </div>
  );
}

export function FoodGridSkeleton() {
  return (
    <div className="grid grid-cols-4 gap-2" aria-busy="true">
      {SKELETON_KEYS.map((key) => (
        <span key={key} className="h-[84px] animate-skeleton rounded-2xl bg-card" />
      ))}
    </div>
  );
}

type SearchProps = {
  guide?: FoodGuide;
  householdId: string;
  initialQuery: string;
  title: string;
  onPick: (food: FoodChoice) => void;
  /** Names a new food on its own screen. */
  onCreate: (text: string) => void;
  /** What a new food is called before anything is typed, such as the scanned product's name. */
  newName?: string;
  /** In receipt review, show identifying details and offer creation after the matches. */
  receiptSearch?: boolean;
  onClose: () => void;
};

/** Food search in a sheet of its own, over a screen that has no sheet to search in. */
export function FoodSearch(props: SearchProps) {
  return (
    <Sheet label={props.title} onClose={props.onClose} tall>
      <FoodSearchPanel {...props} />
    </Sheet>
  );
}

/** The search field, a new food and the matches, in place of what the open sheet shows. */
export function FoodSearchPanel({
  guide,
  householdId,
  initialQuery,
  title,
  onPick,
  onCreate,
  newName,
  receiptSearch = false,
  onClose,
}: SearchProps) {
  const { t } = useTranslation();
  const language = useLanguage();
  const foods = useFoods(householdId).data;
  const [query, setQuery] = useState(initialQuery);
  const input = useRef<HTMLInputElement>(null);

  const prompt = !query.trim() ? guide?.prompt : undefined;
  useEffect(() => input.current?.focus(), []);

  return (
    <>
      <div className="grid grid-cols-[1fr_auto] items-center gap-2">
        <SearchField
          inputRef={input}
          label={title}
          describedBy={prompt ? "food-guide-tip" : undefined}
          query={query}
          onQuery={(text) => {
            if (guide?.retry) guide.clearRetry();
            setQuery(text);
          }}
          onEnter={() =>
            pickFirst(foods ?? [], query, language, onPick, onCreate, guide, receiptSearch)
          }
          onEscape={onClose}
        />
        <button
          type="button"
          onClick={onClose}
          className="min-h-11 shrink-0 rounded-xl px-2 font-extrabold text-brand-ink"
        >
          {t("common.cancel")}
        </button>
      </div>
      {guide?.retry && (
        <p
          role="alert"
          className="m-0 flex shrink-0 items-center gap-2 rounded-2xl bg-amber-fill px-3 py-2.5 text-sm font-extrabold text-amber-fill-ink"
        >
          <Icon name="warn" size={20} className="shrink-0" />
          {guide.retry}
        </p>
      )}
      <div className="-mx-4 flex-1 overflow-y-auto px-4 pb-2">
        {prompt ? (
          <GuideTip label={prompt} />
        ) : !foods ? (
          <FoodGridSkeleton />
        ) : query.trim() === "" ? (
          <>
            {newName && (
              <ul className="m-0 mb-3 list-none overflow-hidden rounded-2xl bg-card p-0">
                <CreateRow
                  label={t("add.createFood", { name: newName })}
                  onClick={() => onCreate(newName)}
                />
              </ul>
            )}
            <h2 className="mx-1 mt-1 mb-2 text-[13px] font-extrabold uppercase tracking-[0.04em] text-ink-3">
              {t("add.frequent")}
            </h2>
            <FoodGrid foods={foods} onPick={onPick} limit={16} guide={guide} />
          </>
        ) : (
          <FoodMatches
            householdId={householdId}
            foods={foods}
            query={query}
            onPick={onPick}
            onCreate={onCreate}
            guide={guide}
            receiptSearch={receiptSearch}
          />
        )}
      </div>
    </>
  );
}

/**
 * Food search in the sheet that is already open. While something is typed the matches stand in
 * for `children`, what the sheet shows otherwise. It keeps what is typed to itself, so a keystroke
 * renders only the search.
 */
export function InlineFoodSearch({
  householdId,
  inputRef,
  onSearching,
  onFocus,
  onPick,
  onCreate,
  children,
}: {
  householdId: string;
  inputRef: RefObject<HTMLInputElement | null>;
  /** Whether the field is in use: focused, or something typed. */
  onSearching: (searching: boolean) => void;
  onFocus: () => void;
  onPick: (food: FoodChoice) => void;
  onCreate: (text: string) => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const foods = useFoods(householdId).data;
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const searching = focused || query.trim() !== "";
  useEffect(() => onSearching(searching), [searching, onSearching]);

  const pick = (food: FoodChoice) => {
    setQuery("");
    inputRef.current?.blur();
    onPick(food);
  };
  const create = (text: string) => {
    setQuery("");
    onCreate(text);
  };

  const cancel = () => {
    setQuery("");
    inputRef.current?.blur();
  };

  return (
    <>
      <div className={searching ? "grid grid-cols-[1fr_auto] items-center gap-2" : "grid"}>
        <SearchField
          inputRef={inputRef}
          label={t("add.searchTitle.type")}
          query={query}
          onQuery={setQuery}
          onEnter={() => pickFirst(foods ?? [], query, language, pick, create)}
          onEscape={cancel}
          onFocus={() => {
            setFocused(true);
            onFocus();
          }}
          onBlur={() => setFocused(false)}
        />
        {searching && (
          <button
            type="button"
            // Keeps the field focused until the tap lands, so the button does not vanish first.
            onPointerDown={(event) => event.preventDefault()}
            onClick={cancel}
            className="min-h-11 shrink-0 rounded-xl px-2 font-extrabold text-brand-ink"
          >
            {t("common.cancel")}
          </button>
        )}
      </div>
      {query.trim() === "" ? (
        children
      ) : foods ? (
        <FoodMatches
          householdId={householdId}
          foods={foods}
          query={query}
          onPick={pick}
          onCreate={create}
        />
      ) : (
        <FoodGridSkeleton />
      )}
    </>
  );
}

export function SearchField({
  inputRef,
  label,
  placeholder,
  describedBy,
  query,
  onQuery,
  onEnter,
  onEscape,
  onFocus,
  onBlur,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  label: string;
  placeholder?: string;
  describedBy?: string;
  query: string;
  onQuery: (query: string) => void;
  onEnter: () => void;
  onEscape: () => void;
  onFocus?: () => void;
  onBlur?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <label className="field shrink-0">
      <Icon name="search" />
      <span className="sr-only">{label}</span>
      <input
        ref={inputRef}
        type="search"
        value={query}
        onChange={(event) => onQuery(event.target.value)}
        onFocus={onFocus}
        onBlur={onBlur}
        onKeyDown={(event) => {
          if (event.key === "Enter") onEnter();
          if (event.key === "Escape") {
            event.preventDefault();
            onEscape();
          }
        }}
        aria-describedby={describedBy}
        placeholder={placeholder ?? t("add.searchPlaceholder")}
        enterKeyHint="go"
        autoComplete="off"
      />
    </label>
  );
}

/** Enter picks the best match, or names a new food when nothing matches. */
function pickFirst(
  foods: readonly FoodChoice[],
  query: string,
  language: "de" | "en",
  onPick: (food: FoodChoice) => void,
  onCreate: (text: string) => void,
  guide?: FoodGuide,
  receiptSearch = false,
) {
  const matches = receiptSearch
    ? receiptMatches(foods, query, language).matches
    : searchFoods(foods, query, language);
  const first =
    (guide && matches.slice(0, 20).find((food) => guide.foodId === food.id)) ?? matches[0];
  if (first) onPick(first);
  else if (query.trim()) onCreate(query.trim());
}

// Only use a catalog key for these hints. A household can change a food's icon.
const clues = {
  tomato_paste: "add.receipt.clues.tomatoPaste",
  passata: "add.receipt.clues.passata",
  canned_tomatoes: "add.receipt.clues.cannedTomatoes",
  tomatoes: "add.receipt.clues.tomatoes",
  milk: "add.receipt.clues.milk",
  uht_milk: "add.receipt.clues.uht",
  cream: "add.receipt.clues.cream",
  sour_cream: "add.receipt.clues.sourCream",
} as const;

/** The foods matching what was typed, and a new food when none is called exactly that. */
function FoodMatches({
  guide,
  householdId,
  foods,
  query,
  onPick,
  onCreate,
  receiptSearch = false,
}: {
  householdId: string;
  foods: readonly FoodChoice[];
  query: string;
  onPick: (food: FoodChoice) => void;
  onCreate: (text: string) => void;
  guide?: FoodGuide;
  receiptSearch?: boolean;
}) {
  const { t } = useTranslation();
  const name = useName();
  const categoryName = useCategoryName(householdId);
  const language = useLanguage();
  const text = query.trim();
  const { matches, likely } = useMemo(
    () =>
      receiptSearch
        ? receiptMatches(foods, query, language)
        : { matches: searchFoods(foods, query, language), likely: undefined },
    [foods, query, language, receiptSearch],
  );
  const exact = matches.some(
    (food) => namedExactly(food.names, text) || namedCompactly(food.names, text),
  );
  const create = !exact && !likely && (
    <CreateRow label={t("add.createFood", { name: text })} onClick={() => onCreate(text)} />
  );
  return (
    <ul className="m-0 flex list-none flex-col overflow-hidden rounded-2xl bg-card p-0">
      {!receiptSearch && create}
      {receiptSearch && matches.length > 0 && (
        <li className="bg-canvas px-1 pb-2 text-sm font-extrabold text-ink-2">
          {t("add.receipt.matches")}
        </li>
      )}
      {matches.slice(0, 20).map((food, index) => (
        <li key={food.id} className="border-divider border-t first:border-t-0">
          {guide && guide.foodId === food.id && <GuideTip label={guide.label} />}
          <button
            type="button"
            aria-describedby={guide?.foodId === food.id ? "food-guide-tip" : undefined}
            onClick={() => onPick(food)}
            className={`flex min-h-14 w-full items-center gap-3 px-3.5 text-left text-base font-bold text-ink ${guide?.foodId === food.id ? guidedChoice : ""}`}
          >
            <Tile
              short={food.short}
              icon={food.icon}
              tile={food.tile}
              size={receiptSearch ? "lg" : "md"}
              homemade={food.homemade}
            />
            <span className="min-w-0 flex-1 py-2 [overflow-wrap:anywhere]">
              {name(food.names)}
              <span className="block text-xs font-semibold text-ink-2">
                {receiptSearch
                  ? food.key && Object.hasOwn(clues, food.key)
                    ? t(clues[food.key as keyof typeof clues])
                    : `${categoryName(food.category)} · ${t(`household.locations.kind.${food.locationKind}`)}`
                  : categoryName(food.category)}
              </span>
            </span>
            {receiptSearch &&
              (index === 0 &&
              (food === likely ||
                namedExactly(food.names, text) ||
                namedExactly(food.aliases, text)) ? (
                <span className="rounded-full bg-brand-soft px-2 py-1 text-xs font-extrabold text-brand-ink">
                  {t("add.receipt.likely")}
                </span>
              ) : (
                <Icon name="chevronRight" size={18} className="shrink-0 text-ink-2" />
              ))}
          </button>
        </li>
      ))}
      {receiptSearch && create}
    </ul>
  );
}

function GuideTip({ label }: { label: string }) {
  return (
    <div className="bg-canvas py-2">
      <div
        id="food-guide-tip"
        role="status"
        className="w-fit max-w-full rounded-2xl bg-amber-fill px-4 py-3 text-sm font-extrabold text-amber-fill-ink shadow-lg"
      >
        {label}
      </div>
    </div>
  );
}

export function CreateRow({
  label,
  onClick,
  tip,
}: {
  label: string;
  onClick: () => void;
  tip?: string;
}) {
  return (
    <li className="border-divider border-t first:border-t-0">
      {tip && <GuideTip label={tip} />}
      <button
        type="button"
        aria-describedby={tip ? "food-guide-tip" : undefined}
        onClick={onClick}
        className={`flex min-h-14 w-full items-center gap-3 px-3.5 text-left text-base font-extrabold text-brand-ink ${tip ? guidedChoice : ""}`}
      >
        <span className="flex size-[38px] items-center justify-center rounded-[11px] bg-brand-soft">
          <Icon name="plus" />
        </span>
        {label}
      </button>
    </li>
  );
}
