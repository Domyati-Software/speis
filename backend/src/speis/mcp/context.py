"""Shared household context, food lookup, and response serializers for MCP tools."""

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime
from typing import Annotated, Any
from uuid import UUID
from zoneinfo import ZoneInfo

from msgspec import Meta, Struct
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import Food, FoodCategory, FoodHabit, Household, Location
from speis.domain import NormalizesVariant, Variant
from speis.foods.catalog import RETIRED_CATEGORIES, built_in_categories
from speis.foods.product_names import brand_food
from speis.foods.product_text import fold
from speis.foods.routes import SEARCH_LIMIT, household_foods, household_locations
from speis.foods.terms import search_foods
from speis.stock.apply import Lot
from speis.stock.commands import Command, CommandResult
from speis.stock.service import run_commands
from speis.stock.state import ShoppingEntry

MAX_BATCH_ADD = 300
DEFAULT_CATEGORY_KEY = "baking"


class FoodLotTargetInput(NormalizesVariant, Struct, forbid_unknown_fields=True, kw_only=True):
    """Shared food + optional lot-narrowing fields for stock mutation tools."""

    food_id: Annotated[UUID, Meta(description="Exact Speis food UUID.")] | None = None
    query: (
        Annotated[
            str,
            Meta(
                min_length=1,
                max_length=60,
                description="Food name to look up in stock if food_id is omitted.",
            ),
        ]
        | None
    ) = None
    expires_on: (
        Annotated[
            date,
            Meta(description="Optional expiry date (YYYY-MM-DD) to target a specific lot."),
        ]
        | None
    ) = None
    variant: (
        Annotated[Variant, Meta(description="Optional variety to target a specific lot.")] | None
    ) = None


class LotSelectorInput(FoodLotTargetInput, forbid_unknown_fields=True, kw_only=True):
    """Shared lot selector including optional storage `location_id`."""

    location_id: (
        Annotated[UUID, Meta(description="Optional storage location UUID to narrow the lot.")]
        | None
    ) = None


async def run_atomic_commands(
    db: AsyncSession,
    household_id: UUID,
    user_id: UUID,
    commands: Sequence[Command],
) -> tuple[list[CommandResult], dict[str, Any] | None]:
    """Runs commands in a nested savepoint and rolls all of them back if any is rejected."""
    savepoint = await db.begin_nested()
    results = await run_commands(db, household_id, user_id, list(commands), source="mcp")
    rejected = next((r for r in results if r.status == "rejected"), None)
    if rejected is not None:
        await savepoint.rollback()
        return results, {"error": rejected.reason or "rejected"}
    await savepoint.commit()
    return results, None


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


def resolve_location(
    locations: dict[UUID, Location],
    *,
    location_id: UUID | None = None,
    location_name: str | None = None,
) -> tuple[Location | None, dict[str, Any] | None]:
    """Resolves a household location by UUID and/or case-insensitive name."""
    cleaned_name = clean_opt_str(location_name)
    if location_id is None and cleaned_name is None:
        return None, None

    ordered = sorted(locations.values(), key=lambda loc: loc.sort_order)
    available = [{"id": str(loc.id), "name": loc.name, "kind": loc.kind} for loc in ordered]

    if location_id is not None:
        by_id = locations.get(location_id)
        if by_id is None:
            return None, {
                "error": "location_not_found",
                "location_id": str(location_id),
                "available_locations": available,
            }
        if cleaned_name is not None and fold_text(by_id.name) != fold_text(cleaned_name):
            return None, {
                "error": "location_not_found",
                "location_id": str(location_id),
                "location_name": cleaned_name,
                "message": "location_id and location_name refer to different locations",
                "available_locations": available,
            }
        return by_id, None

    assert cleaned_name is not None
    folded = fold_text(cleaned_name)
    match = next((loc for loc in ordered if fold_text(loc.name) == folded), None)
    if match is None:
        return None, {
            "error": "location_not_found",
            "location_name": cleaned_name,
            "available_locations": available,
        }
    return match, None


async def resolve_category(
    db: AsyncSession, household_id: UUID, raw_category: str
) -> tuple[str | None, dict[str, Any] | None]:
    """Resolves a category filter against built-in and household custom categories."""
    cleaned = clean_opt_str(raw_category)
    if cleaned is None:
        return None, None

    folded = fold_text(cleaned)
    if (retired := RETIRED_CATEGORIES.get(folded)) is not None:
        return retired, None
    builtins = built_in_categories()
    for key, cat in builtins.items():
        if folded in (fold_text(key), fold_text(cat.name.de), fold_text(cat.name.en)):
            return key, None

    custom_cats = list(
        await db.scalars(select(FoodCategory).where(FoodCategory.household_id == household_id))
    )
    for cat in custom_cats:
        if cleaned == cat.key or fold_text(cat.key) == folded or fold_text(cat.name) == folded:
            return cat.key, None

    available: list[dict[str, str]] = [
        {"key": key, "name_de": cat.name.de, "name_en": cat.name.en}
        for key, cat in builtins.items()
    ]
    available.extend({"key": cat.key, "name": cat.name} for cat in custom_cats)
    return None, {
        "error": "category_not_found",
        "category": cleaned,
        "available_categories": available,
    }


