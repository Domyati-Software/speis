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
import { useInventoryView } from "../../../../have/inventoryView";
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
  ExpiryText,
  LevelBars,
  SectionTitle,
  SkeletonList,
  Tile,
  useLanguage,
  useLotKind,
  useLotName,
  useName,
  useToday,
} from "../../../../ui/parts";
import { Sheet } from "../../../../ui/Sheet";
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
  const ids = useId();
  const { folded, toggle: toggleFold } = useFoldedPlaces(householdId);
  const [view, setView] = useInventoryView();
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
  const filtered = Boolean(query || category) || activeLocation.kind !== "all";
  const clearFilters = () => {
    filters.current?.scrollTo({ left: 0 });
    setSelection(NO_FILTERS);
  };
  const other = view === "list" ? "pictures" : "list";
  const Food = view === "list" ? FoodRow : FoodPicture;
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
          <div className="field pr-1">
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
          {/* A long category or large text takes the next line instead of narrow columns. */}
          {stock.data && (
            <div className="-my-2 flex min-w-0 flex-wrap items-center text-sm font-bold">
              <div className="flex min-h-11 items-center">
                <span role="status" className="px-0.5 text-ink-2">
                  {t("inventory.items", { count: resultCount })}
                </span>
                {/* Without a match the way out stands below, in words. */}
                {filtered && resultCount > 0 && (
                  <button
                    type="button"
                    aria-label={t("inventory.clearFilters")}
                    title={t("inventory.clearFilters")}
                    onClick={clearFilters}
                    className="pressable icon-button"
                  >
                    <Icon name="close" size={18} />
                  </button>
                )}
              </div>
              <div className="ml-auto flex min-w-0 items-center">
                {(categories.length > 1 || category) && (
                  <button
                    type="button"
                    aria-haspopup="dialog"
                    onClick={() => setChoosing(true)}
                    className="pressable action-text min-w-0 gap-1 px-1.5 text-left"
                  >
                    <span className="min-w-0 hyphens-auto [overflow-wrap:anywhere]">
                      <span className="sr-only">{t("inventory.categoryLabel")}: </span>
                      {activeCategory?.label ?? t("inventory.allCategories")}
                    </span>
                    <Icon name="chevronDown" size={16} className="shrink-0" />
                  </button>
                )}
                {activeLocation.kind !== "outOfStock" && (
                  <button
                    type="button"
                    aria-label={t(`inventory.showAs.${other}`)}
                    title={t(`inventory.showAs.${other}`)}
                    onClick={() => setView(other)}
                    className="pressable icon-button -mr-2.5"
                  >
                    <Icon name={other === "list" ? "list" : "grid"} size={20} />
                  </button>
                )}
              </div>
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
              <button type="button" onClick={clearFilters} className="pressable action-text">
                {t("inventory.clearFilters")}
              </button>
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
                      plain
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
                      <div
                        id={rows}
                        className={
                          view === "list"
                            ? "inventory-list overflow-clip surface-group"
                            : "inventory-pictures"
                        }
                      >
                        {shelfOrder(
                          groups.map((group) => ({ group, label: groupName(group) })),
                          language,
                        ).map(({ group }) => (
                          <Food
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
      {choosing && (
        <Sheet title={t("inventory.categoryLabel")} onClose={() => setChoosing(false)}>
          <div className="-mx-1 min-h-0 overflow-y-auto px-1">
            <div className="surface-group divide-y divide-divider overflow-clip">
              {[{ key: null, label: t("inventory.allCategories"), count: null }, ...categories].map(
                ({ key, label, count }) => {
                  const on = key === category;
                  return (
                    <button
                      key={key ?? "all"}
                      type="button"
                      aria-pressed={on}
                      onClick={() => {
                        setSelection({ ...selection, category: key });
                        setChoosing(false);
                      }}
                      className={`pressable flex min-h-12 w-full items-center gap-3 px-3.5 py-2 text-left text-base font-bold focus-visible:outline-offset-[-3px] pointer-hover:bg-chip ${on ? "text-brand-ink" : "text-ink"}`}
                    >
                      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{label}</span>
                      {on && <Icon name="check" size={18} strokeWidth={3} className="shrink-0" />}
                      {count !== null && (
                        <span className="min-w-6 shrink-0 text-right text-ink-2 tabular-nums">
                          {count}
                        </span>
                      )}
                    </button>
                  );
                },
              )}
            </div>
          </div>
        </Sheet>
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

type FoodProps = {
  group: FoodGroup;
  householdId: string;
  unsureIds: ReadonlySet<string>;
  onAct: OnAct;
};

/** Under the name: how long the food keeps, or that nobody is sure it is still there. */
function FoodCaption({
  group,
  unsure,
  dated = true,
}: {
  group: FoodGroup;
  unsure: boolean;
  /** False while the batches are listed under the row, each with its own date. */
  dated?: boolean;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const lotKind = useLotKind();
  const today = useToday();
  const first = group.lots[0];
  if (!first) return null;
  if (unsure)
    return (
      <>
        <span className="inline-flex items-center gap-1 text-sm font-extrabold text-amber-ink">
          <Icon name="question" size={14} />
          {t("inventory.unsure")}
        </span>
        {t("flows.unsure.lastConfirmed", {
          when: agoLabel(first.confirmedOn, today, t, language),
        })}
      </>
    );
  const frozen = frozenSince(group.lots);
  const batches = group.lots.length;
  return (
    <>
      {dated && <ExpiryText item={first} />}
      {frozen && <FrozenSince day={frozen} />}
      {[lotKind(first, first.variant), batches > 1 && t("inventory.batches", { count: batches })]
        .filter(Boolean)
        .join(" · ")}
    </>
  );
}

/** How much of the food there is. Batches that are not counted each have their own level. */
function FoodAmount({ group: { lots } }: { group: FoodGroup }) {
  const { t } = useTranslation();
  const first = lots[0];
  if (!first) return null;
  const units = lots.reduce((sum, lot) => sum + lot.units, 0);
  if (first.counted) return countLabel(t, { ...first, units });
  return lots.length === 1 ? <LevelBars level={first.level} /> : null;
}

/** The food's tile, with how many there are where the amount does not say it. */
function FoodTile({
  group: { lots },
  size,
}: {
  group: FoodGroup;
  size: "category" | "fill" | "sheet";
}) {
  const first = lots[0];
  if (!first) return null;
  const units = lots.reduce((sum, lot) => sum + lot.units, 0);
  return (
    <Tile
      short={first.short}
      icon={first.icon}
      variant={first.variant}
      tile={first.tile}
      size={size}
      homemade={first.homemade}
      count={(lots.length === 1 ? showsTimes(first) : !first.counted) ? units : undefined}
    />
  );
}

const FoodRow = memo(function FoodRow({ group, householdId, unsureIds, onAct }: FoodProps) {
  const { t } = useTranslation();
  const lotName = useLotName();
  const [opened, setOpened] = useState(false);
  const first = group.lots[0];
  const single = group.lots.length === 1;
  // An open row can shrink to one batch, which has nothing to list and shows its own date again.
  const expanded = opened && !single;

  if (!first) return null;
  const label = lotName(first, first.variant);

  return (
    <div data-motion>
      <div className={`flex items-center ${single ? HOLDABLE : ""}`}>
        <Link
          to="/h/$householdId/food/$foodId"
          params={{ householdId, foodId: group.foodId }}
          onContextMenu={single ? rightClick(() => onAct(first, "move")) : undefined}
          className="inventory-link pressable"
        >
          <FoodTile group={group} size="category" />
          {/* With large text the words move under the tile, and the amount under the words. */}
          <span className="flex min-w-0 flex-1 basis-28 flex-wrap items-center gap-x-3 gap-y-1">
            <span className="min-w-0 flex-1 basis-24">
              <span className="block text-base font-extrabold leading-tight hyphens-auto [overflow-wrap:anywhere] sm:text-lead">
                {label}
              </span>
              <span className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-note font-semibold leading-tight text-ink-2">
                <FoodCaption
                  group={group}
                  unsure={single && unsureIds.has(first.id)}
                  dated={!expanded}
                />
              </span>
            </span>
            <span className="flex max-w-full items-center text-note font-bold text-ink-2 tabular-nums empty:hidden">
              <FoodAmount group={group} />
            </span>
          </span>
        </Link>
        {single ? (
          <LotActions lot={first} onAct={onAct} />
        ) : (
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={t(expanded ? "inventory.collapse" : "inventory.expand", { name: label })}
            onClick={() => setOpened(!expanded)}
            className="pressable icon-button"
          >
            <Icon name={expanded ? "chevronUp" : "chevronDown"} size={18} />
          </button>
        )}
      </div>
      {expanded && (
        <div className="flex flex-col gap-0.5 pr-1 pb-2.5 pl-4 min-[400px]:pl-[72px] animate-[fade-in_150ms_ease-out]">
          {group.lots.map((lot) => (
            <BatchRow key={lot.id} lot={lot} householdId={householdId} onAct={onAct} />
          ))}
        </div>
      )}
    </div>
  );
});

/** The same food as a picture. There is no room under it for several batches, so a sheet lists them. */
const FoodPicture = memo(function FoodPicture({ group, householdId, unsureIds, onAct }: FoodProps) {
  const { t } = useTranslation();
  const lotName = useLotName();
  const [listing, setListing] = useState(false);
  const first = group.lots[0];
  const single = group.lots.length === 1;
  if (!first) return null;
  const label = lotName(first, first.variant);
  return (
    <div data-motion className={`flex flex-col ${single ? HOLDABLE : ""}`}>
      <Link
        to="/h/$householdId/food/$foodId"
        params={{ householdId, foodId: group.foodId }}
        onContextMenu={single ? rightClick(() => onAct(first, "move")) : undefined}
        className="pressable flex flex-1 flex-col gap-2 rounded-2xl text-ink no-underline"
      >
        <span className="relative block aspect-square w-full [&>span]:rounded-2xl">
          <FoodTile group={group} size="fill" />
        </span>
        <span className="flex flex-col gap-0.5">
          <span className="text-control font-extrabold leading-tight hyphens-auto [overflow-wrap:anywhere]">
            {label}
          </span>
          <span className="flex flex-wrap items-center gap-x-1.5 text-xs font-semibold leading-tight text-ink-2 hyphens-auto [overflow-wrap:anywhere]">
            <FoodCaption group={group} unsure={single && unsureIds.has(first.id)} />
          </span>
        </span>
      </Link>
      {/* Side by side while there is room, so the amount never lies under the menu's button. */}
      <span className="flex flex-wrap items-center text-note font-bold text-ink-2 tabular-nums">
        <FoodAmount group={group} />
        <span className="-mr-2 ml-auto">
          {single ? (
            <LotActions lot={first} onAct={onAct} />
          ) : (
            <button
              type="button"
              aria-haspopup="dialog"
              aria-label={t("inventory.expand", { name: label })}
              onClick={() => setListing(true)}
              className="pressable icon-button"
            >
              <Icon name="chevronDown" size={18} />
            </button>
          )}
        </span>
      </span>
      {listing && (
        <Sheet
          title={label}
          subtitle={t("inventory.batches", { count: group.lots.length })}
          lead={<FoodTile group={group} size="sheet" />}
          onClose={() => setListing(false)}
        >
          <div className="surface-group min-h-0 overflow-y-auto pr-1 pl-3.5 [&>:first-child]:border-t-0 [&_:focus-visible]:-outline-offset-3">
            {group.lots.map((lot) => (
              <BatchRow
                key={lot.id}
                lot={lot}
                householdId={householdId}
                onAct={(lot, view) => {
                  setListing(false);
                  onAct(lot, view);
                }}
              />
            ))}
          </div>
        </Sheet>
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
        className="pressable flex min-h-11 min-w-0 flex-1 flex-wrap items-center gap-x-2 py-1 text-ink-3"
      >
        <span className="sr-only">{lotName(lot, lot.variant)}</span>
        {!lot.counted && <LevelBars level={lot.level} />}
        <span className="min-w-0 flex-1 basis-28 py-1 leading-snug tabular-nums [overflow-wrap:anywhere]">
          {lot.counted ? countLabel(t, lot) : lot.units > 1 ? `${lot.units} × ${state}` : state}
          {" · "}
          {lot.location.name}
        </span>
        {lot.addedBy && <Avatar member={lot.addedBy} />}
        <ExpiryText item={lot} />
      </Link>
      <LotActions lot={lot} onAct={onAct} />
    </div>
  );
}
