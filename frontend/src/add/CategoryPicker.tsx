import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { normalizeCategoryName } from "../data/commands";
import type { CategoryInfo } from "../data/map";
import { Icon } from "../ui/Icon";
import {
  type Category,
  durationLabel,
  type FoodChoice,
  kindDays,
  type Language,
  namedExactly,
  searchFoods,
  shortNames,
} from "../ui/model";
import { NameForm } from "../ui/NameForm";
import { Tile, useName } from "../ui/parts";
import { CreateRow, SearchField, Sheet } from "./FoodSearch";

type GroupKey = "custom" | "fresh" | "bakery" | "frozen" | "pantry" | "snacks" | "other";

const CATEGORY_GROUP: Readonly<Record<string, GroupKey>> = {
  dairy: "fresh",
  plant_milk: "fresh",
  desserts: "fresh",
  cheese: "fresh",
  meat: "fresh",
  cold_cuts: "fresh",
  plant_protein: "fresh",
  fish: "fresh",
  vegetables: "fresh",
  fresh_herbs: "fresh",
  mushrooms: "fresh",
  fruit: "fresh",
  fresh_pasta: "fresh",
  bread: "bakery",
  cake: "bakery",
  frozen: "frozen",
  frozen_produce: "frozen",
  ice_cream: "frozen",
  ready_meals: "frozen",
  soups: "frozen",
  pantry: "pantry",
  grains_pasta: "pantry",
  baking: "pantry",
  cereal: "pantry",
  oils_vinegar: "pantry",
  coffee_tea: "pantry",
  spices: "pantry",
  mixes: "pantry",
  canned: "pantry",
  spreads: "pantry",
  antipasti: "pantry",
  sauces: "pantry",
  snacks: "snacks",
  sweets: "snacks",
  nuts_dried_fruit: "snacks",
  drinks: "snacks",
  alcohol: "snacks",
  baby_food: "other",
  petfood: "other",
};

const GROUP_ORDER: readonly GroupKey[] = [
  "custom",
  "fresh",
  "bakery",
  "frozen",
  "pantry",
  "snacks",
  "other",
];

function fold(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/gu, "");
}

function matchesQuery(category: CategoryInfo, tokens: readonly string[]): boolean {
  const haystack = fold(`${category.name.de} ${category.name.en} ${category.key}`);
  return tokens.every((token) => haystack.includes(token));
}

function groupOf(category: CategoryInfo): GroupKey {
  return CATEGORY_GROUP[category.key] ?? (category.icon === null ? "custom" : "other");
}

export function filterCategories(
  categories: readonly CategoryInfo[],
  query: string,
): readonly CategoryInfo[] {
  const trimmed = normalizeCategoryName(query);
  if (!trimmed) return categories;
  const tokens = fold(trimmed).split(/\s+/u);
  return categories.filter((c) => matchesQuery(c, tokens));
}

/**
 * Likely categories for a typed product name, from direct category matches and the categories of
 * matching catalog foods. Never auto-selected: shown as one-tap suggestions so the user stays in
 * control of the shelf-life estimate and date type.
 */
export function suggestCategories(
  query: string,
  categories: readonly CategoryInfo[],
  foods: readonly Pick<FoodChoice, "names" | "aliases" | "category">[],
  language: Language,
  limit = 3,
): readonly CategoryInfo[] {
  const trimmed = normalizeCategoryName(query);
  if (trimmed.length < 2) return [];

  const byKey = new Map(categories.map((c) => [c.key, c]));
  const scores = new Map<Category, number>();
  const addScore = (key: Category, points: number) => {
    if (!byKey.has(key)) return;
    scores.set(key, (scores.get(key) ?? 0) + points);
  };

  // Whole words only: "Ei" is in "Fleisch" too.
  const typed = fold(trimmed);
  for (const category of categories) {
    if (namedExactly(category.name, trimmed)) addScore(category.key, 100);
    else if (
      fold(`${category.name.de} ${category.name.en}`)
        .split(/[\s\-/,&]+/u)
        .some((word) => word.startsWith(typed))
    ) {
      addScore(category.key, 60);
    }
  }

  const queryWords = fold(trimmed)
    .split(/[\s\-/,&]+/u)
    .filter((word) => word.length >= 4);
  if (queryWords.length > 0) {
    for (const category of categories) {
      const catWords = fold(`${category.name.de} ${category.name.en}`)
        .split(/[\s\-/,&]+/u)
        .filter((word) => word.length >= 4);
      if (catWords.some((catWord) => queryWords.some((qWord) => qWord.includes(catWord)))) {
        addScore(category.key, 30);
      }
    }
  }

  const foodMatches = searchFoods(foods, trimmed, language).slice(0, 5);
  for (let index = 0; index < foodMatches.length; index++) {
    const food = foodMatches[index];
    if (!food) continue;
    addScore(food.category, Math.max(12, 40 - index * 6));
  }

  const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1]);
  const topScore = ranked[0]?.[1] ?? 0;
  const minScore = topScore >= 60 ? Math.max(24, topScore * 0.15) : 0;

  return ranked
    .filter(([, score]) => score >= minScore)
    .slice(0, limit)
    .flatMap(([key]) => {
      const info = byKey.get(key);
      return info ? [info] : [];
    });
}

