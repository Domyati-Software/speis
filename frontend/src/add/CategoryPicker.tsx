import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { normalizeCategoryName } from "../data/commands";
import type { CategoryInfo } from "../data/map";
import { Icon } from "../ui/Icon";
import { type Category, namedExactly, shortNames } from "../ui/model";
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
  reserved,
  onPick,
  onCreate,
  onClose,
}: {
  categories: readonly CategoryInfo[];
  selected: Category | null;
  reserved?: CategoryInfo;
  onPick: (key: Category) => void;
  onCreate: (label: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const name = useName();
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => input.current?.focus(), []);

  const trimmed = normalizeCategoryName(query);
  const filtered = useMemo(() => filterCategories(categories, query), [categories, query]);
  const grouped = useMemo(() => groupCategories(categories), [categories]);
  const canCreate = canCreateCategory(categories, query, reserved);

  const submitSearch = () => {
    const first = filtered[0];
    if (first) {
      onPick(first.key);
    } else if (canCreate) {
      onCreate(trimmed);
    }
  };

  return (
    <Sheet label={t("flows.manual.chooseCategory")} onClose={onClose} tall>
      <div className="grid grid-cols-[1fr_auto] items-center gap-2">
        <SearchField
          inputRef={input}
          label={t("flows.manual.searchCategory")}
          placeholder={t("flows.manual.searchCategory")}
          query={query}
          onQuery={setQuery}
          onEnter={submitSearch}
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
  return (
    <li className="border-divider border-t first:border-t-0">
      <button
        type="button"
        aria-pressed={selected}
        onClick={onPick}
        className="pressable flex min-h-13 w-full items-center gap-3 px-3.5 py-2 text-left text-base font-extrabold text-ink"
      >
        <Tile short={shortNames(label)} icon={category.icon} tile={category.tile} size="sm" />
        <span className="min-w-0 flex-1 break-words">{label}</span>
        {selected && <Icon name="check" size={18} className="shrink-0 text-brand-ink" />}
      </button>
    </li>
  );
}
