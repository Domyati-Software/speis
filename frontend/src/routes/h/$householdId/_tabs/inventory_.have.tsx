import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useCategories, useFoods, useStock } from "../../../../data/queries";
import { searchHave } from "../../../../have/answer";
import { groupByCategory, recentSearches, rememberSearch } from "../../../../have/browse";
import { HaveAnswer } from "../../../../have/HaveAnswer";
import { Icon } from "../../../../ui/Icon";
import { type StockItem, shortLabel, urgencyGroup } from "../../../../ui/model";
import {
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
    <div className="tab-page mx-auto max-w-2xl">
      <div className="flex items-center gap-2">
        <Link
          to="/h/$householdId/inventory"
          params={{ householdId }}
          aria-label={t("recipes.have.back")}
          className="pressable flex size-11 shrink-0 items-center justify-center rounded-full bg-track text-ink-3"
        >
          <Icon name="back" size={22} />
        </Link>
        <label className="flex h-[52px] min-w-0 flex-1 items-center gap-2.5 rounded-2xl border-2 border-brand bg-card pr-2 pl-3.5 text-brand-ink">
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
            className="min-w-0 flex-1 bg-transparent text-lg font-bold text-ink outline-none placeholder:font-semibold placeholder:text-ink-2 [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button
              type="button"
              onClick={() => search("")}
              aria-label={t("common.clear")}
              className="flex size-9 items-center justify-center rounded-full text-ink-2"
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
              className="pressable flex min-h-12 items-center gap-3 rounded-2xl bg-card p-3 font-extrabold text-brand-ink no-underline"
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
    </div>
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
          <span className="mr-0.5 ml-1 text-[13px] font-bold text-ink-2">
            {t("recipes.have.recent")}
          </span>
          {recent.map((food) => (
            <button
              key={food.id}
              type="button"
              onClick={() => onPick(name(food.names))}
              className="pressable inline-flex min-h-10 items-center rounded-full border-[1.5px] border-line bg-card px-3.5 text-sm font-bold text-ink"
            >
              {name(food.names)}
            </button>
          ))}
        </div>
      )}
      {categories.length > 0 && (
        <section className="flex flex-col gap-1.5">
          <SectionTitle
            aside={
              <span className="inline-flex items-center gap-[5px] text-xs font-bold">
                <span className="size-2.5 rounded-full bg-amber-line" />
                {t("recipes.have.soonLegend")}
              </span>
            }
          >
            {t("recipes.have.browse")}
          </SectionTitle>
          <div className="grid grid-cols-3 gap-2">
            {categories.map(({ category, names, count, tile, icon, urgency }) => (
              <Link
                key={category}
                to="/h/$householdId/inventory/have/$category"
                params={{ householdId, category }}
                className="pressable relative flex min-h-[108px] flex-col items-center gap-1 rounded-2xl bg-card px-1 pt-3 pb-2.5 text-center text-ink no-underline"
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
                <span className="line-clamp-2 break-words text-sm font-extrabold leading-tight">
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
                    className={`absolute top-2.5 right-2.5 rounded-full ${urgency === "today" ? "size-3 bg-danger" : "size-2.5 bg-amber-line"}`}
                  />
                )}
              </Link>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
