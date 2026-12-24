import { type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useCategoryName, useFoods } from "../data/queries";
import { Icon } from "../ui/Icon";
import { type FoodChoice, namedCompactly, namedExactly, searchFoods } from "../ui/model";
import { useSheetExit } from "../ui/motion";
import { type CloseOverlay, useOverlay } from "../ui/overlay";
import { SKELETON_KEYS, Tile, useLanguage, useName } from "../ui/parts";

import { receiptClues, receiptMatches } from "./lineSearch";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * A sheet over the add screen. Closes on Escape, browser Back, and on the backdrop. With
 * `guarded`, a tap on the backdrop keeps it open: a stray tap beside a sheet must not throw
 * away what someone chose in it. Its own close button, Escape and Back still close it.
 */
export function Sheet({
  label,
  onClose,
  children,
  tall = false,
  surface = "canvas",
  above,
  guarded = false,
  history = true,
}: {
  label: string;
  onClose: CloseOverlay;
  children: ReactNode;
  tall?: boolean;
  surface?: "canvas" | "card";
  above?: ReactNode;
  guarded?: boolean;
  history?: boolean;
}) {
  useOverlay(onClose, { history });
  // Outside the page, so that no moving row or block can carry the sheet along. A modal dialog
  // puts everything outside itself out of reach, so a sheet opened from one has to stay inside it.
  const [host] = useState(() =>
    typeof document === "undefined"
      ? null
      : ([...document.querySelectorAll<HTMLElement>("dialog:modal")].at(-1) ?? document.body),
  );
  const dialogRef = useRef<HTMLElement>(null);
  const backdropRef = useRef<HTMLButtonElement>(null);
  useSheetExit(dialogRef, backdropRef, host);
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
      // The sheet is still below the screen edge on its way in. Scrolling to it would jerk the page.
      target.focus({ preventScroll: true });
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

  if (!host) return null;
  return createPortal(
    <div className="fixed inset-0 z-[60] flex flex-col items-center justify-end sm:justify-center">
      <button
        ref={backdropRef}
        type="button"
        aria-label={guarded ? undefined : label}
        aria-hidden={guarded || undefined}
        disabled={guarded}
        tabIndex={-1}
        onClick={guarded ? undefined : onClose}
        className={`sheet-backdrop absolute inset-0 ${surface === "card" ? "bg-black/40" : "bg-black/45"}`}
      />
      {above}
      <section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        onKeyDown={trapTab}
        className={`relative flex ${above ? "min-h-0 overflow-y-auto" : ""} w-full max-w-xl flex-col gap-3 rounded-t-[28px] px-4 text-ink outline-none sm:rounded-3xl sm:p-6 sheet-panel ${surface === "card" ? "max-h-[92dvh] bg-card pt-3 pb-[max(20px,env(safe-area-inset-bottom))] shadow-2xl" : `bg-canvas pt-2.5 pb-[max(16px,env(safe-area-inset-bottom))] ${tall ? "h-[88dvh]" : "max-h-[80dvh]"}`}`}
      >
        <span
          aria-hidden="true"
          className={`w-10 shrink-0 self-center rounded-full sm:hidden ${surface === "card" ? "h-1 bg-track" : "h-[5px] bg-bar-off"}`}
        />
        {children}
      </section>
    </div>,
    host,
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

export type FoodSearchProps = {
  guide?: FoodGuide;
  householdId: string;
  initialQuery?: string;
  title: string;
  onPick: (food: FoodChoice) => void;
  /** Names a new food on its own screen. */
  onCreate: (text: string) => void;
  /** What a new food is called before anything is typed, such as the scanned product's name. */
  newName?: string;
  /** In receipt review, show identifying details and offer creation after the matches. */
  source?: "catalog" | "receipt";
  onClose: () => void;
};

/** Food search in a sheet of its own, over a screen that has no sheet to search in. */
export function FoodSearch(props: FoodSearchProps) {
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
  initialQuery = "",
  title,
  onPick,
  onCreate,
  newName,
  source = "catalog",
  onClose,
}: FoodSearchProps) {
  const { t } = useTranslation();
  const foods = useFoods(householdId).data;
  const [query, setQuery] = useState(initialQuery);
  const results = useFoodResults(foods, query, source, guide?.foodId);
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
          onEnter={() => results.pickFirst(onPick, onCreate)}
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
            results={results}
            onPick={onPick}
            onCreate={onCreate}
            guide={guide}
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
  const foods = useFoods(householdId).data;
  const [query, setQuery] = useState("");
  const results = useFoodResults(foods, query);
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
          onEnter={() => results.pickFirst(pick, create)}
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
        <FoodMatches householdId={householdId} results={results} onPick={pick} onCreate={create} />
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
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") {
            // Closing the sheet restores focus to its opener. Enter must not activate it again.
            event.preventDefault();
            onEnter();
          }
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

/** Enter and the visible rows share the ranking, including the guided choice. */
function useFoodResults(
  foods: readonly FoodChoice[] | undefined,
  query: string,
  source: FoodSearchProps["source"] = "catalog",
  guideId?: string,
) {
  const language = useLanguage();
  const text = query.trim();
  const receipt = source === "receipt";
  return useMemo(() => {
    const { matches, likely } =
      !foods || !text
        ? { matches: foods ?? [], likely: undefined }
        : receipt
          ? receiptMatches(foods, text, language)
          : { matches: searchFoods(foods, text, language), likely: undefined };
    const rows = matches.slice(0, 20);
    const first = rows.find((food) => food.id === guideId) ?? rows[0];
    const canCreate =
      !!text &&
      !likely &&
      !matches.some((food) => namedExactly(food.names, text) || namedCompactly(food.names, text));
    function pickFirst(onPick: FoodSearchProps["onPick"], onCreate: FoodSearchProps["onCreate"]) {
      if (first) onPick(first);
      else if (canCreate) onCreate(text);
    }
    return { text, receipt, rows, likely, canCreate, pickFirst };
  }, [foods, text, language, receipt, guideId]);
}

/** The foods matching what was typed, and a new food when none is called exactly that. */
function FoodMatches({
  guide,
  householdId,
  results,
  onPick,
  onCreate,
}: Pick<FoodSearchProps, "householdId" | "onPick" | "onCreate" | "guide"> & {
  results: ReturnType<typeof useFoodResults>;
}) {
  const { t } = useTranslation();
  const name = useName();
  const categoryName = useCategoryName(householdId);
  const { rows, text, receipt, likely, canCreate } = results;
  const subtitle = (food: FoodChoice) => {
    if (!receipt) return categoryName(food.category);
    const clue = food.key && receiptClues.get(food.key);
    return clue
      ? t(clue)
      : `${categoryName(food.category)} · ${t(`household.locations.kind.${food.locationKind}`)}`;
  };
  const create = canCreate && (
    <CreateRow label={t("add.createFood", { name: text })} onClick={() => onCreate(text)} />
  );
  return (
    <ul className="m-0 flex list-none flex-col overflow-hidden rounded-2xl bg-card p-0">
      {!receipt && create}
      {receipt && rows.length > 0 && (
        <li className="bg-canvas px-1 pb-2 text-sm font-extrabold text-ink-2">
          {t("add.receipt.matches")}
        </li>
      )}
      {rows.map((food, index) => (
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
              size={receipt ? "lg" : "md"}
              homemade={food.homemade}
            />
            <span className="min-w-0 flex-1 py-2 [overflow-wrap:anywhere]">
              {name(food.names)}
              <span className="block text-xs font-semibold text-ink-2">{subtitle(food)}</span>
            </span>
            {receipt &&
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
      {receipt && create}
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
