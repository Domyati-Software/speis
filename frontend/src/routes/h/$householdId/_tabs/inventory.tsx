import { createFileRoute, Link } from "@tanstack/react-router";
import { memo, useDeferredValue, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  useCategories,
  useCategoryName,
  useFoodMap,
  useHousehold,
  useStock,
} from "../../../../data/queries";
import { useFoldedPlaces } from "../../../../have/foldedPlaces";
import { browseInventory, NO_FILTERS } from "../../../../have/inventory";
import { assessStock, countQueue, skippedLotIds } from "../../../../ui/drift";
import { FirstRun } from "../../../../ui/FirstRun";
import { FridgeCheckLink } from "../../../../ui/FridgeCheckLink";
import { Icon } from "../../../../ui/Icon";
import { HOLDABLE, rightClick } from "../../../../ui/longPress";
import {
  agoLabel,
  byFood,
  dueBadge,
  type FoodChoice,
  type FoodGroup,
  frozenSince,
  type LocationKind,
  relativeDay,
  type StockItem,
  shelfOrder,
} from "../../../../ui/model";
import { TabPage } from "../../../../ui/Page";
import {
  Avatar,
  Choice,
  ExpiryStack,
  LevelBars,
  LevelLabel,
  Pill,
  SectionTitle,
  SkeletonList,
  Tile,
  useBadge,
  useLanguage,
  useLotKind,
  useLotName,
  useName,
  useToday,
} from "../../../../ui/parts";
import { countLabel, type StockView, showsTimes } from "../../../../ui/StockCard";
import { useLotSheets } from "../../../../ui/StockList";
import { StorageArt } from "../../../../ui/StorageArt";

export const Route = createFileRoute("/h/$householdId/_tabs/inventory")({
  // `place` opens Inventory on one place, such as the freezer a reminder points at.
  validateSearch: (search: Record<string, unknown>): { place?: string } =>
    typeof search.place === "string" && search.place ? { place: search.place } : {},
  component: Inventory,
});

const EMPTY_FOODS = new Map<string, FoodChoice>();

/** One empty list for every render, so nothing that depends on it runs again while data loads. */
const NONE: never[] = [];