export function groupCategories(
  categories: readonly CategoryInfo[],
): readonly { key: GroupKey; items: CategoryInfo[] }[] {
  const map = new Map<GroupKey, CategoryInfo[]>();
  for (const category of categories) {
    const group = groupOf(category);
    const bucket = map.get(group);
    if (bucket) bucket.push(category);
    else map.set(group, [category]);
  }
  return GROUP_ORDER.flatMap((key) => {
    const items = map.get(key);
    return items?.length ? [{ key, items }] : [];
  });
}

export function canCreateCategory(
  categories: readonly CategoryInfo[],
  query: string,
  reserved?: CategoryInfo,
): boolean {
  const trimmed = normalizeCategoryName(query);
  return (
    trimmed.length > 0 &&
    !(reserved && namedExactly(reserved.name, trimmed)) &&
    !categories.some((c) => namedExactly(c.name, trimmed))
  );
}

export function CategoryPickerSheet({
  categories,
  selected,
  suggested = [],
  reserved,
  onPick,
  onCreate,
  onClose,
}: {
  categories: readonly CategoryInfo[];
  selected: Category | null;
  suggested?: readonly CategoryInfo[];
  reserved?: CategoryInfo;
  onPick: (key: Category) => void;
  onCreate: (label: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const name = useName();
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const heading = useRef<HTMLHeadingElement>(null);

  // A phone would raise its keyboard over the list, so only a mouse and keyboard start in search.
  useEffect(() => {
    if (creating) return;
    const typing = window.matchMedia("(pointer: fine)").matches;
    (typing ? input.current : heading.current)?.focus();
  }, [creating]);

  const trimmed = normalizeCategoryName(query);
  const filtered = useMemo(() => filterCategories(categories, query), [categories, query]);
  const suggestedKeys = useMemo(() => new Set(suggested.map((c) => c.key)), [suggested]);
  const grouped = useMemo(
    () => groupCategories(categories.filter((c) => !suggestedKeys.has(c.key))),
    [categories, suggestedKeys],
  );
  const canCreate = canCreateCategory(categories, query, reserved);

  const submitSearch = () => {
    const first = filtered[0];
    if (first) {
      onPick(first.key);
    } else if (canCreate) {
      onCreate(trimmed);
    }
  };

  if (creating) {
    return (
      <Sheet label={t("flows.manual.addCategory")} onClose={onClose}>
        <h2 className="m-0 mx-1 text-[21px] font-extrabold leading-tight">
          {t("flows.manual.addCategory")}
        </h2>
        <NameForm
          label={t("flows.manual.categoryName")}
          placeholder={t("flows.manual.categoryName")}
          submitLabel={t("common.save")}
          validate={(label) =>
            reserved && namedExactly(reserved.name, label)
              ? t("flows.manual.reservedCategory")
              : undefined
          }
          onSubmit={async (label) => {
            onCreate(label);
          }}
          onCancel={() => setCreating(false)}
        />
      </Sheet>
    );
  }

  return (
    <Sheet label={t("flows.manual.chooseCategory")} onClose={onClose} tall>
      <div className="flex items-center justify-between gap-2">
        <h2
          ref={heading}
          tabIndex={-1}
          data-autofocus
          className="m-0 min-w-0 text-xl font-extrabold leading-tight outline-none"
        >
          {t("flows.manual.chooseCategory")}
        </h2>
        <button
          type="button"
          onClick={onClose}
          className="pressable min-h-11 shrink-0 rounded-xl px-2 font-extrabold text-brand-ink"
        >
          {t("common.cancel")}
        </button>
      </div>
      <SearchField
        inputRef={input}
        label={t("flows.manual.searchCategory")}
        placeholder={t("flows.manual.searchCategory")}
        query={query}
        onQuery={setQuery}
        onEnter={submitSearch}
        onEscape={onClose}
      />
      <div className="-mx-4 flex-1 overflow-y-auto overscroll-contain px-4 pb-2">
        {trimmed.length > 0 ? (
          <ul className="m-0 list-none overflow-hidden rounded-2xl bg-card p-0">
            {filtered.map((category) => (
              <CategoryRow
                key={category.key}
                category={category}
                label={name(category.name)}
                selected={category.key === selected}
                onPick={() => onPick(category.key)}
              />
            ))}
            {canCreate && (
              <CreateRow
                label={t("flows.manual.createCategory", { name: trimmed })}
                onClick={() => onCreate(trimmed)}
              />
            )}
            {filtered.length === 0 && !canCreate && (
              <li className="px-4 py-3 text-sm font-semibold text-ink-2">
                {reserved && namedExactly(reserved.name, trimmed)
                  ? t("flows.manual.reservedCategory")
                  : t("flows.manual.noCategoryMatch")}
              </li>
            )}
          </ul>
        ) : (
          <div className="flex flex-col gap-3">
            {suggested.length > 0 && (
              <section>
                <h2 className="mx-1 mt-0 mb-1.5 text-[13px] font-extrabold uppercase tracking-[0.04em] text-ink-3">
                  {t("flows.manual.suggestedGroup")}
                </h2>
                <ul className="m-0 list-none overflow-hidden rounded-2xl border-[1.5px] border-amber-line/60 bg-card p-0">
                  {suggested.map((category) => (
                    <CategoryRow
                      key={category.key}
                      category={category}
                      label={name(category.name)}
                      selected={category.key === selected}
                      onPick={() => onPick(category.key)}
                    />
                  ))}
                </ul>
              </section>
            )}
            {grouped.map((group) => (
              <section key={group.key}>
                <h2 className="mx-1 mt-0 mb-1.5 text-[13px] font-extrabold uppercase tracking-[0.04em] text-ink-3">
                  {t(`flows.manual.categoryGroups.${group.key}`)}
                </h2>
                <ul className="m-0 list-none overflow-hidden rounded-2xl bg-card p-0">
                  {group.items.map((category) => (
                    <CategoryRow
                      key={category.key}
                      category={category}
                      label={name(category.name)}
                      selected={category.key === selected}
                      onPick={() => onPick(category.key)}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
      </div>
      {trimmed.length === 0 && (
        <div className="shrink-0 border-t border-divider/70 pt-2.5">
          <button
            type="button"
            onClick={() => setCreating(true)}
            className="pressable pointer-hover:border-brand flex min-h-11 w-full items-center justify-center gap-1.5 rounded-2xl border-[1.5px] border-dashed border-line px-3 text-sm font-extrabold text-brand-ink"
          >
            <Icon name="plus" size={16} />
            {t("flows.manual.addCategory")}
          </button>
        </div>
      )}
    </Sheet>
  );
}

function CategoryRow({
  category,
  label,
  selected,
  onPick,
}: {
  category: CategoryInfo;
  label: string;
  selected: boolean;
  onPick: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const labelId = `${id}-label`;
  const metaId = `${id}-meta`;
  const days = kindDays(category.shelf_life_days, category.location_kind);

  return (
    <li className="border-divider border-t first:border-t-0">
      <button
        type="button"
        aria-labelledby={labelId}
        aria-describedby={metaId}
        aria-pressed={selected}
        onClick={onPick}
        className="pressable pointer-hover:bg-chip/60 flex min-h-14 w-full items-center gap-3 px-3.5 py-2.5 text-left text-ink"
      >
        <Tile short={shortNames(label)} icon={category.icon} tile={category.tile} size="sm" />
        <span className="min-w-0 flex-1">
          <span id={labelId} className="block break-words text-[15px] font-extrabold leading-snug">
            {label}
          </span>
          <span
            id={metaId}
            className="mt-0.5 block text-xs font-semibold leading-snug text-ink-2 tabular-nums"
          >
            {days !== null ? (
              <>
                ~ {durationLabel(days, t)} ·{" "}
                <span
                  className={category.date_kind === "use_by" ? "font-bold text-danger-ink" : ""}
                >
                  {t(category.date_kind === "use_by" ? "expiry.useBy" : "expiry.bestBefore")}
                </span>
              </>
            ) : (
              t("flows.add.noEstimate")
            )}
          </span>
        </span>
        {selected && <Icon name="check" size={18} className="shrink-0 text-brand-ink" />}
      </button>
    </li>
  );
}
