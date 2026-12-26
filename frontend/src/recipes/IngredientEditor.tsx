import { useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStock } from "../data/queries";
import { Icon } from "../ui/Icon";
import { type FoodChoice, namedExactly } from "../ui/model";
import { Tile, useLanguage, useName, useToday } from "../ui/parts";
import { roomFor } from "../ui/roomFor";
import { type Ingredient, ingredientChoices, kitchenIngredients } from "./model";

const EMPTY_INPUT = { name: "", amount: "", staple: false, index: 0 };

/** Enter, the amount field and Save use the same highlighted option. */
export function useIngredientSearch(
  foods: readonly FoodChoice[],
  ingredients: readonly Ingredient[],
) {
  const language = useLanguage();
  const search = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState(EMPTY_INPUT);
  const used = new Set(ingredients.map((i) => i.foodId));
  const query = pending.name.trim();
  const matches = query ? ingredientChoices(foods, query, used, language) : [];
  const canCreate = !!query && !matches.some((food) => namedExactly(food.names, query));
  const options = matches.slice(0, 4);
  const active = Math.min(pending.index, Math.max(0, options.length + Number(canCreate) - 1));
  const changeInput = (patch: Partial<typeof EMPTY_INPUT>) =>
    setPending((current) => ({ ...current, ...patch }));
  const reset = () => setPending(EMPTY_INPUT);
  return { search, pending, query, used, active, canCreate, options, onInput: changeInput, reset };
}

const common = ["tomatoes", "eggs", "onions", "garlic"];
const amountClass =
  "min-h-11 min-w-0 resize-none field-sizing-content rounded-xl border border-line bg-canvas px-1 py-[9px] text-center text-base font-semibold text-ink outline-none placeholder:text-ink-2 focus:border-focus focus:ring-1 focus:ring-focus";

/** How much of an ingredient. A long amount takes more lines, so its unit stays in sight. */
function Amount({
  value,
  label,
  onChange,
  onEnter,
  className,
  most,
}: {
  value: string;
  label: string;
  onChange: (value: string) => void;
  onEnter: () => void;
  className: string;
  /** The widest it gets in its row. */
  most: string;
}) {
  const { t } = useTranslation();
  return (
    <textarea
      rows={1}
      aria-label={label}
      placeholder={t("recipes.edit.amount")}
      value={value}
      maxLength={40}
      enterKeyHint="next"
      onChange={(event) => onChange(event.target.value.replace(/\s*\n\s*/g, " "))}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          onEnter();
        }
      }}
      style={{ minWidth: `min(${most}, ${roomFor(value)})` }}
      className={`${amountClass} ${className}`}
    />
  );
}

