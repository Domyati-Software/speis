import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { SearchField, Sheet } from "../add/FoodSearch";
import type { CategoryInfo } from "../data/map";
import { useCategories, useFoods } from "../data/queries";
import { FOOD_ICONS, type FoodIconName } from "./foodIcons.gen";
import { Icon } from "./Icon";
import {
  type Category,
  type FoodChoice,
  type Language,
  matchesQuery,
  type Names,
  type TileHue,
} from "./model";
import { Tile, useLanguage } from "./parts";

const ALL_FOOD_ICONS = Object.keys(FOOD_ICONS) as FoodIconName[];

export type IconChoice = {
  icon: FoodIconName;
  label: string;
  searchText: string;
};

function fallbackLabel(icon: FoodIconName): string {
  const words = icon.replace(/-outline$/u, "").replaceAll("-", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Build localized labels and search terms for every bundled food icon from the catalog. */
export function buildIconChoices(
  foods: readonly Pick<FoodChoice, "icon" | "names" | "aliases" | "custom">[],
  categories: readonly Pick<CategoryInfo, "icon" | "name">[],
  language: Language,
): IconChoice[] {
  const labels = new Map<FoodIconName, string>();
  const terms = new Map<FoodIconName, Set<string>>();

  const addTerm = (icon: FoodIconName, value: string) => {
    let bucket = terms.get(icon);
    if (!bucket) {
      bucket = new Set();
      terms.set(icon, bucket);
    }
    bucket.add(value);
  };

  for (const category of categories) {
    if (!category.icon) continue;
    const primary = category.name[language] || category.name.de;
    if (!labels.has(category.icon)) labels.set(category.icon, primary);
    addTerm(category.icon, category.name.de);
    addTerm(category.icon, category.name.en);
  }

  for (const food of foods) {
    if (food.custom || !food.icon) continue;
    const primary = food.names[language] || food.names.de;
    if (!labels.has(food.icon)) labels.set(food.icon, primary);
    addTerm(food.icon, food.names.de);
    addTerm(food.icon, food.names.en);
    for (const alias of food.aliases) addTerm(food.icon, alias);
  }

  return ALL_FOOD_ICONS.map((icon) => {
    const label = labels.get(icon) ?? fallbackLabel(icon);
    const keyWords = icon.replace(/-outline$/u, "").replaceAll("-", " ");
    return {
      icon,
      label,
      searchText: [label, keyWords, icon, ...(terms.get(icon) ?? [])].join(" "),
    };
  }).sort((a, b) => a.label.localeCompare(b.label, language, { sensitivity: "base" }));
}

export function filterIconChoices(
  choices: readonly IconChoice[],
  query: string,
): readonly IconChoice[] {
  const trimmed = query.trim();
  if (!trimmed) return choices;
  const tokens = trimmed.split(/\s+/u);
  return choices.filter((choice) =>
    tokens.every((token) => matchesQuery(choice.searchText, token)),
  );
}

export function recommendedIconsForCategory(
  category: Category | null | undefined,
  categoryIcon: FoodIconName | null | undefined,
): FoodIconName[] {
  const list: FoodIconName[] = [];
  if (category === "spices") {
    list.push(
      "mortar-pestle",
      "seasoning-mix",
      "dried-herbs",
      "salt-shaker",
      "pepper-mill",
      "paprika-powder",
      "chili-powder",
      "curry-powder",
      "garam-masala",
      "sumac",
      "onion-powder",
      "garlic-powder",
    );
  }
  if (categoryIcon && !list.includes(categoryIcon)) {
    list.unshift(categoryIcon);
  }
  return list;
}

/** Pressable food tile with edit badge that opens the household food icon picker sheet. */
export function EditableFoodTile({
  householdId,
  short,
  icon,
  defaultIcon,
  variant,
  tile,
  size = "hero",
  homemade = false,
  category,
  onPick,
}: {
  householdId: string;
  short: Names;
  icon: FoodIconName | null;
  defaultIcon: FoodIconName | null;
  variant?: string | null;
  tile: TileHue;
  size?: "lg" | "hero";
  homemade?: boolean;
  category?: Category | null;
  onPick: (icon: FoodIconName | null) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const foods = useFoods(householdId).data ?? [];
  const categories = useCategories(householdId) ?? [];
  const categoryIcon = category ? categories.find((c) => c.key === category)?.icon : null;
  const isHero = size === "hero";

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={t("detail.changeIcon")}
        className={`pressable relative shrink-0 ${isHero ? "rounded-[18px]" : "rounded-xl"}`}
      >
        <Tile
          short={short}
          icon={icon}
          variant={variant}
          tile={tile}
          size={size}
          homemade={homemade}
        />
        <span
          aria-hidden="true"
          className={`absolute -right-1 -bottom-1 flex items-center justify-center rounded-full bg-card text-ink-2 ring-1 ring-line ${isHero ? "size-6" : "size-5"}`}
        >
          <Icon name="pencil" size={isHero ? 12 : 11} />
        </span>
      </button>
      {open && (
        <FoodIconPickerSheet
          value={icon}
          defaultIcon={defaultIcon}
          short={short}
          tile={tile}
          category={category}
          categoryIcon={categoryIcon}
          foods={foods}
          categories={categories}
          onPick={(next) => {
            onPick(next);
            setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

export function FoodIconPickerSheet({
  value,
  defaultIcon,
  short,
  tile,
  category,
  categoryIcon,
  foods,
  categories,
  onPick,
  onClose,
}: {
  value: FoodIconName | null;
  defaultIcon?: FoodIconName | null;
  short: Names;
  tile: TileHue;
  category?: Category | null;
  categoryIcon?: FoodIconName | null;
  foods: readonly Pick<FoodChoice, "icon" | "names" | "aliases" | "custom">[];
  categories: readonly Pick<CategoryInfo, "icon" | "name">[];
  onPick: (icon: FoodIconName | null) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => input.current?.focus(), []);

  const choices = useMemo(
    () => buildIconChoices(foods, categories, language),
    [foods, categories, language],
  );
  const byIcon = useMemo(() => new Map(choices.map((choice) => [choice.icon, choice])), [choices]);
  const filtered = useMemo(() => filterIconChoices(choices, query), [choices, query]);
  const recommended = useMemo(
    () =>
      recommendedIconsForCategory(category, categoryIcon)
        .map((icon) => byIcon.get(icon))
        .filter((choice): choice is IconChoice => choice !== undefined),
    [category, categoryIcon, byIcon],
  );
  const trimmed = query.trim();

  return (
    <Sheet label={t("detail.pickIcon")} onClose={onClose} tall>
      <div className="grid grid-cols-[1fr_auto] items-center gap-2">
        <SearchField
          inputRef={input}
          label={t("detail.searchIcon")}
          placeholder={t("detail.searchIcon")}
          query={query}
          onQuery={setQuery}
          onEnter={() => {
            const first = filtered[0];
            if (first) onPick(first.icon);
          }}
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
      <div className="-mx-4 flex-1 overflow-y-auto px-4 pb-2">
        {trimmed.length > 0 ? (
          filtered.length > 0 ? (
            <ul className="m-0 list-none overflow-hidden rounded-2xl bg-card p-0">
              {filtered.map((choice) => {
                const selected = choice.icon === value;
                return (
                  <li key={choice.icon} className="border-divider border-t first:border-t-0">
                    <button
                      type="button"
                      aria-pressed={selected}
                      onClick={() => onPick(choice.icon)}
                      className="pressable flex min-h-13 w-full items-center gap-3 px-3.5 py-2 text-left text-base font-extrabold text-ink"
                    >
                      <Tile short={short} icon={choice.icon} tile={tile} size="sm" />
                      <span className="min-w-0 flex-1 truncate">{choice.label}</span>
                      {selected && (
                        <Icon name="check" size={18} className="shrink-0 text-brand-ink" />
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="rounded-2xl bg-card px-4 py-3 text-sm font-semibold text-ink-2">
              {t("detail.noIconsFound")}
            </p>
          )
        ) : (
          <div className="flex flex-col gap-3">
            <button
              type="button"
              onClick={() => onPick(null)}
              className="pressable flex min-h-13 w-full items-center gap-3 rounded-2xl bg-card px-3.5 py-2 text-left text-sm font-extrabold text-ink ring-1 ring-line"
            >
              <Tile short={short} icon={defaultIcon ?? null} tile={tile} size="sm" />
              <span className="min-w-0 flex-1">{t("detail.defaultIcon")}</span>
              {value === (defaultIcon ?? null) && (
                <Icon name="check" size={18} className="shrink-0 text-brand-ink" />
              )}
            </button>
            {recommended.length > 0 && (
              <IconGridSection
                title={t("detail.suggestedIcons")}
                choices={recommended}
                value={value}
                short={short}
                tile={tile}
                onPick={onPick}
              />
            )}
            <IconGridSection
              title={t("detail.allIcons")}
              choices={choices}
              value={value}
              short={short}
              tile={tile}
              onPick={onPick}
            />
          </div>
        )}
      </div>
    </Sheet>
  );
}

function IconGridSection({
  title,
  choices,
  value,
  short,
  tile,
  onPick,
}: {
  title: string;
  choices: readonly IconChoice[];
  value: FoodIconName | null;
  short: Names;
  tile: TileHue;
  onPick: (icon: FoodIconName) => void;
}) {
  return (
    <section>
      <h2 className="mx-1 mt-0 mb-1.5 text-[13px] font-extrabold uppercase tracking-[0.04em] text-ink-3">
        {title}
      </h2>
      <div className="grid grid-cols-5 gap-2 sm:grid-cols-6">
        {choices.map((choice) => {
          const selected = choice.icon === value;
          return (
            <button
              key={choice.icon}
              type="button"
              aria-label={choice.label}
              title={choice.label}
              aria-pressed={selected}
              onClick={() => onPick(choice.icon)}
              className={`pressable flex items-center justify-center rounded-2xl p-1.5 transition-colors ${
                selected
                  ? "bg-brand-soft ring-2 ring-brand"
                  : "bg-card ring-1 ring-line hover:bg-chip"
              }`}
            >
              <Tile short={short} icon={choice.icon} tile={tile} size="lg" />
            </button>
          );
        })}
      </div>
    </section>
  );
}
