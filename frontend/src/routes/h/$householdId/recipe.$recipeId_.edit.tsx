import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useRecipes } from "../../../data/queries";
import { RecipeForm } from "../../../recipes/RecipeForm";
import { Back } from "../../../ui/Page";
import { SkeletonList } from "../../../ui/parts";

export const Route = createFileRoute("/h/$householdId/recipe/$recipeId_/edit")({
  component: EditRecipe,
});

function EditRecipe() {
  const { t } = useTranslation();
  const { householdId, recipeId } = Route.useParams();
  const recipes = useRecipes(householdId).data;
  if (!recipes) {
    return (
      <div className="mx-auto max-w-(--frame-task) px-4 pt-6">
        <SkeletonList count={4} />
      </div>
    );
  }
  const recipe = recipes.find((r) => r.id === recipeId);
  if (!recipe) {
    return (
      <div className="mx-auto max-w-(--frame-task) px-4 pt-6">
        <Back householdId={householdId} to="/h/$householdId/recipes" />
        <p role="status" className="mt-6 text-center font-semibold text-ink-2">
          {t("recipes.detail.gone")}
        </p>
      </div>
    );
  }
  return (
    <RecipeForm key={recipeId} householdId={householdId} recipeId={recipeId} recipe={recipe} />
  );
}