function Inventory() {
  const { t } = useTranslation();
  const { householdId } = Route.useParams();
  const navigate = Route.useNavigate();
  const lotName = useLotName();
  const name = useName();
  const catalogCategories = useCategories(householdId) ?? NONE;
  const groupName = ({ lots: [first] }: FoodGroup) => (first ? lotName(first, first.variant) : "");
  const household = useHousehold(householdId).data;
  const stock = useStock(householdId);
  const foodsById = useFoodMap(householdId) ?? EMPTY_FOODS;
  const today = useToday();
  const language = useLanguage();
  const filters = useRef<HTMLFieldSetElement>(null);
  const { place: opensOn } = Route.useSearch();
  const [selection, setSelection] = useState(() =>
    opensOn ? { ...NO_FILTERS, location: { kind: "location" as const, id: opensOn } } : NO_FILTERS,
  );
  const { query, category } = selection;
  const [choosing, setChoosing] = useState(false);
  const categoryToggle = useRef<HTMLButtonElement>(null);
  const ids = useId();
  const { folded, toggle: toggleFold } = useFoldedPlaces(householdId);
  // The field answers each key at once. The list follows when there is time, and a row that the
  // filter left alone is not drawn again, so a long inventory stays quick to type in.
  const shown = useDeferredValue(selection);
  const items = stock.data ?? NONE;
  const locations = household?.locations ?? NONE;
  const fallbackCategory = t("inventory.categoryLabel");
  const lots = useLotSheets(householdId, items);
  const assessed = useMemo(() => assessStock(items, foodsById, today), [items, foodsById, today]);
  const skipped = skippedLotIds(householdId, today);
  const unsureIds = useMemo(
    () =>
      new Set(assessed.filter(({ assessment }) => assessment.unsure).map(({ item }) => item.id)),
    [assessed],
  );
  const actionableUnsureCount = countQueue(assessed, today, "unsure", skipped);
  const smartCount = countQueue(assessed, today, "smart", skipped);
  const {
    activeLocation,
    allCount,
    outOfStock,
    emptyMatches,
    categoryOptions,
    shelves,
    sections,
    resultCount,
  } = useMemo(
    () =>
      browseInventory(
        {
          items,
          foods: foodsById,
          locations,
          categories: catalogCategories,
          fallbackCategory,
          language,
        },
        shown,
      ),
    [items, foodsById, locations, catalogCategories, fallbackCategory, language, shown],
  );
  // The same group object for the same lots, so a row whose food did not change is not drawn again.
  const shelved = useMemo(
    () => sections.map((section) => ({ section, groups: byFood(section.items) })),
    [sections],
  );
  // With a place selected, the check is of that place: someone standing at the freezer checks
  // the freezer. A place where everything was seen today keeps the usual check.
  const place =
    activeLocation.kind === "location"
      ? household?.locations.find((location) => location.id === activeLocation.id)
      : undefined;
  const placeCount = place
    ? countQueue(assessed, today, { kind: "place", locationId: place.id }, skipped)
    : 0;
  const categories = categoryOptions.map(({ key, names, items }) => ({
    key,
    count: items.length,
    label: name(names),
  }));
  const activeCategory = categories.find((entry) => entry.key === category);
  /** Closes the choices, so the food they filter is in view, and keeps the focus on their button. */
  const pickCategory = (key: string | null) => {
    setSelection({ ...selection, category: key });
    setChoosing(false);
    categoryToggle.current?.focus();
  };
  // A search or a filter looks into every place, so what it finds is never folded away.
  const foldable =
    activeLocation.kind === "all" && !shown.query.trim() && !shown.category && sections.length > 1;

  return (
    <TabPage width="wide">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="page-title">{t("inventory.title")}</h1>
        <FridgeCheckLink
          householdId={householdId}
          count={smartCount}
          place={
            place && placeCount > 0
              ? { id: place.id, name: place.name, count: placeCount }
              : undefined
          }
        />
      </header>
      {stock.data?.length === 0 ? (
        <>
          {outOfStock.length > 0 && <HaveSearchLink householdId={householdId} />}
          <FirstRun householdId={householdId} as="h2" />
          {outOfStock.length > 0 && (
            <section className="flex flex-col gap-2">
              <SectionTitle count={outOfStock.length}>{t("inventory.outOfStock")}</SectionTitle>
              <OutOfStockGrid foods={outOfStock} householdId={householdId} />
            </section>
          )}
        </>
      ) : (
        <>
          <UnsureCard householdId={householdId} count={actionableUnsureCount} />
          {/* With large text the filter moves under the search, which keeps the full width. */}
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <div className="field min-w-0 flex-1 basis-48 pr-1">
              <Icon name="search" size={20} className="shrink-0" />
              <input
                type="search"
                enterKeyHint="search"
                aria-label={t("recipes.have.label")}
                placeholder={t("inventory.search")}
                value={query}
                onChange={(event) => setSelection({ ...selection, query: event.target.value })}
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
                className="pressable flex size-(--target-size) shrink-0 items-center justify-center rounded-full text-brand-ink pointer-hover:bg-brand-soft"
              >
                <Icon name="chevronRight" size={19} />
              </Link>
            </div>
            {(categories.length > 1 || category) && (
              <button
                ref={categoryToggle}
                type="button"
                aria-label={t("inventory.filterByCategory")}
                aria-expanded={choosing}
                aria-controls={choosing ? `${ids}-categories` : undefined}
                onClick={() => setChoosing(!choosing)}
                className={`pressable field shrink-0 justify-center px-0 max-sm:w-(--field-size) sm:px-4 ${category || choosing ? "border-green-line bg-brand-soft text-brand-ink" : "text-ink"}`}
              >
                <Icon name="filter" size={21} className="shrink-0" />
                <span aria-hidden="true" className="hidden font-bold sm:block">
                  {t("inventory.categoryLabel")}
                </span>
              </button>
            )}
          </div>
          {choosing && (categories.length > 1 || category) && (
            <fieldset
              id={`${ids}-categories`}
              aria-label={t("inventory.categoryLabel")}
              className="m-0 flex min-w-0 flex-wrap gap-2 border-0 p-0"
            >
              {categories.map(({ key, label, count }) => (
                <Choice
                  key={key}
                  on={key === category}
                  onClick={() => pickCategory(key === category ? null : key)}
                >
                  {label} · {count}
                </Choice>
              ))}
            </fieldset>
          )}
          <fieldset
            ref={filters}
            aria-label={t("inventory.filterLabel")}
            className="storage-filters no-scrollbar"
          >
            <StorageFilter
              kind="all"
              label={t("inventory.all")}
              count={allCount}
              on={activeLocation.kind === "all"}
              onClick={() => setSelection({ ...selection, location: { kind: "all" } })}
            />
            {shelves.map((loc) => (
              <StorageFilter
                key={loc.key}
                kind={loc.kind}
                label={loc.title}
                count={loc.items.length}
                on={activeLocation.kind === "location" && activeLocation.id === loc.key}
                onClick={() =>
                  setSelection({ ...selection, location: { kind: "location", id: loc.key } })
                }
              />
            ))}
            {items.length > 0 && outOfStock.length > 0 && (
              <StorageFilter
                kind="outOfStock"
                label={t("inventory.outOfStock")}
                count={emptyMatches.length}
                on={activeLocation.kind === "outOfStock"}
                onClick={() => setSelection({ ...selection, location: { kind: "outOfStock" } })}
              />
            )}
          </fieldset>
          {(query || activeLocation.kind !== "all" || category) && (
            <div className="-mt-2 -mb-1 flex min-w-0 flex-wrap items-center gap-x-3 text-sm font-bold">
              {activeCategory && (
                <button
                  type="button"
                  aria-label={t("inventory.removeFilter", { name: activeCategory.label })}
                  onClick={() => pickCategory(null)}
                  className="pressable inline-flex min-h-11 min-w-0 items-center gap-1.5 rounded-3xl border border-green-line bg-brand-soft py-1.5 pr-3 pl-3.5 text-left font-extrabold text-brand-ink"
                >
                  <span className="min-w-0 [overflow-wrap:anywhere]">{activeCategory.label}</span>
                  <Icon name="close" size={16} className="shrink-0" />
                </button>
              )}
              <span role="status" className="text-ink-2">
                {t("inventory.matches", { count: resultCount })}
              </span>
              {(query || activeLocation.kind !== "all") && (
                <button
                  type="button"
                  onClick={() => {
                    filters.current?.scrollTo({ left: 0 });
                    setSelection(NO_FILTERS);
                  }}
                  className="pressable action-text -mr-2 ml-auto min-w-0 text-left"
                >
                  <Icon name="close" size={16} />
                  {t("inventory.clearFilters")}
                </button>
              )}
            </div>
          )}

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
            <OutOfStockGrid foods={emptyMatches} householdId={householdId} />
          ) : (
            <div className="inventory-shelves">
              {shelved.map(({ section, groups }) => {
                const open = !foldable || !folded.has(section.key);
                const rows = `${ids}-${section.key}`;
                return (
                  <section key={section.key} data-motion className="stock-section min-w-0">
                    <SectionTitle
                      count={section.items.length}
                      filter={`${shown.category} ${shown.query}`}
                      fold={
                        foldable
                          ? {
                              open,
                              rows,
                              onToggle: () => toggleFold(section.key),
                              due: dueBadge(section.items, today, t, language),
                            }
                          : undefined
                      }
                    >
                      {section.title}
                    </SectionTitle>
                    {open && (
                      <div id={rows} className="inventory-list overflow-clip surface-group">
                        {shelfOrder(
                          groups.map((group) => ({ group, label: groupName(group) })),
                          language,
                        ).map(({ group }) => (
                          <FoodCard
                            key={group.key}
                            group={group}
                            householdId={householdId}
                            unsureIds={unsureIds}
                            onAct={lots.open}
                          />
                        ))}
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          )}
        </>
      )}
      {lots.sheets}
    </TabPage>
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
        <span className="block text-balance text-control font-extrabold leading-snug tabular-nums">
          {t("flows.unsure.title", { count })}
        </span>
        <span className="mt-1 block text-balance text-note font-semibold leading-snug text-ink-3 tabular-nums">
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

type OnAct = (lot: StockItem, view: StockView) => void;

function LotActions({ lot, onAct }: { lot: StockItem; onAct: OnAct }) {
  const { t } = useTranslation();
  const lotName = useLotName();
  return (
    <button
      type="button"
      aria-label={t("actions.more", { name: lotName(lot, lot.variant) })}
      aria-haspopup="dialog"
      onClick={() => onAct(lot, "menu")}
      className="pressable icon-button"
    >
      <Icon name="more" size={22} strokeWidth={3} />
    </button>
  );
}

/** "Frozen 4 months ago": in a freezer the age comes first, the estimated date second. */
function FrozenSince({ day }: { day: string }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const today = useToday();
  return (
    <span className="inline-flex items-center gap-1 font-bold text-ink">
      <Icon name="snow" size={13} />
      {t("stock.frozenWhen", { when: agoLabel(day, today, t, language) })}
    </span>
  );
}

const FoodCard = memo(function FoodCard({
  group,
  householdId,
  unsureIds,
  onAct,
}: {
  group: FoodGroup;
  householdId: string;
  unsureIds: ReadonlySet<string>;
  onAct: OnAct;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const lotName = useLotName();
  const lotKind = useLotKind();
  const today = useToday();
  const [expanded, setExpanded] = useState(false);
  const first = group.lots[0];
  const single = group.lots.length === 1;

  if (!first) return null;
  const showActions = rightClick(() => onAct(first, "move"));
  const units = group.lots.reduce((sum, lot) => sum + lot.units, 0);
  const unsure = single && unsureIds.has(first.id);
  const label = lotName(first, first.variant);
  const kind = lotKind(first, first.variant);
  const frozen = frozenSince(group.lots);
  const link = {
    to: "/h/$householdId/food/$foodId",
    params: { householdId, foodId: group.foodId },
  } as const;

  return (
    <div data-motion className="@container">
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
            <span className="block text-base font-extrabold leading-tight hyphens-auto [overflow-wrap:anywhere] sm:text-lead">
              {label}
            </span>
            <span className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-note font-semibold leading-tight text-ink-2">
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
              ) : (
                <>
                  {frozen && <FrozenSince day={frozen} />}
                  {single ? (
                    <>
                      {kind && <span className="font-bold">{kind}</span>}
                      {first.counted ? countLabel(t, first) : <LevelLabel level={first.level} />}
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
                </>
              )}
            </span>
          </span>
          {unsure ? (
            <span className="text-note font-extrabold text-brand-ink">
              {t("inventory.stillThere")}
            </span>
          ) : (
            (single || !expanded) && <ExpiryStack item={first} layout="row" />
          )}
        </Link>
        {single ? (
          <LotActions lot={first} onAct={onAct} />
        ) : (
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={t(expanded ? "inventory.collapse" : "inventory.expand", { name: label })}
            onClick={() => setExpanded(!expanded)}
            className="pressable icon-button"
          >
            <Icon name={expanded ? "chevronUp" : "chevronDown"} size={18} />
          </button>
        )}
      </div>
      {!single && expanded && (
        <div className="flex flex-col gap-0.5 pr-1 pb-2.5 pl-4 min-[400px]:pl-[72px] animate-[fade-in_150ms_ease-out]">
          {group.lots.map((lot) => (
            <BatchRow key={lot.id} lot={lot} householdId={householdId} onAct={onAct} />
          ))}
        </div>
      )}
    </div>
  );
});

function BatchRow({
  lot,
  householdId,
  onAct,
}: {
  lot: StockItem;
  householdId: string;
  onAct: OnAct;
}) {
  const { t } = useTranslation();
  const lotName = useLotName();
  const badge = useBadge();
  const language = useLanguage();
  const today = useToday();
  // In a freezer, how long it has been in says more than whether it is open.
  const state = lot.frozenOn
    ? t("stock.frozenWhen", { when: agoLabel(lot.frozenOn, today, t, language) })
    : lot.openedOn
      ? t("stock.openedWhenCap", { when: relativeDay(lot.openedOn, today, t, language) })
      : t("stock.sealed");
  return (
    <div
      className={`${HOLDABLE} flex min-h-[38px] items-center gap-2 border-divider border-t text-note font-semibold text-ink-3`}
    >
      <Link
        onContextMenu={rightClick(() => onAct(lot, "move"))}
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
      <LotActions lot={lot} onAct={onAct} />
    </div>
  );
}
