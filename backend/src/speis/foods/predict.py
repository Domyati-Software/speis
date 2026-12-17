from collections.abc import Sequence
from datetime import date, timedelta
from statistics import median_low
from typing import Literal

from msgspec import Struct

REMEMBERED_SHELF_LIVES = 5
FIXED_SHELF_LIFE_DAYS = range(1, 3651)


class Prediction(Struct):
    days: int
    source: Literal["fixed", "learned", "built_in"]
    learned_from: int
    """The household's typed dates for this food and place, also when a fixed value wins."""


def prediction(
    recent: Sequence[int], catalog_days: int | None, fixed: int | None = None
) -> Prediction | None:
    """The household's fixed days, else its median, else the catalog default, else None."""
    if fixed is not None:
        return Prediction(days=fixed, source="fixed", learned_from=len(recent))
    if recent:
        return Prediction(days=median_low(recent), source="learned", learned_from=len(recent))
    if catalog_days is None:
        return None
    return Prediction(days=catalog_days, source="built_in", learned_from=0)


def predicted_shelf_life(
    recent: Sequence[int], catalog_days: int | None, fixed: int | None = None
) -> int | None:
    predicted = prediction(recent, catalog_days, fixed)
    return None if predicted is None else predicted.days


def predict_expiry(
    today: date, recent: Sequence[int], catalog_days: int | None, fixed: int | None = None
) -> date | None:
    days = predicted_shelf_life(recent, catalog_days, fixed)
    return None if days is None else today + timedelta(days=days)


def remember_shelf_lives(recent: Sequence[int], days: Sequence[int]) -> list[int]:
    return [*recent, *days][-REMEMBERED_SHELF_LIVES:]


def remember_shelf_life(recent: Sequence[int], days: int) -> list[int]:
    return remember_shelf_lives(recent, [days])
