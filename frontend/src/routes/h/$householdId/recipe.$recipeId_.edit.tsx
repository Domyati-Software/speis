import { createFileRoute } from "@tanstack/react-router";
import { useRecipes } from "../../../data/queries";
import { RecipeForm } from "../../../recipes/RecipeForm";
import { SkeletonList } from "../../../ui/parts";

export const Route = createFileRoute("/h/$householdId/recipe/$recipeId_/edit")({
  component: EditRecipe,
});

function EditRecipe() {
  const { householdId, recipeId } = Route.useParams();
  const recipes = useRecipes(householdId).data;
  if (!recipes) {
    return (
      <div className="mx-auto max-w-xl px-4 pt-6">
        <SkeletonList count={4} />
      </div>
    );
  }
  const recipe = recipes.find((r) => r.id === recipeId) ?? null;
  return (
    <RecipeForm key={recipeId} householdId={householdId} recipeId={recipeId} recipe={recipe} />
  );
}
