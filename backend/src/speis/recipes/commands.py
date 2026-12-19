from datetime import datetime
from typing import Annotated
from uuid import UUID

from msgspec import Meta, Struct

from speis.domain import FoodName

Amount = Annotated[str, Meta(max_length=40)]
Steps = Annotated[str, Meta(max_length=4000)]
Servings = Annotated[int, Meta(ge=1, le=99)]


class Ingredient(Struct, kw_only=True):
    """A food the recipe needs. `amount` is what the cook reads, such as "500 g" or "2"; a plain
    number counts units when cooking. A staple ingredient, such as salt, counts as at home."""

    food_id: UUID
    amount: Amount = ""
    staple: bool = False


class SaveRecipe(Struct, tag="save_recipe", kw_only=True):
    """Creates the recipe `recipe_id`, or replaces all of it. Each food appears once."""

    id: UUID
    occurred_at: datetime
    recipe_id: UUID
    name: FoodName
    servings: Servings
    steps: Steps = ""
    ingredients: Annotated[list[Ingredient], Meta(max_length=60)]


class DeleteRecipe(Struct, tag="delete_recipe", kw_only=True):
    """Deletes a recipe. A recipe that is already gone stays gone. Saving it again restores it."""

    id: UUID
    occurred_at: datetime
    recipe_id: UUID
