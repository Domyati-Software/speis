import { createFileRoute, Link } from "@tanstack/react-router";
import { type MouseEvent, useMemo, useState } from "react";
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
import { FirstRun, StarterGoal } from "../../../../ui/FirstRun";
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
  isStartingStock,
  relativeDay,
  type StockItem,
} from "../../../../ui/model";
import {
  Avatar,
  LevelBars,
  PageTitle,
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
import { countLabel, showsTimes } from "../../../../ui/StockCard";

export const Route = createFileRoute("/h/$householdId/_tabs/inventory")({
  component: Inventory,
});

type LocationFilter = { kind: "all" } | { kind: "location"; id: string } | { kind: "outOfStock" };

function Inventory() {
  const { t } = useTranslation();
  const { householdId } = Route.useParams();
  const lotName = useLotName();
  const name = useName();
  const catalogCategories = useCategories(householdId) ?? [];
  const groupName = ({ lots: [first] }: FoodGroup) => (first ? lotName(first, first.variant) : "");
  const household = useHousehold(householdId).data;
  const stock = useStock(householdId);
  const foods = useFoods(householdId).data ?? [];
  const foodMap = useFoodMap(householdId);
  const today = useToday();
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
  const starting = isStartingStock(items.length, household?.totalAdded);
  // Each row of chips counts what the other row lets through.
  const inLocation = items.filter(
    (i) => activeLocation.kind !== "location" || i.location.id === activeLocation.id,
  );
  const inCategory = items.filter((i) => !category || i.category === category);
  const outOfStockInCategory = outOfStock.filter((f) => !category || f.category === category);
  const shown = inLocation.filter((i) => !category || i.category === category);
  const fallbackCategory = t("inventory.categoryLabel");
  const categories = (
    activeLocation.kind === "outOfStock"
      ? groupByCategory(outOfStock, catalogCategories, fallbackCategory, category)
      : groupByCategory(inLocation, catalogCategories, fallbackCategory, category)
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
  const sortedOutOfStock = (list: readonly FoodChoice[]) =>
    list
      .map((food) => ({ food, label: name(food.names) }))
      .sort((a, b) => a.label.localeCompare(b.label));

  return (
    <div className="tab-page">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <PageTitle>{t("inventory.title")}</PageTitle>
        <FridgeCheckLink householdId={householdId} count={smartCount} />
      </header>
      {stock.data?.length === 0 && outOfStock.length === 0 ? (
        <FirstRun
          householdId={householdId}
          title={t("firstRun.title")}
          as="h2"
          showDemo={starting}
        />
      ) : stock.data?.length === 0 ? (
        <>
          <Link
            to="/h/$householdId/inventory/have"
            params={{ householdId }}
            className="pressable flex min-h-13 items-center gap-2.5 rounded-2xl border border-line bg-card pointer-hover:border-green-line px-3.5 text-base font-semibold text-ink-2 no-underline"
          >
            <Icon name="search" />
            {t("recipes.have.placeholder")}
          </Link>
          <FirstRun
            householdId={householdId}
            title={t("firstRun.title")}
            as="h2"
            showDemo={starting}
          />
          <section className="flex flex-col gap-2">
            <SectionTitle
              aside={
                <span className="rounded-full bg-chip px-2.5 py-0.5 text-[13px] font-extrabold tabular-nums">
                  {outOfStock.length}
                </span>
              }
            >
              {t("inventory.outOfStock")}
            </SectionTitle>
            <div className="food-grid">
              {sortedOutOfStock(outOfStock).map(({ food }) => (
                <EmptyFoodCard key={food.id} food={food} householdId={householdId} />
              ))}
            </div>
          </section>
        </>
      ) : (
        <>
          <Link
            to="/h/$householdId/inventory/have"
            params={{ householdId }}
            className="pressable flex min-h-13 items-center gap-2.5 rounded-2xl border border-line bg-card pointer-hover:border-green-line px-3.5 text-base font-semibold text-ink-2 no-underline"
          >
            <Icon name="search" />
            {t("recipes.have.placeholder")}
          </Link>
          {items.length > 0 && starting && (
            <StarterGoal householdId={householdId} count={items.length} />
          )}
          <fieldset
            aria-label={t("inventory.filterLabel")}
            className="m-0 min-w-0 border-0 no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4 md:mx-0 md:flex-wrap md:items-center md:px-0"
          >
            <span aria-hidden="true" className="hidden w-20 text-sm font-bold text-ink-2 md:block">
              {t("inventory.filterLabel")}
            </span>
            <FilterChip
              on={activeLocation.kind === "all"}
              onClick={() => setLocation({ kind: "all" })}
            >
              {t("inventory.all")} · {inCategory.length}
            </FilterChip>
            {household?.locations.map((loc) => (
              <FilterChip
                key={loc.id}
                on={activeLocation.kind === "location" && activeLocation.id === loc.id}
                onClick={() => setLocation({ kind: "location", id: loc.id })}
              >
                {loc.name} · {inCategory.filter((i) => i.location.id === loc.id).length}
              </FilterChip>
            ))}
            {items.length > 0 && outOfStock.length > 0 && (
              <FilterChip
                on={activeLocation.kind === "outOfStock"}
                onClick={() => setLocation({ kind: "outOfStock" })}
              >
                {t("inventory.outOfStock")} · {outOfStockInCategory.length}
              </FilterChip>
            )}
          </fieldset>
          {categories.length > 1 || category ? (
            <fieldset
              aria-label={t("inventory.categoryLabel")}
              className="m-0 -mt-1 min-w-0 border-0 no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4 md:mx-0 md:flex-wrap md:items-center md:px-0"
            >
              <span
                aria-hidden="true"
                className="hidden w-20 text-sm font-bold text-ink-2 md:block"
              >
                {t("inventory.categoryLabel")}
              </span>
              {categories.map(({ key, count, label }) => (
                <FilterChip
                  key={key}
                  on={category === key}
                  onClick={() => setCategory(category === key ? null : key)}
                >
                  {label} · {count}
                </FilterChip>
              ))}
            </fieldset>
          ) : null}

          <UnsureCard householdId={householdId} count={actionableUnsureCount} />
          {stock.isPending ? (
            <SkeletonList count={6} />
          ) : activeLocation.kind === "outOfStock" ? (
            outOfStockInCategory.length === 0 ? (
              <p className="m-0 mt-2 text-center text-base font-semibold text-ink-2">
                {t("inventory.emptyLocation")}
              </p>
            ) : (
              <div className="food-grid">
                {sortedOutOfStock(outOfStockInCategory).map(({ food }) => (
                  <EmptyFoodCard key={food.id} food={food} householdId={householdId} />
                ))}
              </div>
            )
          ) : shown.length === 0 ? (
            <div className="mt-2 flex flex-col items-center gap-3 text-center">
              <p className="m-0 text-base font-semibold text-ink-2">
                {t("inventory.emptyLocation")}
              </p>
              {(activeLocation.kind !== "all" || category) && (
                <button
                  type="button"
                  onClick={() => {
                    setLocation({ kind: "all" });
                    setCategory(null);
                  }}
                  className="pressable inline-flex min-h-11 items-center rounded-xl bg-brand-soft px-4 text-sm font-extrabold text-brand-ink"
                >
                  {t("inventory.clearFilters")}
                </button>
              )}
            </div>
          ) : (
            sections.map(
              (section) =>
                section.items.length > 0 && (
                  <section key={section.key} className="stock-section">
                    <SectionTitle
                      aside={
                        <span className="rounded-full bg-chip px-2.5 py-0.5 text-[13px] font-extrabold tabular-nums">
                          {section.items.length}
                        </span>
                      }
                    >
                      {section.title}
                    </SectionTitle>
                    <div className="food-grid">
                      {byFood(section.items)
                        .map((group) => ({ group, label: groupName(group) }))
                        .sort((a, b) => a.label.localeCompare(b.label))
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
            )
          )}
        </>
      )}
      {moving && (
        <MoveSheet householdId={householdId} item={moving} onClose={() => setMoving(null)} />
      )}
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
      className="food-row pressable flex min-h-16 items-center gap-3 py-2 pr-3 pl-3 text-ink no-underline"
    >
      <Tile
        short={food.short}
        icon={food.icon}
        tile={food.tile}
        size="lg"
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

function FilterChip({
  on,
  onClick,
  children,
}: {
  on: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`pressable min-h-11 max-w-full shrink-0 rounded-full border px-3.5 text-sm font-bold tabular-nums [overflow-wrap:anywhere] focus-visible:-outline-offset-4 ${on ? "border-brand-ink bg-brand-ink text-canvas" : "border-line bg-card text-ink pointer-hover:border-green-line"}`}
    >
      {children}
    </button>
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
      className="pressable mx-1 flex size-11 shrink-0 items-center justify-center rounded-xl bg-chip text-ink-2"
    >
      <Icon name="more" size={20} />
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
  const single = group.lots.length === 1 && first;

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

  if (unsure) {
    return (
      <div
        className={`${HOLDABLE} flex min-h-[54px] items-center rounded-2xl border border-dashed border-ink-2/50 bg-card/60 text-ink pointer-hover:border-green-line`}
      >
        <Link
          {...link}
          onContextMenu={showActions}
          className="pressable flex min-h-16 min-w-0 flex-1 items-center gap-3 py-2 pr-2 pl-3 text-ink no-underline"
        >
          <Tile
            short={first.short}
            icon={first.icon}
            variant={first.variant}
            tile={first.tile}
            size="lg"
            homemade={first.homemade}
          />
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="line-clamp-2 hyphens-auto [overflow-wrap:anywhere] text-base font-extrabold leading-snug">
                {label}
              </span>
              <span className="inline-flex items-center gap-[3px] text-xs font-extrabold text-amber-ink">
                <Icon name="question" size={13} />
                {t("inventory.unsure")}
              </span>
            </span>
            <span className="mt-0.5 block text-pretty text-xs font-semibold text-ink-2">
              {t("flows.unsure.lastConfirmed", {
                when: agoLabel(first.confirmedOn, today, t, language),
              })}
            </span>
          </span>
          <span className="shrink-0 text-[13px] font-extrabold text-brand-ink">
            {t("inventory.stillThere")}
          </span>
        </Link>
        <LotActions lot={first} onMove={onMove} />
      </div>
    );
  }

  if (group.lots.length === 1) {
    return (
      <div className={`${HOLDABLE} food-row flex min-h-16 items-center text-ink`}>
        <Link
          {...link}
          onContextMenu={showActions}
          className="pressable flex min-h-16 min-w-0 flex-1 items-center gap-3 py-2 pr-2 pl-3 text-ink no-underline"
        >
          <Tile
            short={first.short}
            icon={first.icon}
            variant={first.variant}
            tile={first.tile}
            size="lg"
            homemade={first.homemade}
            count={showsTimes(first) ? units : undefined}
          />
          <span className="min-w-0 flex-1">
            <span className="line-clamp-2 hyphens-auto [overflow-wrap:anywhere] text-base font-extrabold leading-snug">
              {label}
            </span>
            <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-semibold text-ink-2">
              {kind && <span className="font-bold">{kind}</span>}
              {first.counted ? (
                countLabel(t, first)
              ) : (
                <>
                  <LevelBars level={first.level} />
                  {t(`level.${first.level}`)}
                </>
              )}
            </span>
          </span>
          <Pill badge={badge(first)} />
        </Link>
        <LotActions lot={first} onMove={onMove} />
      </div>
    );
  }

  return (
    <div className="food-row">
      <div className="flex items-center">
        <Link
          {...link}
          className="pressable flex min-h-16 min-w-0 flex-1 items-center gap-3 rounded-[14px] py-2 pr-2 pl-3 text-ink no-underline"
        >
          <Tile
            short={first.short}
            icon={first.icon}
            variant={first.variant}
            tile={first.tile}
            size="lg"
            homemade={first.homemade}
            count={!first.counted ? units : undefined}
          />
          <span className="min-w-0 flex-1">
            <span className="line-clamp-2 hyphens-auto [overflow-wrap:anywhere] text-base font-extrabold leading-snug">
              {label}
            </span>
            <span className="mt-0.5 block text-xs font-semibold text-ink-2">
              {[
                kind,
                first.counted ? countLabel(t, { ...first, units }) : null,
                t("inventory.batches", { count: group.lots.length }),
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </span>
          {!expanded && <Pill badge={badge(first)} />}
        </Link>
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={t(expanded ? "inventory.collapse" : "inventory.expand", { name: label })}
          onClick={() => setExpanded(!expanded)}
          className="pressable flex size-11 shrink-0 items-center justify-center rounded-xl text-ink-2"
        >
          <Icon name={expanded ? "chevronUp" : "chevronDown"} size={18} />
        </button>
      </div>
      {expanded && (
        <div className="flex flex-col gap-0.5 pr-1 pb-2.5 pl-[62px] animate-[fade-in_150ms_ease-out]">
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
