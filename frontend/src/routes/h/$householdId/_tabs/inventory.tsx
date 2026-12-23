import { createFileRoute, Link } from "@tanstack/react-router";
import { type MouseEvent, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  useCategories,
  useCategoryName,
  useFoodMap,
  useFoods,
  useHousehold,
  useStock,
} from "../../../../data/queries";
import { groupByCategory, outOfStockFoods } from "../../../../have/browse";
import { assessStock, countQueue, skippedLotIds } from "../../../../ui/drift";
import { FirstRun } from "../../../../ui/FirstRun";
import { FridgeCheckLink } from "../../../../ui/FridgeCheckLink";
import { Icon } from "../../../../ui/Icon";
import { HOLDABLE } from "../../../../ui/longPress";
import { MoveSheet } from "../../../../ui/MoveSheet";
import {
  agoLabel,
  byFood,
  type Category,
  type FoodChoice,
  type FoodGroup,
  type LocationKind,
  relativeDay,
  type StockItem,
  searchFoods,
} from "../../../../ui/model";
import {
  Avatar,
  LevelBars,
  Pill,
  SkeletonList,
  Tile,
  useBadge,
  useLanguage,
  useLotKind,
  useLotName,
  useName,
  useToday,
} from "../../../../ui/parts";
import { countLabel, showsTimes } from "../../../../ui/StockCard";
import { StorageArt } from "../../../../ui/StorageArt";

export const Route = createFileRoute("/h/$householdId/_tabs/inventory")({
  component: Inventory,
});

type LocationFilter = { kind: "all" } | { kind: "location"; id: string } | { kind: "outOfStock" };