export function IngredientEditor({
  householdId,
  ingredients,
  foods,
  picker,
  onChange,
  onPick,
  onCreate,
  onCommit,
}: {
  householdId: string;
  ingredients: readonly Ingredient[];
  foods: readonly FoodChoice[];
  picker: ReturnType<typeof useIngredientSearch>;
  onChange: (ingredients: Ingredient[]) => void;
  onPick: (food: FoodChoice) => void;
  onCreate: () => void;
  onCommit: () => void;
}) {
  const { t } = useTranslation();
  const name = useName();
  const id = useId();
  const { search, pending, options, active, canCreate, query, onInput } = picker;
  const count = options.length + Number(canCreate);
  const byId = new Map(foods.map((food) => [food.id, food]));
  const setIngredient = (ingredient: Ingredient, patch: Partial<Ingredient>) =>
    onChange(ingredients.map((item) => (item === ingredient ? { ...item, ...patch } : item)));
  const clear = () => {
    picker.reset();
    search.current?.focus();
  };
  const focusSearch = () => search.current?.focus({ preventScroll: true });

  // Keep the search and the highlighted choice above the save bar as the list grows.
  useLayoutEffect(() => {
    if (document.activeElement !== search.current) return;
    const target = query ? document.getElementById(`${id}-${active}`) : search.current;
    target?.scrollIntoView({ block: "nearest" });
  }, [search, active, id, query]);

  return (
    <section className="flex min-w-0 flex-col gap-3 lg:col-start-2 lg:row-start-2 lg:row-span-4">
      <h2 className="form-title m-0 flex items-center gap-2">
        {t("recipes.edit.ingredients")}
        {ingredients.length > 0 && (
          <span className="rounded-full bg-brand-soft px-2.5 py-1 font-sans text-sm font-extrabold tabular-nums">
            {ingredients.length}
          </span>
        )}
      </h2>
      {ingredients.length > 0 && (
        <ul className="surface-group m-0 list-none p-0">
          {ingredients.map((ingredient) => {
            const food = byId.get(ingredient.foodId);
            const label = food ? name(food.names) : t("recipes.detail.unknownFood");
            return (
              <li
                key={ingredient.foodId}
                className="flex flex-wrap items-center justify-end min-[375px]:gap-1 border-divider border-t py-2 pl-2 first:border-t-0 min-[375px]:pl-3"
              >
                {food && <FoodTile food={food} />}
                <div className="min-w-0 flex-1 basis-24 pl-1 max-[20rem]:basis-[70%]">
                  <span className="block text-base font-extrabold leading-tight [overflow-wrap:anywhere]">
                    {label}
                  </span>
                  <Staple
                    checked={ingredient.staple}
                    label={t("recipes.edit.stapleFor", { name: label })}
                    onChange={(staple) => setIngredient(ingredient, { staple })}
                  />
                </div>
                <Amount
                  label={t("recipes.edit.amountFor", { name: label })}
                  value={ingredient.amount}
                  onChange={(amount) => setIngredient(ingredient, { amount })}
                  onEnter={() => search.current?.focus()}
                  className="w-[84px] min-[375px]:w-24 sm:w-28"
                  most="100% - 48px"
                />
                <button
                  type="button"
                  className="pressable grid size-10 min-[375px]:size-11 shrink-0 place-items-center rounded-full text-ink-2 hover:text-danger-ink"
                  aria-label={t("recipes.edit.remove", { name: label })}
                  onClick={() => onChange(ingredients.filter((item) => item !== ingredient))}
                >
                  <Icon name="close" size={18} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="field-frame">
        <div className="flex items-center gap-2.5 px-3.5">
          <Icon name="search" size={21} />
          <input
            ref={search}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={!!query}
            aria-controls={query ? id : undefined}
            aria-activedescendant={query ? `${id}-${active}` : undefined}
            aria-label={t("recipes.edit.newIngredient")}
            autoComplete="off"
            enterKeyHint="next"
            maxLength={60}
            placeholder={t("recipes.edit.newPlaceholder")}
            className="field-input h-[calc(var(--field-size)-2px)]"
            value={pending.name}
            onChange={(event) => {
              const name = event.target.value;
              if (!name.trim()) clear();
              else onInput({ name, index: 0 });
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter") {
                event.preventDefault();
                onCommit();
              } else if (query && event.key === "Escape") {
                event.preventDefault();
                clear();
              } else if (query && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
                event.preventDefault();
                onInput({ index: (active + (event.key === "ArrowDown" ? 1 : -1) + count) % count });
              }
            }}
          />
          {query && (
            <button
              type="button"
              aria-label={t("common.clear")}
              onClick={clear}
              className="pressable -mr-2 grid size-11 place-items-center rounded-full"
            >
              <Icon name="close" size={18} />
            </button>
          )}
        </div>
        {query && (
          <>
            <div className="mx-3 flex flex-wrap items-center gap-3 border-divider border-t py-2.5">
              <Amount
                label={t("recipes.edit.amount")}
                value={pending.amount}
                onChange={(amount) => onInput({ amount })}
                onEnter={() => {
                  onCommit();
                  focusSearch();
                }}
                className="w-1/3"
                most="100%"
              />
              <Staple
                checked={pending.staple}
                label={t("recipes.edit.staple")}
                onChange={(staple) => onInput({ staple })}
              />
            </div>
            <div
              role="listbox"
              aria-label={t("recipes.edit.suggestions")}
              id={id}
              className="p-1.5 pt-0"
            >
              {options.map((food, index) => (
                <button
                  key={food.id}
                  type="button"
                  role="option"
                  aria-selected={active === index}
                  id={`${id}-${index}`}
                  onClick={() => {
                    onPick(food);
                    focusSearch();
                  }}
                  className="pressable hover-row flex min-h-14 w-full items-center gap-2.5 rounded-xl px-2 py-1 text-left font-bold text-ink scroll-mb-26 first:scroll-mb-[min(35dvh,200px)] aria-selected:bg-brand-soft aria-selected:text-brand-ink"
                >
                  <FoodTile food={food} />
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    {name(food.names)}
                  </span>
                  <Icon name="plus" className="mr-1 text-brand-ink" />
                </button>
              ))}
              {canCreate && (
                <button
                  type="button"
                  role="option"
                  aria-selected={active === options.length}
                  id={`${id}-${options.length}`}
                  onClick={onCreate}
                  className="pressable hover-row flex min-h-12 w-full items-center gap-2 rounded-xl px-3 text-left font-bold text-brand-ink [overflow-wrap:anywhere] scroll-mb-26 first:scroll-mb-[min(35dvh,200px)] aria-selected:bg-brand-soft"
                >
                  <Icon name="plus" />
                  {t("recipes.edit.createFood", { name: query })}
                </button>
              )}
            </div>
          </>
        )}
      </div>
      {!query && (
        <QuickPicks householdId={householdId} byId={byId} used={picker.used} onPick={onPick} />
      )}
    </section>
  );
}

function QuickPicks({
  householdId,
  byId,
  used,
  onPick,
}: {
  householdId: string;
  byId: ReadonlyMap<string, FoodChoice>;
  used: ReadonlySet<string>;
  onPick: (food: FoodChoice) => void;
}) {
  const { t } = useTranslation();
  const name = useName();
  const stock = useStock(householdId).data;
  const today = useToday();
  if (!stock) return null;
  const catalog = [...byId.values()];
  const picks = stock.length
    ? kitchenIngredients(stock, byId, used, today)
    : common.flatMap((key) => catalog.find((food) => food.key === key && !used.has(food.id)) ?? []);
  if (!picks.length) return null;
  const title = t(stock.length ? "recipes.edit.fromKitchen" : "recipes.edit.common");
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0">
      <legend className="mb-2 text-sm font-bold text-ink-2">{title}</legend>
      <div className="flex flex-wrap gap-2">
        {picks.map((food) => (
          <button
            type="button"
            className="pressable relative flex min-h-12 min-w-[calc(50%_-_4px)] max-w-full flex-auto items-center gap-2 surface-group py-1.5 pr-2 pl-1.5 text-left text-note min-[375px]:text-sm font-bold hover:border-brand hover:bg-brand-soft"
            key={food.id}
            aria-label={t("recipes.edit.addFood", { name: name(food.names) })}
            onClick={() => onPick(food)}
          >
            <FoodTile food={food} />
            <span className="min-w-0 flex-auto [overflow-wrap:anywhere]">{name(food.names)}</span>
            <Icon
              name="plus"
              size={17}
              className="text-brand-ink max-[375px]:absolute max-[375px]:bottom-1 max-[375px]:left-7 max-[375px]:rounded-full max-[375px]:bg-brand max-[375px]:p-0.5 max-[375px]:text-white"
            />
          </button>
        ))}
      </div>
    </fieldset>
  );
}

function FoodTile({ food }: { food: FoodChoice }) {
  return (
    <span aria-hidden="true">
      <Tile
        size="sm"
        short={food.short}
        icon={food.icon}
        tile={food.tile}
        homemade={food.homemade}
      />
    </span>
  );
}

function Staple({
  checked,
  label,
  onChange,
}: {
  checked: boolean;
  label: string;
  onChange: (value: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className="pressable relative flex min-h-7 items-center gap-1 min-[375px]:gap-1.5 text-left text-xs min-[375px]:text-note leading-tight font-bold text-ink-2 before:absolute before:inset-x-0 before:-inset-y-2 aria-checked:text-brand-ink"
    >
      <span
        className={`grid size-4 shrink-0 place-items-center rounded-sm border ${checked ? "border-brand bg-brand text-white" : "border-ink-2/50"}`}
      >
        {checked && <Icon name="check" size={13} strokeWidth={3} />}
      </span>
      {t("recipes.edit.staple")}
    </button>
  );
}
