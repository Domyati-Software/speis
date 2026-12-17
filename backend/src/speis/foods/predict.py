from collections.abc import Sequence
from statistics import median_low
from typing import Literal

from msgspec import Struct

from speis.db.models import Food, FoodHabit, Location
from speis.foods.catalog import catalog_shelf_life

REMEMBERED_SHELF_LIVES = 5


class Learned(Struct):
    days: int
    """The median of the household's last typed dates."""
    count: int


class ShelfLifeLayers(Struct):
    """What sets how long a food keeps in one place, from each source. `resolve` picks one."""

    fixed: int | None
    learned: Learned | None
    built_in: int | None
    """The catalog's days for the food, else for its category."""


class Prediction(Struct):
    days: int
    source: Literal["fixed", "learned", "built_in"]


def shelf_life_layers(food: Food, habit: FoodHabit | None, location: Location) -> ShelfLifeLayers:
    place = str(location.id)
    recent = habit.recent_shelf_lives.get(place, []) if habit else []
    return ShelfLifeLayers(
        fixed=habit.fixed_shelf_lives.get(place) if habit else None,
        learned=Learned(days=median_low(recent), count=len(recent)) if recent else None,
        built_in=catalog_shelf_life(food.shelf_life_days, food.category, location.kind),
    )


def resolve(layers: ShelfLifeLayers) -> Prediction | None:
    """The household's fixed days, else its learned days, else the catalog's, else None."""
    if layers.fixed is not None:
        return Prediction(days=layers.fixed, source="fixed")
    if layers.learned is not None:
        return Prediction(days=layers.learned.days, source="learned")
    if layers.built_in is not None:
        return Prediction(days=layers.built_in, source="built_in")
    return None


def remember_shelf_lives(recent: Sequence[int], days: Sequence[int]) -> list[int]:
    return [*recent, *days][-REMEMBERED_SHELF_LIVES:]
