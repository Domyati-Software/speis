import { type FormEvent, type KeyboardEvent, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type VariantChip, variantChips } from "../add/variants";
import { normalizeVariant, variantFrom } from "../data/apply";
import { type ShoppingTarget, shoppingAddCommand, shoppingTarget } from "../data/commands";
import { shoppingId } from "../data/map";
import {
  useBarcodeLinks,
  useCommands,
  useFoods,
  useLoadFoods,
  useShopping,
  useStock,
} from "../data/queries";
import { Icon } from "./Icon";
import {
  compactText,
  type FoodChoice,
  lotName,
  matchesQuery,
  type ShoppingItem,
  splitQuantity,
  suggestFoods,
} from "./model";
import { Tile, useLanguage, useName } from "./parts";
import { ShoppingStockSheet } from "./ShoppingStockSheet";
import { countLabel } from "./StockCard";
import { matchingStockLots, type ShoppingStockCheck } from "./shoppingStockCheck";

type Option =
  | { kind: "food"; food: FoodChoice; variant: string | null }
  | { kind: "text"; text: string };

const keyOf = (option: Option) =>
  option.kind === "food" ? `${option.food.id}|${option.variant ?? ""}` : "text";

/**
 * Longest name or alias prefix followed by a separator (e.g. "Joghurt Erdbeere",
 * "Paprika Pulver edelsüß", or "Chili Pulver scharf" matching "Chilipulver"), so a shorter food
 * name ("Paprika", "Chili") never hijacks a longer compound or alias as a variant.
 */
function variantPrefixMatch(
  food: Pick<FoodChoice, "names" | "aliases">,
  trimmed: string,
  shownName: string,
): { length: number; extra: string } | null {
  const wordMatches = [...trimmed.matchAll(/[^\s·:-]+/g)];
  if (wordMatches.length < 2) return null;
  const candidates = [shownName, ...Object.values(food.names), ...food.aliases];
  const literalSet = new Set(candidates.map((c) => c.toLocaleLowerCase()));
  const compactSet = new Set(candidates.map(compactText).filter((c) => c.length >= 4));
  for (let count = wordMatches.length - 1; count >= 1; count--) {
    const token = wordMatches[count - 1];
    if (!token || token.index === undefined) continue;
    const end = token.index + token[0].length;
    const prefix = trimmed.slice(0, end);
    const matched =
      literalSet.has(prefix.toLocaleLowerCase()) ||
      (count >= 2 && compactSet.has(compactText(prefix)));
    if (!matched) continue;
    const extra = normalizeVariant(variantFrom(trimmed.slice(end).replace(/^[\s·:-]+/, "")));
    if (extra) return { length: end, extra };
  }
  return null;
}

/**
 * If the user typed "<food name> <extra>" (e.g. "Joghurt Erdbeere" or "Mehl 405"), returns the
 * extra part as a variant, plus any catalog variants matching that prefix. Only the suggestion(s)
 * matching the longest prefix produce variants.
 */
export function shoppingVariantOptions(
  suggestions: readonly FoodChoice[],
  query: string,
  shownName: (food: FoodChoice) => string,
  chipsFor: (food: FoodChoice) => readonly VariantChip[],
): Option[] {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const matched = suggestions
    .map((food) => {
      const match = variantPrefixMatch(food, trimmed, shownName(food));
      return match ? { food, ...match } : null;
    })
    .filter(
      (entry): entry is { food: FoodChoice; length: number; extra: string } => entry !== null,
    );
  if (!matched.length) return [];
  const longest = Math.max(...matched.map((entry) => entry.length));
  const results: Option[] = [];
  for (const { food, extra } of matched.filter((entry) => entry.length === longest)) {
    const seen = new Set<string>();
    const options: Option[] = [];
    for (const { value, label } of chipsFor(food)) {
      if (!matchesQuery(label, extra) && !matchesQuery(value, extra)) continue;
      if (seen.has(value.toLocaleLowerCase())) continue;
      seen.add(value.toLocaleLowerCase());
      seen.add(label.toLocaleLowerCase());
      options.push({ kind: "food", food, variant: value });
    }
    if (!seen.has(extra.toLocaleLowerCase())) {
      options.unshift({ kind: "food", food, variant: extra });
    }
    results.push(...options.slice(0, 3));
  }
  return results.slice(0, 3);
}

/**
 * The shopping list's add field. While someone types it suggests foods, so "zwi" puts Zwiebeln
 * on the list with one tap, "2x zwi" puts two, and "Joghurt Erdbeere" suggests the variety.
 * Enter or + adds the highlighted suggestion, or else resolves the typed name or alias.
 */
