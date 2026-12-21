"""Shared household context, food lookup, and response serializers for MCP tools."""

import re
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, datetime
from typing import Any
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import Food, FoodHabit, Household, Location
from speis.foods.product_names import brand_food
from speis.foods.product_text import fold
from speis.foods.routes import household_foods, household_locations
from speis.foods.terms import search_foods
from speis.stock.apply import Lot
from speis.stock.state import ShoppingEntry

MAX_BATCH_ADD = 300
DEFAULT_CATEGORY_KEY = "pantry"


@dataclass(frozen=True)
class HouseholdContext:
    household: Household
    zone: ZoneInfo
    today: date
    locations: dict[UUID, Location]


def fold_text(value: str) -> str:
    return fold(value.strip())


def clean_opt_str(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = value.strip()
    return cleaned or None


_COMPACT_SEP = re.compile(r"[\s-]+")


def is_exact_food_match(food: Food, query: str) -> bool:
    folded = fold_text(query)
    if not folded:
        return False
    candidates = (food.name_de, food.name_en, food.short_de, food.short_en, *food.aliases)
    if any(fold_text(name) == folded for name in candidates):
        return True
    compact = _COMPACT_SEP.sub("", folded)
    return len(compact) >= 4 and any(
        _COMPACT_SEP.sub("", fold_text(name)) == compact for name in candidates
    )


async def load_household_context(db: AsyncSession, household_id: UUID) -> HouseholdContext:
    household = await db.get_one(Household, household_id)
    zone = ZoneInfo(household.timezone)
    today = datetime.now(zone).date()
    locations = {loc.id: loc for loc in await household_locations(db, household_id)}
    return HouseholdContext(household=household, zone=zone, today=today, locations=locations)


async def foods_by_id(
    db: AsyncSession, household_id: UUID, food_ids: set[UUID]
) -> dict[UUID, Food]:
    if not food_ids:
        return {}
    rows = await db.scalars(
        select(Food).where(Food.visible_to(household_id), Food.id.in_(food_ids))
    )
    return {food.id: food for food in rows}


async def foods_with_habits_by_id(
    db: AsyncSession, household_id: UUID, food_ids: set[UUID]
) -> dict[UUID, tuple[Food, FoodHabit | None]]:
    if not food_ids:
        return {}
    rows = await household_foods(db, household_id, only=list(food_ids))
    return {food.id: (food, habit) for food, habit in rows}


async def find_exact_food(
    db: AsyncSession, household_id: UUID, query: str, *, limit: int = 5
) -> tuple[Food | None, list[Food]]:
    """Searches foods for `query` and returns `(exact_match_or_none, ordered_candidates)`."""
    ranked = await search_foods(db, household_id, query, limit, preferred=brand_food(query))
    foods = await foods_by_id(db, household_id, set(ranked))
    ordered = [foods[fid] for fid in ranked if fid in foods]
    exact = next((food for food in ordered if is_exact_food_match(food, query)), None)
    return exact, ordered


def lot_dict(
    lot: Lot,
    food: Food | None,
    location: Location | None,
    today: date,
) -> dict[str, Any]:
    days_until = (lot.expires_on - today).days if lot.expires_on is not None else None
    return {
        "food_id": str(lot.food_id),
        "name_de": food.name_de if food else None,
        "name_en": food.name_en if food else None,
        "variant": lot.variant,
        "location_id": str(lot.location_id),
        "location_name": location.name if location else None,
        "location_kind": location.kind if location else None,
        "units": lot.units,
        "level": lot.level,
        "expires_on": lot.expires_on.isoformat() if lot.expires_on else None,
        "days_until_expiry": days_until,
        "overdue": days_until is not None and days_until < 0,
        "date_kind": lot.date_kind,
        "opened_on": lot.opened_on.isoformat() if lot.opened_on else None,
        "estimated": lot.estimated,
    }


async def serialize_shopping_entries(
    db: AsyncSession, household_id: UUID, entries: Sequence[ShoppingEntry]
) -> list[dict[str, Any]]:
    foods = await foods_by_id(
        db, household_id, {entry.food_id for entry in entries if entry.food_id is not None}
    )
    return [
        {
            "id": str(entry.id),
            "food_id": str(entry.food_id) if entry.food_id is not None else None,
            "name_de": foods[entry.food_id].name_de
            if entry.food_id is not None and entry.food_id in foods
            else None,
            "name_en": foods[entry.food_id].name_en
            if entry.food_id is not None and entry.food_id in foods
            else None,
            "variant": entry.variant,
            "text": entry.text,
            "quantity": entry.quantity,
            "auto": entry.auto,
            "checked": entry.checked_at is not None,
            "checked_at": entry.checked_at.isoformat() if entry.checked_at else None,
        }
        for entry in entries
    ]
