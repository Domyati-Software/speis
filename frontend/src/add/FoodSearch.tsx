import { type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useCategoryName, useFoods } from "../data/queries";
import { Icon } from "../ui/Icon";
import { type FoodChoice, namedCompactly, namedExactly, searchFoods } from "../ui/model";
import { SKELETON_KEYS, Tile, useLanguage, useName } from "../ui/parts";
import { Sheet } from "../ui/Sheet";

import { receiptClues, receiptMatches } from "./lineSearch";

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
          className={`pressable flex min-h-[84px] flex-col items-center justify-center gap-1.5 food-row px-1 text-note font-bold text-ink ${guide?.foodId === food.id ? guidedChoice : ""}`}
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
    <Sheet title={props.title} onClose={props.onClose} tall>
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
  standalone = false,
  autoFocus = true,
}: FoodSearchProps & {
  /** False where the keyboard would cover what someone is looking at while they search. */
  autoFocus?: boolean;
  /** Outside a sheet nothing else closes the search, so it brings its own Cancel. */
  standalone?: boolean;
}) {
  const { t } = useTranslation();
  const foods = useFoods(householdId).data;
  const [query, setQuery] = useState(initialQuery);
  const results = useFoodResults(foods, query, source, guide?.foodId);
  const input = useRef<HTMLInputElement>(null);

  const prompt = !query.trim() ? guide?.prompt : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the field that opens takes focus
  useEffect(() => {
    if (autoFocus) input.current?.focus();
  }, []);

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
        {standalone && (
          <button type="button" onClick={onClose} className="pressable action-text shrink-0">
            {t("common.cancel")}
          </button>
        )}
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
            <h2 className="mx-1 mt-1 mb-2 section-label">{t("add.frequent")}</h2>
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
            className="pressable action-text shrink-0"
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
        <span className="flex size-[38px] shrink-0 items-center justify-center rounded-xl bg-brand-soft">
          <Icon name="plus" />
        </span>
        <span className="min-w-0">{label}</span>
      </button>
    </li>
  );
}
