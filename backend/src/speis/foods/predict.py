from collections.abc import Sequence
from datetime import date, timedelta
from statistics import median_low

from msgspec import Struct

REMEMBERED_SHELF_LIVES = 5


class Prediction(Struct):
    days: int
    learned_from: int
    """The household's typed dates behind `days`; 0 when it is the built-in default."""


def prediction(recent: Sequence[int], catalog_days: int | None) -> Prediction | None:
    """The household's median for this food and location, else the catalog default, else None."""
    if recent:
        return Prediction(days=median_low(recent), learned_from=len(recent))
    return None if catalog_days is None else Prediction(days=catalog_days, learned_from=0)


def predicted_shelf_life(recent: Sequence[int], catalog_days: int | None) -> int | None:
    predicted = prediction(recent, catalog_days)
    return None if predicted is None else predicted.days


def predict_expiry(today: date, recent: Sequence[int], catalog_days: int | None) -> date | None:
    days = predicted_shelf_life(recent, catalog_days)
    return None if days is None else today + timedelta(days=days)


def remember_shelf_lives(recent: Sequence[int], days: Sequence[int]) -> list[int]:
    return [*recent, *days][-REMEMBERED_SHELF_LIVES:]


def remember_shelf_life(recent: Sequence[int], days: int) -> list[int]:
    return remember_shelf_lives(recent, [days])