def select_lot(
    lots: Sequence[Lot],
    food_id: UUID,
    *,
    location_id: UUID | None,
    expires_on: date | None,
    variant: str | None,
) -> Lot | None:
    candidates = [lot for lot in lots if lot.food_id == food_id and lot.units > 0]
    if location_id is not None:
        candidates = [lot for lot in candidates if lot.location_id == location_id]
    if expires_on is not None:
        candidates = [lot for lot in candidates if lot.expires_on == expires_on]
    if variant is not None:
        exact_var = [lot for lot in candidates if lot.variant == variant]
        candidates = exact_var or [
            lot
            for lot in candidates
            if lot.variant and fold_text(lot.variant) == fold_text(variant)
        ]
    return candidates[0] if candidates else None


def missing_stock_payload(
    *,
    error: str,
    food: Food | None,
    query: str | None = None,
) -> dict[str, Any]:
    label = food.name_en if food is not None else (query or "this item")
    payload: dict[str, Any] = {
        "error": error,
        "counted_by": "piece" if (food is not None and food.pack_size is not None) else "pack",
        "message": (
            f"'{label}' is not in Speis inventory. Ask the user if they want to add it to Speis "
            "and how full it is ('full', 'half', or 'low')."
        ),
    }
    if query is not None:
        payload["query"] = query
    if food is not None:
        payload["food_id"] = str(food.id)
        payload["name_de"] = food.name_de
        payload["name_en"] = food.name_en
    return payload


async def resolve_stocked_food(
    db: AsyncSession,
    household_id: UUID,
    lots: Sequence[Lot],
    food_id: UUID | None,
    query: str | None,
) -> tuple[Food | None, dict[str, Any] | None]:
    if food_id is not None:
        target = (await foods_by_id(db, household_id, {food_id})).get(food_id)
        if target is None:
            return None, {"error": "food_not_found", "food_id": str(food_id)}
        return target, None
    assert query is not None
    exact, ranked_foods = await find_exact_food(db, household_id, query, limit=SEARCH_LIMIT)
    in_stock_ids = {lot.food_id for lot in lots if lot.units > 0}
    rank_index = {food.id: idx for idx, food in enumerate(ranked_foods)}
    ordered = sorted(
        (food for food in ranked_foods if food.id in in_stock_ids),
        key=lambda food: (0 if is_exact_food_match(food, query) else 1, rank_index[food.id]),
    )
    if not ordered:
        return None, missing_stock_payload(error="not_in_stock", food=exact, query=query)
    return ordered[0], None


async def resolve_target_lot(
    db: AsyncSession,
    household_id: UUID,
    lots: Sequence[Lot],
    *,
    food_id: UUID | None,
    query: str | None,
    location_id: UUID | None = None,
    expires_on: date | None = None,
    variant: str | None = None,
) -> tuple[Food | None, Lot | None, dict[str, Any] | None]:
    """Resolves a stocked food and selects the matching active lot."""
    target_food, err = await resolve_stocked_food(db, household_id, lots, food_id, query)
    if err is not None or target_food is None:
        return None, None, err or {"error": "not_in_stock"}
    lot = select_lot(
        lots,
        target_food.id,
        location_id=location_id,
        expires_on=expires_on,
        variant=variant,
    )
    if lot is None:
        return (
            None,
            None,
            missing_stock_payload(error="lot_not_found", food=target_food, query=query),
        )
    return target_food, lot, None


async def resolve_food_ref(
    db: AsyncSession,
    household_id: UUID,
    food_id: UUID | None,
    query: str | None,
    *,
    limit: int = 5,
    include_variants: bool = True,
    preloaded: Mapping[UUID, Food] | None = None,
) -> tuple[Food | None, dict[str, Any] | None]:
    """Resolves a catalog or custom food by UUID or exact name match."""
    if food_id is not None:
        food = (
            preloaded.get(food_id)
            if preloaded is not None
            else (await foods_by_id(db, household_id, {food_id})).get(food_id)
        )
        if food is None:
            return None, {"error": "food_not_found", "food_id": str(food_id)}
        return food, None
    assert query is not None
    exact, candidates = await find_exact_food(db, household_id, query, limit=limit)
    if exact is None:
        suggestions = [
            {
                "food_id": str(cand.id),
                "name_de": cand.name_de,
                "name_en": cand.name_en,
                **({"variants": cand.variants} if include_variants else {}),
            }
            for cand in candidates
        ]
        return None, {
            "status": "needs_match",
            "error": "no_exact_match",
            "query": query,
            "suggestions": suggestions,
        }
    return exact, None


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
