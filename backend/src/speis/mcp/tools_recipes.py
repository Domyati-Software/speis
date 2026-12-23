"""Household recipe MCP tools."""

from datetime import datetime
from typing import Annotated, Any
from uuid import UUID, uuid4

from msgspec import Meta, Struct
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import Recipe
from speis.domain import FoodName
from speis.mcp.context import (
    clean_opt_str,
    fold_text,
    foods_by_id,
    resolve_food_ref,
    run_atomic_commands,
)
from speis.mcp.registry import ToolInputError, ToolSpec, tool_result
from speis.recipes.commands import Amount, DeleteRecipe, Ingredient, SaveRecipe, Servings, Steps
from speis.recipes.routes import load_recipes
from speis.stock.storage import load_lots


class ListRecipesInput(Struct, forbid_unknown_fields=True, kw_only=True):
    pass


class RecipeIngredientInput(Struct, forbid_unknown_fields=True, kw_only=True):
    food_id: Annotated[UUID, Meta(description="Exact Speis food UUID (preferred).")] | None = None
    query: (
        Annotated[
            str,
            Meta(
                min_length=1,
                max_length=60,
                description="Food name in German or English if food_id is omitted.",
            ),
        ]
        | None
    ) = None
    amount: Annotated[
        Amount,
        Meta(description="Human-readable amount (e.g. '500 g', '2', '1 EL')."),
    ] = ""
    staple: Annotated[
        bool,
        Meta(description="True for pantry staples (like salt) that count as always on hand."),
    ] = False


class SaveRecipeInput(Struct, forbid_unknown_fields=True, kw_only=True):
    recipe_id: (
        Annotated[
            UUID,
            Meta(description="Existing recipe UUID to update; omit to create a new recipe."),
        ]
        | None
    ) = None
    name: Annotated[FoodName, Meta(description="Recipe title.")]
    servings: Annotated[Servings, Meta(description="Number of servings (1-99).")] = 2
    steps: Annotated[Steps, Meta(description="Preparation instructions (optional).")] = ""
    ingredients: Annotated[
        list[RecipeIngredientInput],
        Meta(max_length=60, description="Ordered list of ingredients (each food once)."),
    ]


class DeleteRecipeInput(Struct, forbid_unknown_fields=True, kw_only=True):
    recipe_id: Annotated[UUID, Meta(description="UUID of the recipe to delete.")] | None = None
    name: (
        Annotated[
            FoodName,
            Meta(description="Exact recipe name (case-insensitive) if recipe_id is omitted."),
        ]
        | None
    ) = None


async def _list_recipes(
    db: AsyncSession, household_id: UUID, _user_id: UUID, _data: ListRecipesInput
) -> dict[str, Any]:
    recipes = await load_recipes(db, household_id)
    lots = await load_lots(db, household_id)
    in_stock_ids = {lot.food_id for lot in lots if lot.units > 0}
    food_ids = {ing.food_id for recipe in recipes for ing in recipe.ingredients}
    foods = await foods_by_id(db, household_id, food_ids)

    items = [
        {
            "id": str(recipe.id),
            "name": recipe.name,
            "servings": recipe.servings,
            "steps": recipe.steps,
            "updated_at": recipe.updated_at.isoformat(),
            "ingredients": [
                {
                    "food_id": str(ing.food_id),
                    "name_de": foods[ing.food_id].name_de if ing.food_id in foods else None,
                    "name_en": foods[ing.food_id].name_en if ing.food_id in foods else None,
                    "amount": ing.amount,
                    "staple": ing.staple,
                    "in_stock": ing.staple or ing.food_id in in_stock_ids,
                }
                for ing in recipe.ingredients
            ],
        }
        for recipe in recipes
    ]
    return tool_result(
        {
            "count": len(items),
            "recipes": items,
        }
    )


async def _has_recipe(db: AsyncSession, household_id: UUID, recipe_id: UUID) -> bool:
    return await db.get(Recipe, {"household_id": household_id, "id": recipe_id}) is not None


def _recipe_not_found(recipe_id: UUID) -> dict[str, Any]:
    return tool_result({"error": "recipe_not_found", "recipe_id": str(recipe_id)}, is_error=True)


