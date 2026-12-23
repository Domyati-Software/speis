import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import { useLanguage, useToday } from "../ui/parts";
import { dinnerIdea, suggestions } from "./model";
import { useIngredientName, useRecipeMatches, useSoonWord } from "./parts";

/** The same dinner idea as Recipes, just after the most urgent foods. */
export function CookTonight({ householdId }: { householdId: string }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const soonWord = useSoonWord();
  const ingredientName = useIngredientName();
  const best = dinnerIdea(suggestions(useRecipeMatches(householdId) ?? []), useToday());
  if (!best) return null;
  const uses = new Intl.ListFormat(language, { type: "conjunction" }).format(
    best.soon.map((m) =>
      t("recipes.suggest.item", { name: ingredientName(m), when: m.lot ? soonWord(m.lot) : "" }),
    ),
  );
  return (
    <Link
      to="/h/$householdId/recipe/$recipeId"
      params={{ householdId, recipeId: best.recipe.id }}
      className="pressable flex items-center gap-3 rounded-[18px] bg-forest-card px-3.5 py-3 text-white no-underline"
    >
      <span
        aria-hidden="true"
        className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-white/15"
      >
        <Icon name="pot" size={24} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-xs font-extrabold uppercase tracking-[0.04em] text-on-forest">
          {t("recipes.suggest.label")}
        </span>
        <span className="line-clamp-2 hyphens-auto [overflow-wrap:anywhere] text-[17px] font-extrabold leading-[1.2]">
          {best.recipe.name}
        </span>
        <span className="mt-0.5 block text-[13px] font-semibold text-on-forest">
          {t("recipes.suggest.uses", { list: uses })}
        </span>
      </span>
      <span className="inline-flex items-center gap-0.5 whitespace-nowrap text-[13px] font-extrabold">
        <span className="max-sm:sr-only">{t("recipes.suggest.view")}</span>
        <Icon name="chevronRight" size={16} />
      </span>
    </Link>
  );
}
