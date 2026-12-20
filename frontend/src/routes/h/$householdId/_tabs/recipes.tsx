import { createFileRoute, Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { type RecipeMatch, suggestions } from "../../../../recipes/model";
import { HomeLine, SoonPills, useRecipeMatches } from "../../../../recipes/parts";
import { AssistantPromo } from "../../../../ui/AssistantPromo";
import { Icon } from "../../../../ui/Icon";
import { EmptyState, PageTitle, SectionTitle, SkeletonList } from "../../../../ui/parts";

export const Route = createFileRoute("/h/$householdId/_tabs/recipes")({
  component: Recipes,
});

function Recipes() {
  const { t } = useTranslation();
  const { householdId } = Route.useParams();
  const matches = useRecipeMatches(householdId);
  const suggested = suggestions(matches ?? []);
  const rest = (matches ?? []).filter((m) => !suggested.includes(m));

  return (
    <div className="tab-page">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <PageTitle>{t("recipes.title")}</PageTitle>
        {matches && matches.length > 0 && (
          <Link
            to="/h/$householdId/recipe/new"
            params={{ householdId }}
            className="pressable inline-flex min-h-11 items-center gap-1.5 rounded-full bg-brand-soft px-3.5 text-sm font-extrabold text-brand-ink no-underline"
          >
            <Icon name="plus" size={18} />
            {t("recipes.new")}
          </Link>
        )}
      </header>

      {!matches ? (
        <SkeletonList count={4} />
      ) : matches.length === 0 ? (
        <NoRecipes householdId={householdId} />
      ) : (
        <>
          {suggested.length > 0 && (
            <section className="flex flex-col gap-1.5">
              <SectionTitle>{t("recipes.usesExpiring")}</SectionTitle>
              <div className="food-grid">
                {suggested.map((match) => (
                  <SuggestedCard key={match.recipe.id} match={match} householdId={householdId} />
                ))}
              </div>
            </section>
          )}
          {rest.length > 0 && (
            <section className="flex flex-col gap-1.5">
              <SectionTitle>{t("recipes.all")}</SectionTitle>
              <div className="food-grid">
                {rest.map((match) => (
                  <Link
                    key={match.recipe.id}
                    to="/h/$householdId/recipe/$recipeId"
                    params={{ householdId, recipeId: match.recipe.id }}
                    className="food-row flex min-h-16 items-center gap-3 px-4 py-3 text-ink"
                  >
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-ink">
                      <Icon name="book" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-base font-bold">
                        {match.recipe.name}
                      </span>
                      <span className="mt-px flex">
                        <HomeLine match={match} />
                      </span>
                    </span>
                    <Icon name="chevronRight" size={18} className="text-ink-2" />
                  </Link>
                ))}
              </div>
            </section>
          )}
        </>
      )}
      <AssistantPromo householdId={householdId} placement="recipes" />
    </div>
  );
}

function SuggestedCard({ match, householdId }: { match: RecipeMatch; householdId: string }) {
  const { t } = useTranslation();
  return (
    <Link
      to="/h/$householdId/recipe/$recipeId"
      params={{ householdId, recipeId: match.recipe.id }}
      className="pressable food-row flex flex-col gap-2 p-4 text-ink"
    >
      <span className="flex items-baseline justify-between gap-2">
        <span className="min-w-0 truncate text-[17px] font-extrabold">{match.recipe.name}</span>
        <span className="whitespace-nowrap text-[13px] font-semibold text-ink-2">
          {t("recipes.portions", { count: match.recipe.servings })}
        </span>
      </span>
      <SoonPills match={match} />
      <HomeLine match={match} />
    </Link>
  );
}

function NoRecipes({ householdId }: { householdId: string }) {
  const { t } = useTranslation();
  return (
    <EmptyState icon="book" title={t("recipes.empty.title")} body={t("recipes.empty.body")}>
      <Link
        to="/h/$householdId/recipe/new"
        params={{ householdId }}
        className="pressable mt-3 flex min-h-12 items-center justify-center gap-2 rounded-xl bg-brand px-6 font-extrabold text-white"
      >
        <Icon name="plus" size={22} />
        {t("recipes.empty.button")}
      </Link>
    </EmptyState>
  );
}