export function ShoppingAdd({
  householdId,
  autoFocus = false,
}: {
  householdId: string;
  autoFocus?: boolean;
}) {
  const { t } = useTranslation();
  const { data: items } = useShopping(householdId);
  const name = useName();
  const language = useLanguage();
  const { send } = useCommands(householdId);
  const foods = useFoods(householdId).data;
  const loadFoods = useLoadFoods(householdId);
  const stock = useStock(householdId).data;
  const links = useBarcodeLinks(householdId);
  const usedVariants = useMemo(() => {
    const map = new Map<string, string[]>();
    const add = (foodId: string, variant: string | null | undefined) => {
      if (!variant) return;
      const list = map.get(foodId);
      if (list) list.push(variant);
      else map.set(foodId, [variant]);
    };
    for (const item of stock ?? []) add(item.foodId, item.variant);
    for (const link of links) add(link.food_id, link.variant);
    return map;
  }, [stock, links]);
  const chipsFor = (food: FoodChoice) =>
    variantChips(usedVariants.get(food.id) ?? [], food.variants, language);
  const [check, setCheck] = useState<ShoppingStockCheck | null>(null);
  const [text, setText] = useState("");
  // The highlighted option by its key, so a list that reorders under it never moves the choice.
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [hidden, setHidden] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const handleBlur = (event: React.FocusEvent) => {
    if (!container.current?.contains(event.relatedTarget)) setHidden(true);
  };

  const { quantity, name: query } = splitQuantity(text);
  const suggestions = suggestFoods(foods ?? [], query, language);
  const typed = foods && query ? shoppingTarget(query, foods) : null;
  const variantMatches = shoppingVariantOptions(
    suggestions,
    query,
    (food) => name(food.names),
    chipsFor,
  );
  const options: Option[] = [
    ...variantMatches,
    ...suggestions.map((food): Option => ({ kind: "food", food, variant: null })),
  ];
  if (suggestions.length > 0 && typed && "text" in typed)
    options.push({ kind: "text", text: typed.text });
  const active = options.findIndex((option) => keyOf(option) === activeKey);
  const open = !hidden && options.length > 0;
  const listed = useMemo(
    () =>
      new Map(
        (items ?? []).flatMap((item) =>
          item.foodId ? [[shoppingId({ food_id: item.foodId, variant: item.variant }), item]] : [],
        ),
      ),
    [items],
  );

  const clear = () => {
    setText("");
    setActiveKey(null);
    input.current?.focus();
  };
  const selection = (foodId: string, variant: string | null) => {
    const item = listed.get(shoppingId({ food_id: foodId, variant }));
    const lots = stock && (!item || item.checked) ? matchingStockLots(stock, foodId, variant) : [];
    return { item, lots };
  };
  const add = (target: ShoppingTarget, catalog = foods) => {
    if ("food_id" in target) {
      const food = catalog?.find((f) => f.id === target.food_id);
      const variant = target.variant ?? null;
      const { lots } = selection(target.food_id, variant);
      if (food && lots.length) {
        input.current?.blur();
        setCheck({ food, variant, quantity, lots });
        return;
      }
    }
    // A cold or offline stock query must never hold a submitted entry outside the outbox.
    send(shoppingAddCommand(target, quantity));
  };

  const pick = (option: Option) => {
    const target =
      option.kind === "food"
        ? { food_id: option.food.id, ...(option.variant ? { variant: option.variant } : {}) }
        : { text: option.text };
    clear();
    add(target);
  };

  /** Wait for a cold catalog before deciding whether the typed text identifies a food. */
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const chosen = options[active];
    if (chosen) return pick(chosen);
    if (!query) return;
    clear();
    const known = foods ?? (await loadFoods().catch(() => []));
    add(typed ?? shoppingTarget(query, known), known);
  };

  const move = (step: number) => {
    const next = active < 0 && step < 0 ? options.length - 1 : active + step;
    const option = options[(next + options.length) % options.length];
    setActiveKey(option ? keyOf(option) : null);
  };

  const keyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (!open || event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      move(1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      move(-1);
    } else if (event.key === "Escape") {
      event.preventDefault();
      setHidden(true);
      setActiveKey(null);
    }
  };

  const status = (item: ShoppingItem) =>
    item.checked ? t("shopping.inBasket") : t("shopping.onList", { more: quantity });

  return (
    <div ref={container} className="flex flex-col gap-1.5">
      <form onSubmit={(event) => void submit(event)} className="flex gap-2">
        <label className="field flex-1">
          <span className="sr-only">{t("shopping.addLabel")}</span>
          <input
            ref={input}
            // biome-ignore lint/a11y/noAutofocus: only where a tap just asked for this field
            autoFocus={autoFocus}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setActiveKey(null);
              setHidden(false);
            }}
            onKeyDown={keyDown}
            onFocus={() => setHidden(false)}
            onBlur={handleBlur}
            role="combobox"
            aria-expanded={open}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
            autoComplete="off"
            placeholder={t("shopping.addPlaceholder")}
            enterKeyHint="done"
          />
        </label>
        <button
          type="submit"
          aria-label={t("shopping.addButton")}
          // Keeps the focus and the keyboard in the field between adds.
          onPointerDown={(event) => event.preventDefault()}
          className="pressable flex size-(--field-size) shrink-0 items-center justify-center rounded-2xl bg-brand text-white"
        >
          <Icon name="plus" size={24} />
        </button>
      </form>
      {query && !stock && (
        <p role="status" className="m-0 px-1 text-xs font-semibold text-ink-2">
          {t("shopping.stock.direct")}
        </p>
      )}
      <div
        id={listId}
        role="listbox"
        aria-label={t("shopping.suggestions")}
        hidden={!open}
        className="flex flex-col overflow-hidden rounded-2xl bg-card"
      >
        {open &&
          options.map((option, index) => {
            const { item, lots } =
              option.kind === "food"
                ? selection(option.food.id, option.variant)
                : { item: undefined, lots: [] };
            const inStock = lots.reduce((sum, lot) => sum + lot.units, 0);
            const chips =
              option.kind === "food" && option.variant === null
                ? chipsFor(option.food).slice(0, 4)
                : [];
            return (
              <div key={keyOf(option)} className="border-divider border-t first:border-t-0">
                <div
                  id={`${listId}-${index}`}
                  role="option"
                  tabIndex={-1}
                  aria-selected={index === active}
                  // Keeps the focus in the field, so a tap adds the item instead of closing the list.
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => pick(option)}
                  // Never focused, since the field keeps the focus; Biome asks for it with onClick.
                  onKeyDown={(event) => event.key === "Enter" && pick(option)}
                  className={`flex min-h-12 cursor-pointer items-center gap-3 px-3.5 py-1.5 text-base font-bold text-ink max-[20rem]:flex-wrap max-[20rem]:justify-end ${index === active ? "bg-brand-soft" : ""}`}
                >
                  {option.kind === "food" ? (
                    <>
                      <Tile
                        short={option.food.short}
                        icon={option.food.icon}
                        variant={option.variant}
                        tile={option.food.tile}
                        size="sm"
                        homemade={option.food.homemade}
                      />
                      <span className="min-w-0 flex-1 break-words max-[20rem]:basis-40">
                        {lotName(name(option.food.names), option.food, option.variant, language)}
                        {quantity > 1 && (
                          <span className="ml-1 text-xs font-semibold text-ink-2">×{quantity}</span>
                        )}
                      </span>
                      {lots[0] && (
                        <span
                          className={`shrink-0 rounded-full px-2 py-1 text-xs font-bold ${inStock === 1 ? "bg-brand-soft text-brand-ink" : "bg-amber-fill text-amber-fill-ink"}`}
                        >
                          {t("shopping.stock.atHome", {
                            amount: countLabel(t, { ...lots[0], units: inStock }) ?? inStock,
                          })}
                        </span>
                      )}
                      {item && !lots.length && (
                        <span className="shrink-0 text-xs font-semibold text-ink-2">
                          {status(item)}
                        </span>
                      )}
                    </>
                  ) : (
                    <>
                      <span className="flex size-[34px] shrink-0 items-center justify-center text-ink-2">
                        <Icon name="plus" size={18} />
                      </span>
                      <span className="min-w-0 flex-1 break-words text-ink-2">
                        {t("shopping.addText", { name: option.text })}
                        {quantity > 1 && (
                          <span className="ml-1 text-xs font-semibold">×{quantity}</span>
                        )}
                      </span>
                    </>
                  )}
                </div>
                {option.kind === "food" && chips.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 px-3.5 pb-2 pl-[60px]">
                    {chips.map(({ value: variant, label }) => (
                      <button
                        key={variant}
                        type="button"
                        onPointerDown={(event) => event.preventDefault()}
                        onBlur={handleBlur}
                        onClick={() => pick({ kind: "food", food: option.food, variant })}
                        className="pressable inline-flex min-h-7 max-w-full max-[20rem]:min-h-11 items-center rounded-3xl border border-line bg-canvas px-2.5 text-left text-xs font-bold text-ink-2 [overflow-wrap:anywhere] hover:border-brand hover:text-brand-ink"
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
      </div>
      {check && (
        <ShoppingStockSheet
          householdId={householdId}
          check={check}
          onClose={() => setCheck(null)}
        />
      )}
    </div>
  );
}
