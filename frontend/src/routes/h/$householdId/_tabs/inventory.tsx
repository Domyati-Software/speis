import { createFileRoute, Link } from "@tanstack/react-router";
import { type MouseEvent, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  useCategories,
  useCategoryName,
  useFoodMap,
  useHousehold,
  useStock,
} from "../../../../data/queries";
import { browseInventory, NO_FILTERS } from "../../../../have/inventory";
import { assessStock, countQueue, skippedLotIds } from "../../../../ui/drift";
import { FirstRun } from "../../../../ui/FirstRun";
import { FridgeCheckLink } from "../../../../ui/FridgeCheckLink";
import { Icon } from "../../../../ui/Icon";
import { HOLDABLE } from "../../../../ui/longPress";
import {
  agoLabel,
  byFood,
  type FoodChoice,
  type FoodGroup,
  frozenSince,
  type LocationKind,
  relativeDay,
  type StockItem,
  shelfOrder,
} from "../../../../ui/model";
import { listMotion } from "../../../../ui/motion";
import {
  Avatar,
  LevelBars,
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
import { countLabel, type StockView, showsTimes, useStockAction } from "../../../../ui/StockCard";
import { StockSheets } from "../../../../ui/StockList";
import { StorageArt } from "../../../../ui/StorageArt";

export const Route = createFileRoute("/h/$householdId/_tabs/inventory")({
  // `place` opens Inventory on one place, such as the freezer a reminder points at.
  validateSearch: (search: Record<string, unknown>): { place?: string } =>
    typeof search.place === "string" && search.place ? { place: search.place } : {},
  component: Inventory,
});

const EMPTY_FOODS = new Map<string, FoodChoice>();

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
  const foodsById = useFoodMap(householdId) ?? EMPTY_FOODS;
  const today = useToday();
  const language = useLanguage();
  const filters = useRef<HTMLFieldSetElement>(null);
  const { place: opensOn } = Route.useSearch();
  const [selection, setSelection] = useState(() =>
    opensOn ? { ...NO_FILTERS, location: { kind: "location" as const, id: opensOn } } : NO_FILTERS,
  );
  const { query, category } = selection;
  // The id, so the sheet follows its live lot and closes when a sync removes it.
  const [acting, setActing] = useState<{ id: string; view: StockView } | null>(null);
  const act = useStockAction(householdId);

  const items = stock.data ?? [];
  const actingOn = acting && items.find((item) => item.id === acting.id);
  const assessed = useMemo(() => assessStock(items, foodsById, today), [items, foodsById, today]);
  const skipped = skippedLotIds(householdId, today);
  const unsureIds = new Set(
    assessed.filter(({ assessment }) => assessment.unsure).map(({ item }) => item.id),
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
  } = browseInventory(
    {
      items,
      foods: foodsById,
      locations: household?.locations ?? [],
      categories: catalogCategories,
      fallbackCategory: t("inventory.categoryLabel"),
      language,
    },
    selection,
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

  return (
    <div ref={listMotion} className="tab-page">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="page-title min-[375px]:text-[32px] sm:text-[38px]">
          {t("inventory.title")}
        </h1>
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
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="field flex-1 pr-1">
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
                  onChange={(event) =>
                    setSelection({ ...selection, category: event.target.value || null })
                  }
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
            <div className="-my-2 flex min-w-0 items-center justify-between gap-2 text-sm font-bold">
              <span role="status" className="min-w-0 text-ink-2 [overflow-wrap:anywhere]">
                {activeCategory?.label ?? t("inventory.matches", { count: resultCount })}
              </span>
              <button
                type="button"
                onClick={() => {
                  filters.current?.scrollTo({ left: 0 });
                  setSelection(NO_FILTERS);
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
            <OutOfStockGrid foods={emptyMatches} householdId={householdId} />
          ) : (
            <div className="inventory-shelves">
              {sections.map((section) => (
                <section key={section.key} data-motion className="stock-section min-w-0">
                  <SectionTitle count={section.items.length}>{section.title}</SectionTitle>
                  <div className="inventory-list overflow-clip surface-group">
                    {shelfOrder(
                      byFood(section.items).map((group) => ({ group, label: groupName(group) })),
                      language,
                    ).map(({ group }) => (
                      <FoodCard
                        key={group.key}
                        group={group}
                        householdId={householdId}
                        unsureIds={unsureIds}
                        onAct={(lot, view) => setActing({ id: lot.id, view })}
                      />
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )}
        </>
      )}
      {actingOn && acting && (
        <StockSheets
          householdId={householdId}
          item={actingOn}
          view={acting.view}
          act={act}
          onView={(view) => setActing(view && { id: actingOn.id, view })}
        />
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

function contextMenu(event: MouseEvent, open: () => void) {
  event.preventDefault();
  if ("pointerType" in event.nativeEvent && event.nativeEvent.pointerType === "touch") return;
  open();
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
      className="inventory-action pressable"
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

function FoodCard({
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
  const badge = useBadge();
  const today = useToday();
  const [expanded, setExpanded] = useState(false);
  const first = group.lots[0];
  const single = group.lots.length === 1;

  if (!first) return null;
  const showActions = (event: MouseEvent) => contextMenu(event, () => onAct(first, "move"));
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
    <div data-motion>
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
              ) : (
                <>
                  {frozen && <FrozenSince day={frozen} />}
                  {single ? (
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
                </>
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
          <LotActions lot={first} onAct={onAct} />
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
            <BatchRow key={lot.id} lot={lot} householdId={householdId} onAct={onAct} />
          ))}
        </div>
      )}
    </div>
  );
}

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
      className={`${HOLDABLE} flex min-h-[38px] items-center gap-2 border-divider border-t text-[13px] font-semibold text-ink-3`}
    >
      <Link
        onContextMenu={(event) => contextMenu(event, () => onAct(lot, "move"))}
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
