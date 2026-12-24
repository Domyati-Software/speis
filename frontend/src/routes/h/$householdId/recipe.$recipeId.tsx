import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { shoppingAddCommand } from "../../../data/commands";
import { useShopping } from "../../../data/queries";
import { CookSheet } from "../../../recipes/CookSheet";
import type { IngredientMatch, RecipeMatch } from "../../../recipes/model";
import {
  BackToRecipes,
  RecipeArt,
  RoundButton,
  useIngredientName,
  useRecipeMatches,
} from "../../../recipes/parts";
import { AppHeader } from "../../../ui/AppHeader";
import { Icon } from "../../../ui/Icon";
import { isOnShoppingList } from "../../../ui/model";
import { Pill, SectionTitle, SkeletonList, useBadge } from "../../../ui/parts";
import { useUndoable } from "../../../ui/toast";

export const Route = createFileRoute("/h/$householdId/recipe/$recipeId")({
  component: RecipeDetail,
});

function RecipeDetail() {
  const { t } = useTranslation();
  const { householdId, recipeId } = Route.useParams();
  const navigate = useNavigate();
  const matches = useRecipeMatches(householdId);
  const shopping = useShopping(householdId).data;
  const isListed = (foodId: string) => isOnShoppingList(shopping, foodId);
  const match = matches?.find((m) => m.recipe.id === recipeId);
  const [cooking, setCooking] = useState(false);
  const tallFooter = (match?.missing.length ?? 0) > 0;

  useEffect(() => {
    document.documentElement.style.setProperty("--toast-offset", tallFooter ? "176px" : "104px");
    return () => {
      document.documentElement.style.removeProperty("--toast-offset");
    };
  }, [tallFooter]);

  return (
    <>
      <AppHeader householdId={householdId} wideOnly />
      <div className="page-enter mx-auto flex min-h-dvh max-w-xl flex-col gap-3 bg-canvas px-4 pt-[max(16px,env(safe-area-inset-top))] pb-[calc(160px+env(safe-area-inset-bottom))] lg:min-h-0 lg:max-w-3xl lg:pt-8">
        <div className="flex items-center justify-between">
          <BackToRecipes householdId={householdId} />
          {match && (
            <RoundButton
              label={t("recipes.detail.edit")}
              icon="pencil"
              onClick={() =>
                void navigate({
                  to: "/h/$householdId/recipe/$recipeId/edit",
                  params: { householdId, recipeId },
                })
              }
            />
          )}
        </div>
        {!matches ? (
          <SkeletonList count={5} />
        ) : !match ? (
          <p className="m-0 mt-6 text-center text-base font-semibold text-ink-2">
            {t("recipes.detail.gone")}
          </p>
        ) : (
          <>
            <Body isListed={isListed} match={match} householdId={householdId} />
            <Actions
              isListed={isListed}
              match={match}
              householdId={householdId}
              onCook={() => setCooking(true)}
            />
            {cooking && (
              <CookSheet
                match={match}
                householdId={householdId}
                onClose={() => setCooking(false)}
                onDone={() => void navigate({ to: "/h/$householdId", params: { householdId } })}
              />
            )}
          </>
        )}
      </div>
    </>
  );
}

type RecipeProps = {
  match: RecipeMatch;
  householdId: string;
  isListed: (foodId: string) => boolean;
};

function Body({ match, householdId, isListed }: RecipeProps) {
  const { t } = useTranslation();
  const { recipe } = match;
  const staples = match.ingredients.filter((m) => m.status === "staple");
  const ingredientName = useIngredientName();
  const subtitle = [
    t("recipes.portions", { count: recipe.servings }),
    ...(match.soon.length > 0 ? [t("recipes.detail.soon", { count: match.soon.length })] : []),
  ].join(" · ");

  return (
    <>
      <header className="flex flex-col gap-2 surface-feature px-4 py-5 text-center sm:px-7">
        <RecipeArt match={match} />
        <h1 className="detail-title">{recipe.name}</h1>
        <div className="text-sm font-bold">{subtitle}</div>
      </header>
      {recipe.ingredients.length > 0 && (
        <section className="flex flex-col gap-1.5">
          <SectionTitle
            aside={
              match.counted > 0 && (
                <span className="rounded-full bg-chip px-2.5 py-1 text-[13px] font-bold tabular-nums">
                  {t("recipes.detail.homeCount", { have: match.atHome, count: match.counted })}
                </span>
              )
            }
          >
            {t("recipes.detail.ingredients")}
          </SectionTitle>
          <ul className="m-0 list-none overflow-hidden surface-group p-0">
            {match.ingredients
              .filter((m) => m.status !== "staple")
              .map((m) => (
                <IngredientRow
                  listed={isListed(m.ingredient.foodId)}
                  key={m.ingredient.foodId}
                  match={m}
                  householdId={householdId}
                />
              ))}
            {staples.length > 0 && (
              <li className="flex min-h-14 items-center gap-2.5 border-divider border-t px-3.5 py-1.5 first:border-t-0">
                <span
                  role="img"
                  aria-label={t("recipes.detail.staple")}
                  className="flex size-6 shrink-0 items-center justify-center rounded-full bg-line text-ink-2"
                >
                  <Icon name="minus" size={14} />
                </span>
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere] text-base font-bold text-ink-2">
                  {staples.map(ingredientName).join(", ")}
                </span>
                <span className="text-[13px] font-semibold text-ink-2">
                  {t("recipes.detail.assumed")}
                </span>
              </li>
            )}
          </ul>
        </section>
      )}
      {recipe.steps && (
        <section className="border-t border-line px-1 pt-3 text-base leading-relaxed text-ink-3 [overflow-wrap:anywhere]">
          <h2 className="m-0 mb-2 text-base font-extrabold text-ink">
            {t("recipes.detail.steps")}
          </h2>
          <p className="m-0 whitespace-pre-line">{recipe.steps}</p>
        </section>
      )}
    </>
  );
}

