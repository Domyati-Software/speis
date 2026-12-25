import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useCategories, useFoods, useStock } from "../../../../data/queries";
import { searchHave } from "../../../../have/answer";
import { groupByCategory, recentSearches, rememberSearch } from "../../../../have/browse";
import { HaveAnswer } from "../../../../have/HaveAnswer";
import { Icon } from "../../../../ui/Icon";
import { type StockItem, shortLabel, urgencyGroup } from "../../../../ui/model";
import { TabPage } from "../../../../ui/Page";
import {
  EmptyState,
  SectionTitle,
  SkeletonList,
  Tile,
  useLanguage,
  useName,
  useToday,
} from "../../../../ui/parts";

export const Route = createFileRoute("/h/$householdId/_tabs/inventory_/have")({
  validateSearch: (search: Record<string, unknown>): { q?: string } =>
    typeof search.q === "string" && search.q !== "" ? { q: search.q } : {},
  component: DoIHave,
});

function DoIHave() {
  const { t } = useTranslation();
  const language = useLanguage();
  const name = useName();
  const { householdId } = Route.useParams();
  const { q = "" } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const foods = useFoods(householdId).data;
  const stock = useStock(householdId).data;
  const [query, setQuery] = useState(q);
  const search = (next: string) => {
    setQuery(next);
    void navigate({ search: next.trim() ? { q: next } : {}, replace: true });
  };
  const result = foods && stock ? searchHave(foods, stock, query, language) : null;
  const remember = () => result?.food && rememberSearch(householdId, result.food.id);

  return (
    <TabPage width="narrow">
      <h1 className="sr-only">{t("recipes.have.label")}</h1>
      <div className="flex items-center gap-2">
        <Link
          to="/h/$householdId/inventory"
          params={{ householdId }}
          aria-label={t("recipes.have.back")}
          className="pressable nav-button"
        >
          <Icon name="back" size={20} />
        </Link>
        <label className="field flex-1 pr-2">
          <Icon name="search" />
          <span className="sr-only">{t("recipes.have.label")}</span>
          <input
            type="search"
            value={query}
            // biome-ignore lint/a11y/noAutofocus: the screen exists to type a question
            autoFocus={q === ""}
            enterKeyHint="search"
            placeholder={t("recipes.have.placeholder")}
            onChange={(event) => search(event.target.value)}
            onKeyDown={(event) => event.key === "Enter" && remember()}
            onBlur={remember}
          />
          {query && (
            <button
              type="button"
              onClick={() => search("")}
              aria-label={t("common.clear")}
              className="flex size-11 items-center justify-center rounded-full text-ink-2"
            >
              <Icon name="close" size={18} />
            </button>
          )}
        </label>
      </div>
      {!foods || !stock ? (
        <SkeletonList count={3} />
      ) : query.trim() ? (
        <>
          <HaveAnswer
            householdId={householdId}
            query={query}
            food={result?.food ?? null}
            also={result?.also ?? []}
            onAct={remember}
          />
          {result?.custom.map((food) => (
            <Link
              key={food.id}
              to="/h/$householdId/food/$foodId"
              params={{ householdId, foodId: food.id }}
              className="pressable option-row text-brand-ink"
            >
              <Tile short={food.short} icon={food.icon} tile={food.tile} homemade={food.homemade} />
              <span className="min-w-0 flex-1 break-words">
                {t("detail.manage", { name: name(food.names) })}
              </span>
              <Icon name="chevronRight" size={18} />
            </Link>
          ))}
        </>
      ) : (
        <Browse householdId={householdId} stock={stock} onPick={search} />
      )}
    </TabPage>
  );
}

function Browse({
  householdId,
  stock,
  onPick,
}: {
  householdId: string;
  stock: readonly StockItem[];
  onPick: (query: string) => void;
}) {
  const { t } = useTranslation();
  const name = useName();
  const today = useToday();
  const foods = useFoods(householdId).data ?? [];
  const catalogCategories = useCategories(householdId) ?? [];
  const recent = recentSearches(householdId).flatMap((id) => foods.find((f) => f.id === id) ?? []);
  const categories = groupByCategory(stock, catalogCategories, t("inventory.categoryLabel")).map(
    ({ key: category, names, icon, tile, items }) => {
      const groups = items.map((item) => urgencyGroup(item.expiresOn, today));
      const urgency = groups.includes("today") ? "today" : groups.includes("next3") ? "soon" : null;
      return { category, names, count: items.length, tile, icon, urgency };
    },
  );

  return (
    <>
      {recent.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-0.5 ml-1 text-note font-bold text-ink-2">
            {t("recipes.have.recent")}
          </span>
          {recent.map((food) => (
            <button
              key={food.id}
              type="button"
              onClick={() => onPick(name(food.names))}
              className="pressable action-outline action-inline text-ink"
            >
              {name(food.names)}
            </button>
          ))}
        </div>
      )}
      {categories.length === 0 ? (
        <EmptyState
          icon="basket"
          title={t("recipes.have.emptyTitle")}
          body={t("recipes.have.emptyBody")}
        />
      ) : (
        <section className="flex flex-col gap-1.5">
          <SectionTitle
            aside={
              <span className="inline-flex items-center gap-[5px] text-xs font-bold">
                <Icon name="clock" size={16} className="text-amber-ink" />
                {t("recipes.have.soonLegend")}
              </span>
            }
          >
            {t("recipes.have.browse")}
          </SectionTitle>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {categories.map(({ category, names, count, tile, icon, urgency }) => (
              <Link
                key={category}
                to="/h/$householdId/inventory/have/$category"
                params={{ householdId, category }}
                className="pressable relative flex min-w-0 flex-col items-start gap-1 rounded-3xl border border-line bg-card p-3.5 text-ink no-underline hover:border-green-line"
              >
                <Tile
                  short={{
                    de: shortLabel(names.de),
                    en: shortLabel(names.en),
                  }}
                  icon={icon}
                  tile={tile}
                  size="category"
                />
                <span className="mt-1 text-control font-extrabold leading-tight hyphens-auto [overflow-wrap:anywhere]">
                  {name(names)}
                </span>
                <span className="text-xs font-semibold text-ink-2">
                  {t("recipes.have.items", { count })}
                </span>
                {urgency && (
                  <span
                    role="img"
                    aria-label={t(
                      urgency === "today" ? "recipes.have.dotToday" : "recipes.have.dotSoon",
                    )}
                    className={`absolute top-3 right-2.5 grid size-8 place-items-center rounded-full ${urgency === "today" ? "bg-danger/10 text-danger-ink" : "bg-amber-fill/30 text-amber-ink"}`}
                  >
                    <Icon name="clock" size={17} />
                  </span>
                )}
              </Link>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
