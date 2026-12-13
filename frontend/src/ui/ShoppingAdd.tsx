import {
  type FormEvent,
  type KeyboardEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { variantChips } from "../add/variants";
import { normalizeVariant, variantFrom } from "../data/apply";
import { type ShoppingTarget, shoppingAddCommand, shoppingTarget } from "../data/commands";
import { shoppingId } from "../data/map";
import { countedUnits } from "../data/optimistic";
import { useBarcodeLinks, useFoods, useLoadFoods, useStock } from "../data/queries";
import { Icon } from "./Icon";
import {
  type FoodChoice,
  lotName,
  matchesQuery,
  namedExactly,
  type ShoppingItem,
  splitQuantity,
  suggestFoods,
} from "./model";
import { Tile, useLanguage, useName } from "./parts";
import { ShoppingStockSheet } from "./ShoppingStockSheet";
import { countLabel } from "./StockCard";
import { matchingStockLots, type ShoppingStockCheck } from "./shoppingStockCheck";
import { useUndoable } from "./toast";

type Option =
  | { kind: "food"; food: FoodChoice; variant: string | null }
  | { kind: "text"; text: string };

const keyOf = (option: Option) =>
  option.kind === "food" ? `${option.food.id}|${option.variant ?? ""}` : "text";

/**
 * If the user typed "<food name> <extra>" (e.g. "Joghurt Erdbeere" or "Mehl 405"), returns the
 * extra part as a variant, plus any catalog variants matching that prefix.
 */
function variantOptions(
  food: FoodChoice,
  query: string,
  shownName: string,
  chips: readonly string[],
): Option[] {
  const trimmed = query.trim();
  const names = [shownName, ...Object.values(food.names)];
  let extra: string | null = null;
  for (const n of names) {
    if (
      trimmed.length > n.length &&
      trimmed.toLocaleLowerCase().startsWith(n.toLocaleLowerCase())
    ) {
      const rest = trimmed.slice(n.length);
      if (/^[\s·:-]+/.test(rest)) {
        extra = normalizeVariant(variantFrom(rest.replace(/^[\s·:-]+/, "")));
        break;
      }
    }
  }
  if (!extra) return [];
  const results: Option[] = [];
  const seen = new Set<string>();
  for (const v of chips) {
    if (matchesQuery(v, extra)) {
      const normalized = normalizeVariant(v);
      if (normalized && !seen.has(normalized.toLocaleLowerCase())) {
        seen.add(normalized.toLocaleLowerCase());
        results.push({ kind: "food", food, variant: normalized });
      }
    }
  }
  if (!seen.has(extra.toLocaleLowerCase())) {
    results.unshift({ kind: "food", food, variant: extra });
  }
  return results.slice(0, 3);
}

/**
 * The shopping list's add field. While someone types it suggests foods, so "zwi" puts Zwiebeln
 * on the list with one tap, "2x zwi" puts two, and "Joghurt Erdbeere" suggests the variety.
 * Enter or + adds the highlighted suggestion, or else what was typed: a food with exactly that
 * name, or the text as written.
 */
export function ShoppingAdd({
  householdId,
  items,
}: {
  householdId: string;
  items: readonly ShoppingItem[];
}) {
  const { t } = useTranslation();
  const name = useName();
  const language = useLanguage();
  const undoable = useUndoable(householdId);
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
    variantChips(usedVariants.get(food.id) ?? [], food.variants);
  const [pendingAdds, setPendingAdds] = useState<
    { target: ShoppingTarget; quantity: number; label: string }[]
  >([]);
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
  const exact = suggestions.some((food) => namedExactly(food.names, query));
  const variantMatches = suggestions
    .flatMap((food) => variantOptions(food, query, name(food.names), chipsFor(food)))
    .slice(0, 3);
  const options: Option[] = [
    ...variantMatches,
    ...suggestions.map((food): Option => ({ kind: "food", food, variant: null })),
  ];
  if (suggestions.length > 0 && !exact) options.push({ kind: "text", text: query });
  const active = options.findIndex((option) => keyOf(option) === activeKey);
  const open = !hidden && options.length > 0;
  const listed = useMemo(
    () =>
      new Map(
        items.flatMap((item) =>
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
  useEffect(() => {
    const next = pendingAdds[0];
    if (!next || check) return;
    const { target, quantity } = next;
    if ("food_id" in target) {
      if (!stock || !foods) return;
      const item = listed.get(shoppingId(target));
      const food = foods.find((food) => food.id === target.food_id);
      const variant = target.variant ?? null;
      if (food && (!item || item.checked)) {
        const lots = matchingStockLots(stock, food.id, variant);
        if (lots.length > 0) {
          input.current?.blur();
          setCheck({ food, variant, quantity, lots });
          setPendingAdds((queue) => queue.slice(1));
          return;
        }
      }
    }
    undoable(shoppingAddCommand(target, quantity), t("shopping.added", { name: next.label }));
    setPendingAdds((queue) => queue.slice(1));
  }, [pendingAdds, check, foods, stock, listed, undoable, t]);

  const add = (target: ShoppingTarget, label = query) =>
    setPendingAdds((queue) => [...queue, { target, quantity, label }]);

  const pick = (option: Option) => {
    clear();
    if (option.kind === "text") return add({ text: option.text });
    add(
      { food_id: option.food.id, variant: option.variant },
      lotName(name(option.food.names), option.food, option.variant),
    );
  };

  /** What was typed is a food with exactly that name, or else a note. Before the catalog has
   * arrived that is not known yet, so the entry waits for it rather than become a note. */
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const chosen = options[active];
    if (chosen) return pick(chosen);
    if (!query) return;
    clear();
    const known = foods ?? (await loadFoods().catch(() => []));
    add(shoppingTarget(query, known));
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
        <label className="flex h-12 min-w-0 flex-1 items-center gap-2 rounded-xl border border-line bg-card px-3 focus-within:border-brand">
          <span className="sr-only">{t("shopping.addLabel")}</span>
          <Icon name="search" size={18} className="text-ink-3" />
          <input
            ref={input}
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
            className="min-w-0 flex-1 bg-transparent text-base text-ink outline-none placeholder:text-sm placeholder:text-ink-2"
          />
        </label>
        <button
          type="submit"
          aria-label={t("shopping.addButton")}
          // Keeps the focus and the keyboard in the field between adds.
          onPointerDown={(event) => event.preventDefault()}
          className="pressable flex size-12 shrink-0 items-center justify-center rounded-xl bg-brand text-white"
        >
          <Icon name="plus" size={24} />
        </button>
      </form>
      <div
        id={listId}
        role="listbox"
        aria-label={t("shopping.suggestions")}
        hidden={!open}
        className="flex flex-col overflow-hidden rounded-2xl bg-card"
      >
        {open &&
          options.map((option, index) => {
            const item =
              option.kind === "food"
                ? listed.get(shoppingId({ food_id: option.food.id, variant: option.variant }))
                : undefined;
            const lots =
              option.kind === "food" && !item
                ? matchingStockLots(stock ?? [], option.food.id, option.variant)
                : [];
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
                  className={`flex min-h-12 cursor-pointer items-center gap-2 px-3 py-1.5 text-sm font-semibold text-ink ${index === active ? "bg-brand-soft" : ""}`}
                >
                  {option.kind === "food" ? (
                    <>
                      <Tile
                        short={option.food.short}
                        icon={option.food.icon}
                        tile={option.food.tile}
                        size="badge"
                        homemade={option.food.homemade}
                      />
                      <span className="min-w-0 flex-1 break-words">
                        {lotName(name(option.food.names), option.food, option.variant)}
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
                      {item && (
                        <span className="shrink-0 text-xs font-semibold text-ink-2">
                          {status(item)}
                        </span>
                      )}
                    </>
                  ) : (
                    <>
                      <span className="flex size-9 shrink-0 items-center justify-center text-ink-2">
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
                  <div className="flex flex-wrap gap-1.5 pr-3 pb-2 pl-14">
                    {chips.map((variant) => (
                      <button
                        key={variant}
                        type="button"
                        onPointerDown={(event) => event.preventDefault()}
                        onBlur={handleBlur}
                        onClick={() => pick({ kind: "food", food: option.food, variant })}
                        className="pressable inline-flex min-h-7 items-center rounded-full border border-line bg-canvas px-2.5 text-xs font-bold text-ink-2 hover:border-brand hover:text-brand-ink"
                      >
                        {variant}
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
          alreadyListed={listed.get(shoppingId({ food_id: check.food.id }))}
          otherUnits={(stock ?? []).reduce(
            (sum, lot) =>
              lot.foodId === check.food.id && !check.lots.some((match) => match.id === lot.id)
                ? sum + countedUnits(lot.units, lot.level)
                : sum,
            0,
          )}
          onClose={() => setCheck(null)}
        />
      )}
    </div>
  );
}
