import { useCanGoBack, useRouter } from "@tanstack/react-router";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useFoodMap, useRecipes, useStock } from "../data/queries";
import { Icon } from "../ui/Icon";
import { daysBetween, durationLabel, type StockItem } from "../ui/model";
import { Pill, Tile, useBadge, useName, useToday } from "../ui/parts";
import { firstBatches, type IngredientMatch, matchRecipe, type RecipeMatch } from "./model";

/** Every recipe matched against the current stock, in name order. */
export function useRecipeMatches(householdId: string): RecipeMatch[] | undefined {
  const recipes = useRecipes(householdId).data;
  const stock = useStock(householdId).data;
  const foods = useFoodMap(householdId);
  const today = useToday();
  return useMemo(() => {
    if (!recipes || !stock || !foods) return undefined;
    const batches = firstBatches(stock);
    return recipes.map((recipe) => matchRecipe(recipe, batches, foods, today));
  }, [recipes, stock, foods, today]);
}

/** "today", "tomorrow", "2 days", "check it": how soon a batch needs eating, in running text. */
export function useSoonWord(): (lot: StockItem) => string {
  const { t } = useTranslation();
  const today = useToday();
  return (lot) => {
    if (lot.expiresOn === null) return "";
    const days = daysBetween(today, lot.expiresOn);
    if (days < 0)
      return t(lot.dateKind === "use_by" ? "recipes.when.overdue" : "recipes.when.check");
    if (days === 0) return t("relative.today");
    if (days === 1) return t("relative.tomorrow");
    return durationLabel(days, t);
  };
}

export function useIngredientName(): (match: IngredientMatch) => string {
  const { t } = useTranslation();
  const name = useName();
  return (match) => (match.food ? name(match.food.names) : t("recipes.detail.unknownFood"));
}

/** "Hackfleisch today", one pill per ingredient that expires soon. */
export function SoonPills({ match }: { match: RecipeMatch }) {
  const { t } = useTranslation();
  const badge = useBadge();
  const soonWord = useSoonWord();
  const ingredientName = useIngredientName();
  if (match.soon.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-1.5">
      {match.soon.map((m) =>
        m.lot ? (
          <Pill key={m.ingredient.foodId} badge={badge(m.lot)}>
            {t("recipes.soonBadge", { name: ingredientName(m), when: soonWord(m.lot) })}
          </Pill>
        ) : null,
      )}
    </span>
  );
}

/** "All 5 at home" or "5 of 6, missing Parmesan". */
export function HomeLine({ match }: { match: RecipeMatch }) {
  const { t } = useTranslation();
  const ingredientName = useIngredientName();
  if (match.counted === 0) return null;
  const missing = match.missing.length;
  const complete = missing === 0;
  return (
    <span
      className={`inline-flex min-w-0 items-center gap-[5px] text-[13px] font-bold ${complete ? "text-brand-ink" : "text-amber-ink"}`}
    >
      <Icon name={complete ? "check" : "basket"} size={15} />
      <span className="[overflow-wrap:anywhere]">
        {complete
          ? t("recipes.allHome", { count: match.counted })
          : t("recipes.partHome", {
              have: match.atHome,
              count: match.counted,
              missing: missing <= 2 ? match.missing.map(ingredientName).join(", ") : missing,
            })}
      </span>
    </span>
  );
}

export function BackToRecipes({ householdId }: { householdId: string }) {
  const { t } = useTranslation();
  const router = useRouter();
  const canGoBack = useCanGoBack();
  return (
    <button
      type="button"
      aria-label={t("common.back")}
      onClick={() =>
        canGoBack
          ? router.history.back()
          : void router.navigate({ to: "/h/$householdId/recipes", params: { householdId } })
      }
      className="pressable nav-button"
    >
      <Icon name="back" size={20} />
    </button>
  );
}

export function RoundButton({
  label,
  icon,
  onClick,
}: {
  label: string;
  icon: "pencil" | "close";
  onClick: () => void;
}) {
  return (
    <button type="button" aria-label={label} onClick={onClick} className="pressable nav-button">
      <Icon name={icon} size={20} />
    </button>
  );
}

/** Use the same ingredients on the suggestion and the recipe it opens. */
export function RecipeArt({ match }: { match: RecipeMatch }) {
  const ingredients = [...match.soon, ...match.ingredients.filter((part) => !part.soon)]
    .flatMap(({ food }) => food ?? [])
    .slice(0, 3);
  if (ingredients.length === 0) return null;
  return (
    <span aria-hidden="true" className="flex justify-center gap-1 py-3">
      {ingredients.map((food) => (
        <span
          key={food.id}
          className="rounded-[18px] shadow-sm first:-rotate-12 last:rotate-12 only:rotate-0 nth-2:-translate-y-2"
        >
          <Tile
            short={food.short}
            icon={food.icon}
            tile={food.tile}
            homemade={food.homemade}
            size="hero"
          />
        </span>
      ))}
    </span>
  );
}