function Inventory() {
  const { t } = useTranslation();
  const { householdId } = Route.useParams();
  const navigate = Route.useNavigate();
  const lotName = useLotName();
  const name = useName();
  const catalogCategories = useCategories(householdId) ?? [];
  const groupName = ({ lots: [first] }: FoodGroup) => (first ? lotName(first, first.variant) : "");
  const household = useHousehold(householdId).data;
  const stock = useStock(householdId);
  const foods = useFoods(householdId).data ?? [];
  const foodMap = useFoodMap(householdId);
  const today = useToday();
  const language = useLanguage();
  const filters = useRef<HTMLFieldSetElement>(null);
  const [query, setQuery] = useState("");
  const [location, setLocation] = useState<LocationFilter>({ kind: "all" });
  const [category, setCategory] = useState<Category | null>(null);
  const [moving, setMoving] = useState<StockItem | null>(null);

  const items = stock.data ?? [];
  const outOfStock = outOfStockFoods(foods, items);
  const activeLocation: LocationFilter =
    location.kind === "outOfStock" && outOfStock.length === 0 ? { kind: "all" } : location;
  const foodsById = useMemo(() => foodMap ?? new Map(), [foodMap]);
  const assessed = useMemo(() => assessStock(items, foodsById, today), [items, foodsById, today]);
  const skipped = skippedLotIds(householdId, today);
  const unsureIds = new Set(
    assessed.filter(({ assessment }) => assessment.unsure).map(({ item }) => item.id),
  );
  const actionableUnsureCount = countQueue(assessed, today, "unsure", skipped);
  const smartCount = countQueue(assessed, today, "smart", skipped);
  // Keep the food aliases and the specific variety searchable together.
  const filtered = query.trim()
    ? searchFoods(
        items.map((item) => ({
          item,
          names: item.names,
          aliases: [...(foodsById.get(item.foodId)?.aliases ?? []), lotName(item, item.variant)],
        })),
        query,
        language,
      ).map(({ item }) => item)
    : items;
  const inLocation = filtered.filter(
    (i) => activeLocation.kind !== "location" || i.location.id === activeLocation.id,
  );
  const inCategory = filtered.filter((i) => !category || i.category === category);
  const filteredOut = query.trim() ? searchFoods(outOfStock, query, language) : outOfStock;
  const outOfStockInCategory = filteredOut.filter((f) => !category || f.category === category);
  const shown = inLocation.filter((i) => !category || i.category === category);
  const fallbackCategory = t("inventory.categoryLabel");
  const categorySource: readonly { category: Category }[] =
    activeLocation.kind === "outOfStock" ? filteredOut : inLocation;
  const categories = groupByCategory(
    categorySource,
    catalogCategories,
    fallbackCategory,
    category,
  ).map(({ key, names, items: grouped }) => ({
    key,
    count: grouped.length,
    label: name(names),
  }));
  const sections =
    activeLocation.kind !== "location" || category
      ? (household?.locations ?? []).map((l) => ({
          key: l.id,
          title: l.name,
          items: shown.filter((i) => i.location.id === l.id),
        }))
      : groupByCategory(shown, catalogCategories, fallbackCategory).map(
          ({ key, names, items: grouped }) => ({
            key,
            title: name(names),
            items: grouped,
          }),
        );
  const activeCategory = categories.find((entry) => entry.key === category);
  const resultCount =
    activeLocation.kind === "outOfStock" ? outOfStockInCategory.length : shown.length;

  return (
    <div className="tab-page">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="page-title min-[375px]:text-[32px] sm:text-[38px]">
          {t("inventory.title")}
        </h1>
        <FridgeCheckLink householdId={householdId} count={smartCount} />
      </header>
      {stock.data?.length === 0 ? (
        <>
          {outOfStock.length > 0 && <HaveSearchLink householdId={householdId} />}
          <FirstRun householdId={householdId} as="h2" />
          {outOfStock.length > 0 && (
            <section className="flex flex-col gap-2">
              <ShelfTitle name={t("inventory.outOfStock")} count={outOfStock.length} />
              <OutOfStockGrid foods={outOfStock} householdId={householdId} />
            </section>
          )}
        </>
      ) : (
        <>
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="field flex-1 pr-1">
              <Icon name="search" size={20} className="shrink-0" />
              <input
                type="search"
                enterKeyHint="search"
                aria-label={t("recipes.have.label")}
                placeholder={t("inventory.search")}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                    void navigate({
                      to: "/h/$householdId/inventory/have",
                      params: { householdId },
                      search: { q: query.trim() },
                    });
                  }
                }}
              />
              <Link
                to="/h/$householdId/inventory/have"
                params={{ householdId }}
                search={{ q: query.trim() || undefined }}
                aria-label={t("recipes.have.placeholder")}
                title={t("recipes.have.placeholder")}
                className="pressable flex size-11 shrink-0 items-center justify-center rounded-full text-brand-ink pointer-hover:bg-brand-soft"
              >
                <Icon name="chevronRight" size={19} />
              </Link>
            </div>
            {(categories.length > 1 || category) && (
              <label
                className={`field relative cursor-pointer justify-center px-0 sm:w-auto sm:max-w-[42%] sm:px-4 ${category ? "border-green-line bg-brand-soft text-brand-ink" : "text-ink"} size-(--field-size)`}
              >
                <Icon name="filter" size={21} className="shrink-0" />
                <span aria-hidden="true" className="hidden truncate font-bold sm:block">
                  {activeCategory?.label ?? t("inventory.categoryLabel")}
                </span>
                <select
                  aria-label={t("inventory.categoryLabel")}
                  title={activeCategory?.label ?? t("inventory.categoryLabel")}
                  value={category ?? ""}
                  onChange={(event) => setCategory(event.target.value || null)}
                  className="absolute inset-0 size-full cursor-pointer opacity-0"
                >
                  <option value="">{t("inventory.categoryLabel")}</option>
                  {categories.map(({ key, label, count }) => (
                    <option key={key} value={key}>
                      {label} · {count}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <fieldset
            ref={filters}
            aria-label={t("inventory.filterLabel")}
            className="storage-filters no-scrollbar"
          >
            <StorageFilter
              kind="all"
              label={t("inventory.all")}
              count={inCategory.length}
              on={activeLocation.kind === "all"}
              onClick={() => setLocation({ kind: "all" })}
            />
            {household?.locations.map((loc) => (
              <StorageFilter
                key={loc.id}
                kind={loc.kind}
                label={loc.name}
                count={inCategory.filter((i) => i.location.id === loc.id).length}
                on={activeLocation.kind === "location" && activeLocation.id === loc.id}
                onClick={() => setLocation({ kind: "location", id: loc.id })}
              />
            ))}
            {items.length > 0 && outOfStock.length > 0 && (
              <StorageFilter
                kind="outOfStock"
                label={t("inventory.outOfStock")}
                count={outOfStockInCategory.length}
                on={activeLocation.kind === "outOfStock"}
                onClick={() => setLocation({ kind: "outOfStock" })}
              />
            )}
          </fieldset>
          {(query || activeLocation.kind !== "all" || category) && (
            <div className="-my-2 flex min-w-0 items-center justify-between gap-2 text-sm font-bold">
              <span role="status" className="min-w-0 text-ink-2 [overflow-wrap:anywhere]">
                {activeCategory?.label ?? t("inventory.matches", { count: resultCount })}
              </span>
              <button
                type="button"
                onClick={() => {
                  filters.current?.scrollTo({ left: 0 });
                  setQuery("");
                  setLocation({ kind: "all" });
                  setCategory(null);
                }}
                className="pressable flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl font-extrabold text-brand-ink"
              >
                <Icon name="close" size={16} />
                {t("inventory.clearFilters")}
              </button>
            </div>
          )}

          <UnsureCard householdId={householdId} count={actionableUnsureCount} />
          {stock.isPending ? (
            <SkeletonList count={6} />
          ) : resultCount === 0 ? (
            <div className="flex flex-col items-center gap-2 py-6 text-center">
              <span className="w-20">
                <StorageArt kind="outOfStock" />
              </span>
              <p className="section-title">
                {t(query.trim() || category ? "inventory.noMatches" : "inventory.emptyLocation")}
              </p>
              {query.trim() && (
                <Link
                  to="/h/$householdId/inventory/have"
                  params={{ householdId }}
                  search={{ q: query.trim() }}
                  className="pressable action-secondary action-inline mt-1"
                >
                  {t("inventory.searchAll")}
                  <Icon name="chevronRight" size={18} />
                </Link>
              )}
            </div>
          ) : activeLocation.kind === "outOfStock" ? (
            <OutOfStockGrid foods={outOfStockInCategory} householdId={householdId} />
          ) : (
            <div className="inventory-shelves">
              {sections.map(
                (section) =>
                  section.items.length > 0 && (
                    <section key={section.key} className="stock-section min-w-0">
                      <ShelfTitle name={section.title} count={section.items.length} />
                      <div className="inventory-list surface-group">
                        {byFood(section.items)
                          .map((group) => ({ group, label: groupName(group) }))
                          .sort((a, b) => a.label.localeCompare(b.label, language))
                          .map(({ group }) => (
                            <FoodCard
                              key={group.key}
                              group={group}
                              householdId={householdId}
                              unsureIds={unsureIds}
                              onMove={setMoving}
                            />
                          ))}
                      </div>
                    </section>
                  ),
              )}
            </div>
          )}
        </>
      )}
      {moving && (
        <MoveSheet householdId={householdId} item={moving} onClose={() => setMoving(null)} />
      )}
    </div>
  );
}

function HaveSearchLink({ householdId }: { householdId: string }) {
  const { t } = useTranslation();
  return (
    <Link
      to="/h/$householdId/inventory/have"
      params={{ householdId }}
      className="pressable flex min-h-13 items-center gap-2.5 surface-group pointer-hover:border-green-line px-3.5 text-base font-semibold text-ink-2 no-underline"
    >
      <Icon name="search" />
      {t("recipes.have.placeholder")}
    </Link>
  );
}

function OutOfStockGrid({
  foods,
  householdId,
}: {
  foods: readonly FoodChoice[];
  householdId: string;
}) {
  const name = useName();
  const sorted = foods
    .map((food) => ({ food, label: name(food.names) }))
    .sort((a, b) => a.label.localeCompare(b.label));
  return (
    <div className="inventory-list inventory-empty-list surface-group">
      {sorted.map(({ food }) => (
        <EmptyFoodCard key={food.id} food={food} householdId={householdId} />
      ))}
    </div>
  );
}

function EmptyFoodCard({ food, householdId }: { food: FoodChoice; householdId: string }) {
  const { t } = useTranslation();
  const name = useName();
  const categoryName = useCategoryName(householdId);
  return (
    <Link
      to="/h/$householdId/food/$foodId"
      params={{ householdId, foodId: food.id }}
      className="inventory-link pressable pr-3"
    >
      <Tile
        short={food.short}
        icon={food.icon}
        tile={food.tile}
        size="category"
        homemade={food.homemade}
      />
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 break-words hyphens-auto text-base font-extrabold leading-snug">
          {name(food.names)}
        </span>
        <span className="mt-0.5 block truncate text-xs font-semibold text-ink-2">
          {categoryName(food.category)} · {t("detail.noneLeft")}
        </span>
      </span>
      <Icon name="chevronRight" size={18} className="text-ink-2" />
    </Link>
  );
}

function UnsureCard({ householdId, count }: { householdId: string; count: number }) {
  const { t } = useTranslation();
  if (count === 0) return null;
  return (
    <Link
      to="/h/$householdId/check"
      params={{ householdId }}
      search={{ unsure: true }}
      className="pressable flex items-center gap-3 rounded-2xl border border-green-line/20 bg-brand-soft px-3.5 py-3 text-brand-ink no-underline pointer-hover:border-green-line"
    >
      <span className="min-w-0 flex-1">
        <span className="block text-balance text-[15px] font-extrabold leading-snug tabular-nums">
          {t("flows.unsure.title", { count })}
        </span>
        <span className="mt-1 block text-balance text-[13px] font-semibold leading-snug text-ink-3 tabular-nums">
          {t("flows.unsure.body")}
        </span>
      </span>
      <span className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-full bg-brand pr-2.5 pl-4 text-sm font-extrabold text-white">
        {t("flows.unsure.start")}
        <Icon name="chevronRight" size={16} />
      </span>
    </Link>
  );
}

function StorageFilter({
  kind,
  label,
  count,
  on,
  onClick,
}: {
  kind: LocationKind | "all" | "outOfStock";
  label: string;
  count: number;
  on: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={`${label} · ${count}`}
      onClick={(event) => {
        event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
        onClick();
      }}
      className="storage-filter pressable"
      data-storage={kind}
    >
      <StorageArt kind={kind} />
      <span className="storage-label">{label}</span>
      <span className="storage-count">{count}</span>
    </button>
  );
}

function ShelfTitle({ name, count }: { name: string; count: number }) {
  return (
    <div className="mx-1 flex items-center gap-2">
      <h2 className="section-title text-lg [overflow-wrap:anywhere] sm:text-xl">{name}</h2>
      <span className="rounded-full bg-chip px-2 py-0.5 text-[13px] font-extrabold text-ink-2 tabular-nums">
        {count}
      </span>
    </div>
  );
}

function contextMenu(event: MouseEvent, open: () => void) {
  event.preventDefault();
  if ("pointerType" in event.nativeEvent && event.nativeEvent.pointerType === "touch") return;
  open();
}

function LotActions({ lot, onMove }: { lot: StockItem; onMove: (lot: StockItem) => void }) {
  const { t } = useTranslation();
  const lotName = useLotName();
  return (
    <button
      type="button"
      aria-label={t("actions.more", { name: lotName(lot, lot.variant) })}
      onClick={() => onMove(lot)}
      className="inventory-action pressable"
    >
      <Icon name="more" size={22} strokeWidth={3} />
    </button>
  );
}

function FoodCard({
  group,
  householdId,
  unsureIds,
  onMove,
}: {
  group: FoodGroup;
  householdId: string;
  unsureIds: ReadonlySet<string>;
  onMove: (lot: StockItem) => void;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const lotName = useLotName();
  const lotKind = useLotKind();
  const badge = useBadge();
  const today = useToday();
  const [expanded, setExpanded] = useState(false);
  const first = group.lots[0];
  const single = group.lots.length === 1;

  if (!first) return null;
  const showActions = (event: MouseEvent) => contextMenu(event, () => onMove(first));
  const units = group.lots.reduce((sum, lot) => sum + lot.units, 0);
  const unsure = single && unsureIds.has(first.id);
  const label = lotName(first, first.variant);
  const kind = lotKind(first, first.variant);
  const link = {
    to: "/h/$householdId/food/$foodId",
    params: { householdId, foodId: group.foodId },
  } as const;

  return (
    <div>
      <div className={`flex items-center ${single ? HOLDABLE : ""}`}>
        <Link
          {...link}
          onContextMenu={single ? showActions : undefined}
          className="inventory-link pressable"
        >
          <Tile
            short={first.short}
            icon={first.icon}
            variant={first.variant}
            tile={first.tile}
            size="category"
            homemade={first.homemade}
            count={(single ? showsTimes(first) : !first.counted) ? units : undefined}
          />
          <span className="min-w-0 flex-1">
            <span className="block text-base font-extrabold leading-tight hyphens-auto [overflow-wrap:anywhere] sm:text-[17px]">
              {label}
            </span>
            <span className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[13px] font-semibold leading-tight text-ink-2">
              {unsure ? (
                <>
                  <span className="inline-flex items-center gap-1 font-extrabold text-amber-ink">
                    <Icon name="question" size={13} />
                    {t("inventory.unsure")}
                  </span>
                  {t("flows.unsure.lastConfirmed", {
                    when: agoLabel(first.confirmedOn, today, t, language),
                  })}
                </>
              ) : single ? (
                <>
                  {kind && <span className="font-bold">{kind}</span>}
                  {first.counted ? (
                    countLabel(t, first)
                  ) : (
                    <>
                      <LevelBars level={first.level} />
                      {t(`level.${first.level}`)}
                    </>
                  )}
                </>
              ) : (
                [
                  kind,
                  first.counted ? countLabel(t, { ...first, units }) : null,
                  t("inventory.batches", { count: group.lots.length }),
                ]
                  .filter(Boolean)
                  .join(" · ")
              )}
            </span>
          </span>
          {unsure ? (
            <span className="text-[13px] font-extrabold text-brand-ink">
              {t("inventory.stillThere")}
            </span>
          ) : (
            (single || !expanded) && <Pill badge={badge(first)} />
          )}
        </Link>
        {single ? (
          <LotActions lot={first} onMove={onMove} />
        ) : (
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={t(expanded ? "inventory.collapse" : "inventory.expand", { name: label })}
            onClick={() => setExpanded(!expanded)}
            className="inventory-action pressable"
          >
            <Icon name={expanded ? "chevronUp" : "chevronDown"} size={18} />
          </button>
        )}
      </div>
      {!single && expanded && (
        <div className="flex flex-col gap-0.5 pr-1 pb-2.5 pl-4 min-[400px]:pl-[72px] animate-[fade-in_150ms_ease-out]">
          {group.lots.map((lot) => (
            <BatchRow key={lot.id} lot={lot} householdId={householdId} onMove={onMove} />
          ))}
        </div>
      )}
    </div>
  );
}

function BatchRow({
  lot,
  householdId,
  onMove,
}: {
  lot: StockItem;
  householdId: string;
  onMove: (lot: StockItem) => void;
}) {
  const { t } = useTranslation();
  const lotName = useLotName();
  const badge = useBadge();
  const language = useLanguage();
  const today = useToday();
  const state = lot.openedOn
    ? t("stock.openedWhenCap", { when: relativeDay(lot.openedOn, today, t, language) })
    : t("stock.sealed");
  return (
    <div
      className={`${HOLDABLE} flex min-h-[38px] items-center gap-2 border-divider border-t text-[13px] font-semibold text-ink-3`}
    >
      <Link
        onContextMenu={(event) => contextMenu(event, () => onMove(lot))}
        to="/h/$householdId/food/$foodId"
        params={{ householdId, foodId: lot.foodId }}
        className="pressable flex min-h-11 min-w-0 flex-1 items-center gap-2 text-ink-3"
      >
        <span className="sr-only">{lotName(lot, lot.variant)}</span>
        {!lot.counted && <LevelBars level={lot.level} />}
        <span className="min-w-0 flex-1 py-1 leading-snug tabular-nums [overflow-wrap:anywhere]">
          {lot.counted ? countLabel(t, lot) : lot.units > 1 ? `${lot.units} × ${state}` : state}
          {" · "}
          {lot.location.name}
        </span>
        {lot.addedBy && <Avatar member={lot.addedBy} />}
        <Pill badge={badge(lot)} />
      </Link>
      <LotActions lot={lot} onMove={onMove} />
    </div>
  );
}
