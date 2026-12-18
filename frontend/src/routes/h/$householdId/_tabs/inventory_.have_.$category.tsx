import { createFileRoute, Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useCategoryName, useStock } from "../../../../data/queries";
import { Icon } from "../../../../ui/Icon";
import { byFood, relativeDay, type StockItem } from "../../../../ui/model";
import {
  LevelBars,
  Pill,
  SkeletonList,
  Tile,
  useBadge,
  useLanguage,
  useLotName,
  useToday,
} from "../../../../ui/parts";
import { countLabel } from "../../../../ui/StockCard";

export const Route = createFileRoute("/h/$householdId/_tabs/inventory_/have_/$category")({
  component: CategoryView,
});

function CategoryView() {
  const { t } = useTranslation();
  const { householdId, category } = Route.useParams();
  const stock = useStock(householdId).data;
  const categoryName = useCategoryName(householdId)(category);
  const items = (stock ?? []).filter((item) => item.category === category);
  const groups = byFood(items).map((group) => group.lots);

  return (
    <div className="tab-page mx-auto max-w-2xl">
      <div className="flex items-center gap-2.5">
        <Link
          to="/h/$householdId/inventory/have"
          params={{ householdId }}
          aria-label={t("recipes.have.backToHave")}
          className="pressable flex size-11 shrink-0 items-center justify-center rounded-full bg-track text-ink-3"
        >
          <Icon name="back" size={22} />
        </Link>
        <div className="min-w-0">
          <h1 className="m-0 break-words text-2xl font-extrabold leading-[1.2]">{categoryName}</h1>
          <div className="text-[13px] font-semibold text-ink-2">
            {t("recipes.have.categorySub", {
              items: t("recipes.have.items", { count: items.length }),
            })}
          </div>
        </div>
      </div>
      {!stock ? (
        <SkeletonList count={4} />
      ) : groups.length === 0 ? (
        <p className="m-0 mt-4 text-center text-base font-semibold text-ink-2">
          {t("recipes.have.nothing")}
        </p>
      ) : (
        groups.map((lots) => <FoodGroup key={lots[0]?.id} householdId={householdId} lots={lots} />)
      )}
    </div>
  );
}

function FoodGroup({ householdId, lots }: { householdId: string; lots: StockItem[] }) {
  const lotName = useLotName();
  const first = lots[0];
  if (!first) return null;
  const label = lotName(first, first.variant);
  return (
    <div className="overflow-hidden rounded-2xl bg-card">
      <div className="flex items-center gap-3 px-3.5 py-2">
        <Tile
          short={first.short}
          icon={first.icon}
          variant={first.variant}
          tile={first.tile}
          size="md"
          homemade={first.homemade}
        />
        <span className="min-w-0 flex-1 truncate text-base font-extrabold">{label}</span>
        <span className="text-sm font-extrabold text-ink-2">
          {lots.reduce((sum, lot) => sum + lot.units, 0)}
        </span>
      </div>
      {lots.map((lot) => (
        <LotRow key={lot.id} householdId={householdId} lot={lot} />
      ))}
    </div>
  );
}

function LotRow({ householdId, lot }: { householdId: string; lot: StockItem }) {
  const { t } = useTranslation();
  const badge = useBadge();
  const language = useLanguage();
  const today = useToday();
  const state =
    lot.level === "low"
      ? t("level.low")
      : lot.openedOn
        ? t("stock.openedWhen", { when: relativeDay(lot.openedOn, today, t, language) })
        : t("stock.sealed");
  return (
    <Link
      to="/h/$householdId/food/$foodId"
      params={{ householdId, foodId: lot.foodId }}
      className="flex min-h-[46px] items-center gap-2.5 border-divider border-t pr-3.5 pl-16 text-ink no-underline"
    >
      <span className="shrink-0 whitespace-nowrap rounded-full bg-chip px-2 py-0.5 text-xs font-bold text-chip-ink">
        {lot.location.name}
      </span>
      {!lot.counted && (lot.openedOn || lot.level !== "full") && <LevelBars level={lot.level} />}
      <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-ink-3">
        {lot.counted ? countLabel(t, lot) : lot.units > 1 ? `${lot.units} × ${state}` : state}
      </span>
      <Pill badge={badge(lot)} />
    </Link>
  );
}
