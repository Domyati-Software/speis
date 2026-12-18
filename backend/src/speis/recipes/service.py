from uuid import UUID

from sqlalchemy import delete, insert, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import Food, Recipe, RecipeIngredient
from speis.recipes.commands import DeleteRecipe, SaveRecipe
from speis.stock.commands import Rejected


async def save_recipe(db: AsyncSession, household_id: UUID, command: SaveRecipe) -> None:
    name = command.name.strip()
    food_ids = [ingredient.food_id for ingredient in command.ingredients]
    if not name or len(set(food_ids)) != len(food_ids):
        raise Rejected("invalid_entry")
    if food_ids:
        visible = await db.scalars(
            select(Food.id)
            .where(Food.id.in_(food_ids), Food.visible_to(household_id))
            .with_for_update(read=True, key_share=True)
        )
        if len(visible.all()) != len(food_ids):
            raise Rejected("food_not_found")
    values = {
        "name": name,
        "servings": command.servings,
        "steps": command.steps.strip(),
        "updated_at": command.occurred_at,
    }
    await db.execute(
        pg_insert(Recipe)
        .values(
            id=command.recipe_id,
            household_id=household_id,
            created_at=command.occurred_at,
            **values,
        )
        .on_conflict_do_update(index_elements=[Recipe.household_id, Recipe.id], set_=values)
    )
    await db.execute(
        delete(RecipeIngredient).where(
            RecipeIngredient.household_id == household_id,
            RecipeIngredient.recipe_id == command.recipe_id,
        )
    )
    if command.ingredients:
        await db.execute(
            insert(RecipeIngredient),
            [
                {
                    "household_id": household_id,
                    "recipe_id": command.recipe_id,
                    "position": position,
                    "food_id": ingredient.food_id,
                    "amount": ingredient.amount.strip(),
                    "staple": ingredient.staple,
                }
                for position, ingredient in enumerate(command.ingredients)
            ],
        )


async def delete_recipe(db: AsyncSession, household_id: UUID, command: DeleteRecipe) -> None:
    await db.execute(
        delete(Recipe).where(Recipe.id == command.recipe_id, Recipe.household_id == household_id)
    )
