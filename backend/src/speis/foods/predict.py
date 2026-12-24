from collections.abc import Sequence
from datetime import date
from itertools import pairwise
from statistics import median, median_low
from typing import Literal

from msgspec import Struct

from speis.db.models import Food, FoodHabit, Location
from speis.foods.catalog import built_in_categories, catalog_shelf_life

REMEMBERED_SHELF_LIVES = 5
REMEMBERED_ADD_DAYS = 9
MIN_CADENCE_GAPS = 3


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


def opened_days(food: Food, habit: FoodHabit | None) -> int | None:
    """How long the food keeps once opened: the lower median of the dates the household typed
    for opened lots, else the food's own days, else, for a custom food, its category's. With
    None, opening keeps the package date. A catalog food without days has none on purpose:
    butter and eggs sit in a category where milk keeps three days."""
    if habit and habit.recent_opened_days:
        return median_low(habit.recent_opened_days)
    if food.opened_days is not None or food.key is not None:
        return food.opened_days
    category = built_in_categories().get(food.category)
    return category.opened_days if category else None


def remember_shelf_lives(recent: Sequence[int], days: Sequence[int]) -> list[int]:
    return [*recent, *days][-REMEMBERED_SHELF_LIVES:]


def remember_add_days(recent: Sequence[str], added: Sequence[str] = ()) -> list[str]:
    """Distinct sorted ISO calendar add dates, capped at the last REMEMBERED_ADD_DAYS."""
    valid: set[date] = set()
    for raw in (*recent, *added):
        try:
            valid.add(date.fromisoformat(raw))
        except ValueError:
            continue
    return [day.isoformat() for day in sorted(valid)[-REMEMBERED_ADD_DAYS:]]


def cadence_days(recent_add_days: Sequence[str]) -> int | None:
    """Median gap in days between distinct add dates once at least 3 gaps (4 days) exist."""
    parsed: set[date] = set()
    for raw in recent_add_days:
        try:
            parsed.add(date.fromisoformat(raw))
        except ValueError:
            continue
    ordered = sorted(parsed)
    gaps = [(b - a).days for a, b in pairwise(ordered)]
    if len(gaps) < MIN_CADENCE_GAPS:
        return None
    return max(1, round(median(gaps)))