async def _save_recipe(
    db: AsyncSession, household_id: UUID, user_id: UUID, data: SaveRecipeInput
) -> dict[str, Any]:
    name = clean_opt_str(data.name)
    if not name:
        raise ToolInputError("'name' is required")

    for idx, ing in enumerate(data.ingredients):
        if ing.food_id is None and clean_opt_str(ing.query) is None:
            raise ToolInputError(f"ingredients[{idx}] must provide 'food_id' or 'query'")

    if data.recipe_id is not None and not await _has_recipe(db, household_id, data.recipe_id):
        return _recipe_not_found(data.recipe_id)

    explicit_ids = {ing.food_id for ing in data.ingredients if ing.food_id is not None}
    known_foods = await foods_by_id(db, household_id, explicit_ids)

    resolved: list[Ingredient] = []
    seen_foods: set[UUID] = set()
    for idx, ing in enumerate(data.ingredients):
        food, err = await resolve_food_ref(
            db,
            household_id,
            ing.food_id,
            clean_opt_str(ing.query),
            include_variants=False,
            preloaded=known_foods,
        )
        if err is not None or food is None:
            return tool_result(
                {"index": idx, **(err or {"error": "food_not_found"})}, is_error=True
            )
        if food.id in seen_foods:
            continue
        seen_foods.add(food.id)
        resolved.append(Ingredient(food_id=food.id, amount=ing.amount, staple=ing.staple))

    recipe_id = data.recipe_id or uuid4()
    now = datetime.now().astimezone()
    cmd = SaveRecipe(
        id=uuid4(),
        occurred_at=now,
        recipe_id=recipe_id,
        name=name,
        servings=data.servings,
        steps=data.steps,
        ingredients=resolved,
    )
    results, cmd_err = await run_atomic_commands(db, household_id, user_id, [cmd])
    if cmd_err is not None:
        return tool_result(cmd_err, is_error=True)
    result = results[0]
    return tool_result(
        {
            "status": result.status,
            "event_id": str(cmd.id),
            "recipe_id": str(recipe_id),
            "name": name,
            "servings": data.servings,
            "ingredient_count": len(resolved),
        }
    )


async def _delete_recipe(
    db: AsyncSession, household_id: UUID, user_id: UUID, data: DeleteRecipeInput
) -> dict[str, Any]:
    name = clean_opt_str(data.name)
    if data.recipe_id is None and name is None:
        raise ToolInputError("Provide either 'recipe_id' or 'name'")

    recipe_id = data.recipe_id
    if recipe_id is None:
        assert name is not None
        folded = fold_text(name)
        recipes = await load_recipes(db, household_id)
        match = next((r for r in recipes if fold_text(r.name) == folded), None)
        if match is None:
            return tool_result(
                {"error": "recipe_not_found", "name": name},
                is_error=True,
            )
        recipe_id = match.id
    elif not await _has_recipe(db, household_id, recipe_id):
        return _recipe_not_found(recipe_id)

    now = datetime.now().astimezone()
    cmd = DeleteRecipe(id=uuid4(), occurred_at=now, recipe_id=recipe_id)
    results, cmd_err = await run_atomic_commands(db, household_id, user_id, [cmd])
    if cmd_err is not None:
        return tool_result(cmd_err, is_error=True)
    result = results[0]
    return tool_result(
        {
            "status": result.status,
            "event_id": str(cmd.id),
            "recipe_id": str(recipe_id),
        }
    )


LIST_RECIPES_SPEC = ToolSpec(
    name="list_recipes",
    description=(
        "List all saved recipes for the household with servings, steps, and ingredients "
        "(including whether each ingredient is currently in stock)."
    ),
    input_type=ListRecipesInput,
    handler=_list_recipes,
    read_only=True,
    rows="recipes",
)

SAVE_RECIPE_SPEC = ToolSpec(
    name="save_recipe",
    description=(
        "Create a new household recipe or replace an existing one (when `recipe_id` is given) "
        "via Speis's event log."
    ),
    input_type=SaveRecipeInput,
    handler=_save_recipe,
)

DELETE_RECIPE_SPEC = ToolSpec(
    name="delete_recipe",
    description="Delete a saved household recipe by `recipe_id` or exact `name`.",
    input_type=DeleteRecipeInput,
    handler=_delete_recipe,
)
