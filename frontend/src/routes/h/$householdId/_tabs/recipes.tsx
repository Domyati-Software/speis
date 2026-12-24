import { createFileRoute, Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { dinnerIdea, type RecipeMatch, suggestions } from "../../../../recipes/model";
import { HomeLine, RecipeArt, SoonPills, useRecipeMatches } from "../../../../recipes/parts";
import { AssistantPromo } from "../../../../ui/AssistantPromo";
import { Icon } from "../../../../ui/Icon";
import { TabPage } from "../../../../ui/Page";
import {
  EmptyState,
  PageTitle,
  SectionTitle,
  SkeletonList,
  Tile,
  useToday,
} from "../../../../ui/parts";

export const Route = createFileRoute("/h/$householdId/_tabs/recipes")({
  component: Recipes,
});

function Recipes() {
  const { t } = useTranslation();
  const { householdId } = Route.useParams();
  const matches = useRecipeMatches(householdId);
  const suggested = suggestions(matches ?? []);
  const featured = dinnerIdea(suggested, useToday());
  const rest = [
    ...suggested.filter((match) => match !== featured),
    ...(matches ?? []).filter((match) => !match.soon.length),
  ];

  return (
    <TabPage width="wide">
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
          {featured && <DinnerCard match={featured} householdId={householdId} />}
          {rest.length > 0 && (
            <section className="flex flex-col gap-1.5">
              <SectionTitle>{t(featured ? "recipes.more" : "recipes.all")}</SectionTitle>
              <div className="food-grid">
                {rest.map((match) => {
                  const first = (match.soon[0] ?? match.ingredients[0])?.food;
                  return (
                    <Link
                      key={match.recipe.id}
                      to="/h/$householdId/recipe/$recipeId"
                      params={{ householdId, recipeId: match.recipe.id }}
                      className="food-row flex min-h-16 items-center gap-3 px-4 py-3 text-ink"
                    >
                      {first ? (
                        <Tile
                          short={first.short}
                          icon={first.icon}
                          tile={first.tile}
                          homemade={first.homemade}
                        />
                      ) : (
                        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-ink">
                          <Icon name="book" />
                        </span>
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-base font-bold">
                          {match.recipe.name}
                        </span>
                        <SoonPills match={match} />
                        <span className="mt-px flex">
                          <HomeLine match={match} />
                        </span>
                      </span>
                      <Icon name="chevronRight" size={18} className="text-ink-2" />
                    </Link>
                  );
                })}
              </div>
            </section>
          )}
        </>
      )}
      <AssistantPromo householdId={householdId} placement="recipes" />
    </TabPage>
  );
}

function DinnerCard({ match, householdId }: { match: RecipeMatch; householdId: string }) {
  const { t } = useTranslation();
  return (
    <Link
      to="/h/$householdId/recipe/$recipeId"
      params={{ householdId, recipeId: match.recipe.id }}
      className="pressable flex flex-col gap-3 surface-feature p-5 no-underline sm:grid sm:grid-cols-[1fr_auto] sm:items-center sm:gap-x-6 sm:p-6"
    >
      <span className="flex flex-wrap items-center justify-between gap-2 text-sm font-bold">
        <span className="font-extrabold">{t("recipes.suggest.label")}</span>
        {t("recipes.portions", { count: match.recipe.servings })}
      </span>
      <span className="sm:col-start-2 sm:row-span-3 sm:row-start-1">
        <RecipeArt match={match} />
      </span>
      <span className="flex min-w-0 flex-col items-start gap-2">
        <span className="feature-title">{match.recipe.name}</span>
        <span className="text-sm font-bold">{t("recipes.usesExpiring")}</span>
        <SoonPills match={match} />
      </span>
      <span className="flex flex-wrap items-center justify-between gap-2">
        <HomeLine match={match} />
        <span className="inline-flex items-center gap-1 text-sm font-extrabold">
          {t("recipes.suggest.view")} <Icon name="chevronRight" size={16} />
        </span>
      </span>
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
        className="pressable action-primary action-compact mt-3"
      >
        <Icon name="plus" size={22} />
        {t("recipes.empty.button")}
      </Link>
    </EmptyState>
  );
}