function IngredientRow({
  match,
  householdId,
  listed,
}: {
  match: IngredientMatch;
  householdId: string;
  listed: boolean;
}) {
  const { t } = useTranslation();
  const badge = useBadge();
  const ingredientName = useIngredientName();
  const undoable = useUndoable(householdId);
  const name = ingredientName(match);
  const home = match.status === "home";

  return (
    <li className="flex min-h-14 items-center gap-2.5 border-divider border-t px-3.5 py-1.5 first:border-t-0">
      {home ? (
        <span
          role="img"
          aria-label={t("recipes.detail.atHome")}
          className="flex size-6 shrink-0 items-center justify-center rounded-full bg-brand text-white"
        >
          <Icon name="check" size={15} strokeWidth={2.6} />
        </span>
      ) : (
        <span
          role="img"
          aria-label={t("recipes.detail.missing")}
          className="size-6 shrink-0 rounded-full border-2 border-dashed border-amber-line"
        />
      )}
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere] text-base font-bold text-ink">
        {name}
        {match.ingredient.amount && (
          <span className="text-sm font-semibold text-ink-2"> {match.ingredient.amount}</span>
        )}
      </span>
      {home && match.soon && match.lot && <Pill badge={badge(match.lot)} />}
      {!home &&
        (listed ? (
          <Link
            to="/h/$householdId/shopping"
            params={{ householdId }}
            className="text-[13px] font-bold text-brand-ink no-underline"
          >
            {t("recipes.detail.listed")}
          </Link>
        ) : (
          <button
            type="button"
            aria-label={t("recipes.detail.addOne", { name })}
            onClick={() =>
              undoable(
                shoppingAddCommand({ food_id: match.ingredient.foodId }),
                t("recipes.detail.addedOne", { name }),
              )
            }
            className="pressable inline-flex min-h-11 items-center gap-1 rounded-[10px] border-[1.5px] border-brand bg-card px-3 text-[13px] font-extrabold text-brand-ink"
          >
            <Icon name="plus" size={14} />
            {t("recipes.detail.list")}
          </button>
        ))}
    </li>
  );
}

function Actions({ match, householdId, onCook, isListed }: RecipeProps & { onCook: () => void }) {
  const { t } = useTranslation();
  const undoable = useUndoable(householdId);
  const unlisted = match.missing.filter((m) => !isListed(m.ingredient.foodId));

  return (
    <div className="fixed inset-x-0 bottom-0 z-30 mx-auto flex max-w-xl flex-col gap-2 lg:max-w-3xl bg-gradient-to-t from-canvas from-70% to-transparent px-4 pt-6 pb-[max(28px,env(safe-area-inset-bottom))]">
      <button type="button" onClick={onCook} className="pressable action-primary">
        <Icon name="pot" size={22} />
        {t("recipes.detail.cook")}
      </button>
      {match.missing.length > 0 && (
        <button
          type="button"
          disabled={unlisted.length === 0}
          onClick={() =>
            undoable(
              unlisted.map((m) => shoppingAddCommand({ food_id: m.ingredient.foodId })),
              t("recipes.detail.added", { count: unlisted.length }),
            )
          }
          className="pressable flex min-h-[52px] items-center justify-center gap-2.5 rounded-2xl border-[1.5px] border-line bg-card text-base font-extrabold text-brand-ink disabled:text-ink-2"
        >
          <Icon name={unlisted.length === 0 ? "check" : "basket"} size={18} />
          {unlisted.length === 0 ? t("recipes.detail.allListed") : t("recipes.detail.addMissing")}
        </button>
      )}
    </div>
  );
}
