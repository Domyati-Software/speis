from datetime import datetime
from uuid import UUID

from litestar import Controller, get
from litestar.di import NamedDependency
from litestar.params import FromPath
from msgspec import Struct
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import Recipe, RecipeIngredient
from speis.recipes.commands import Ingredient


class RecipeOut(Struct):
    id: UUID
    name: str
    servings: int
    steps: str
    ingredients: list[Ingredient]
    updated_at: datetime


async def load_recipes(db: AsyncSession, household_id: UUID) -> list[RecipeOut]:
    """Every recipe of the household, by name, with its ingredients in their order."""
    recipes = list(
        await db.scalars(
            select(Recipe)
            .where(Recipe.household_id == household_id)
            .order_by(func.lower(Recipe.name), Recipe.id)
        )
    )
    rows = await db.scalars(
        select(RecipeIngredient)
        .where(
            RecipeIngredient.household_id == household_id,
            RecipeIngredient.recipe_id.in_([recipe.id for recipe in recipes]),
        )
        .order_by(RecipeIngredient.recipe_id, RecipeIngredient.position)
    )
    ingredients: dict[UUID, list[Ingredient]] = {}
    for row in rows:
        ingredients.setdefault(row.recipe_id, []).append(
            Ingredient(food_id=row.food_id, amount=row.amount, staple=row.staple)
        )
    return [
        RecipeOut(
            id=recipe.id,
            name=recipe.name,
            servings=recipe.servings,
            steps=recipe.steps,
            ingredients=ingredients.get(recipe.id, []),
            updated_at=recipe.updated_at,
        )
        for recipe in recipes
    ]


class RecipesController(Controller):
    path = "/recipes"

    @get("")
    async def recipes(
        self, household_id: FromPath[UUID], db_session: NamedDependency[AsyncSession]
    ) -> list[RecipeOut]:
        """Every recipe of the household, by name, with its ingredients in their order."""
        return await load_recipes(db_session, household_id)
