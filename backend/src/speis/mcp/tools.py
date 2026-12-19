"""Household-scoped MCP tools backed directly by Speis's queries and event log."""

import json
import unicodedata
from collections.abc import Mapping
from datetime import date, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import Food, Household, Location
from speis.domain import VARIANT_LENGTH, normalize_variant
from speis.foods.product_names import brand_food
from speis.foods.routes import SEARCH_LIMIT, household_locations
from speis.foods.terms import search_foods
from speis.notifications.digest import UNSURE_AFTER
from speis.stock.apply import MAX_UNITS, Lot, UseUp
from speis.stock.commands import ShoppingAdd
from speis.stock.routes import load_stock
from speis.stock.service import run_commands

TOOLS: list[dict[str, Any]] = [
    {
        "name": "list_expiring_soon",
        "description": (
            "List items in this household's stock that are overdue or expiring within N days."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "days": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 365,
                    "default": 7,
                    "description": "Look ahead this many days from today (household local time).",
                },
                "include_overdue": {
                    "type": "boolean",
                    "default": True,
                    "description": "Include items whose expiry date has already passed.",
                },
            },
            "additionalProperties": False,
        },
        "annotations": {
            "readOnlyHint": True,
            "destructiveHint": False,
            "idempotentHint": True,
            "openWorldHint": False,
        },
    },
    {
        "name": "search_stock",
        "description": (
            'Answer "Do we have X?" by searching Speis foods (German or English) and returning '
            "current stock lots, freshness status (yes, unsure, or no), and shopping list presence."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 60,
                    "description": "Food name or search term in German or English.",
                },
            },
            "required": ["query"],
            "additionalProperties": False,
        },
        "annotations": {
            "readOnlyHint": True,
            "destructiveHint": False,
            "idempotentHint": True,
            "openWorldHint": False,
        },
    },
    {
        "name": "list_shopping_list",
        "description": "List items currently on this household's shopping list.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "include_checked": {
                    "type": "boolean",
                    "default": True,
                    "description": "Include items already checked off in the basket.",
                },
            },
            "additionalProperties": False,
        },
        "annotations": {
            "readOnlyHint": True,
            "destructiveHint": False,
            "idempotentHint": True,
            "openWorldHint": False,
        },
    },
    {
        "name": "add_to_shopping_list",
        "description": (
            "Add a food or free-text item to this household's shopping list via the event log. "
            "Provide either `item` (name) or `food_id`."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "item": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 80,
                    "description": "Food name or free-text item (e.g. 'oats', 'Haferflocken').",
                },
                "food_id": {
                    "type": "string",
                    "format": "uuid",
                    "description": "Exact Speis food UUID from search_stock or list_expiring_soon.",
                },
                "variant": {
                    "type": "string",
                    "maxLength": VARIANT_LENGTH,
                    "description": "Optional variety or flavor (e.g. '3,5 %', 'Schoko').",
                },
                "quantity": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": MAX_UNITS,
                    "default": 1,
                    "description": "Number of packs/units to add.",
                },
            },
            "additionalProperties": False,
        },
        "annotations": {
            "readOnlyHint": False,
            "destructiveHint": False,
            "idempotentHint": False,
            "openWorldHint": False,
        },
    },
    {
        "name": "consume_item",
        "description": (
            "Mark one or more units of a stocked item as eaten/used via Speis's event log "
            "(also updates rescued stats and auto-restocks the shopping list if below minimum). "
            "Provide `food_id` or `query`; when multiple lots exist, consumes the "
            "earliest-expiring matching lot first."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "food_id": {
                    "type": "string",
                    "format": "uuid",
                    "description": "Exact Speis food UUID.",
                },
                "query": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 60,
                    "description": "Food name to look up in stock if food_id is omitted.",
                },
                "location_id": {
                    "type": "string",
                    "format": "uuid",
                    "description": "Optional storage location UUID to narrow which lot to consume.",
                },
                "expires_on": {
                    "type": "string",
                    "format": "date",
                    "description": "Optional expiry date (YYYY-MM-DD) to target a specific lot.",
                },
                "variant": {
                    "type": "string",
                    "maxLength": VARIANT_LENGTH,
                    "description": "Optional variety to target a specific lot.",
                },
                "units": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": MAX_UNITS,
                    "default": 1,
                    "description": "Number of units eaten/used.",
                },
            },
            "additionalProperties": False,
        },
        "annotations": {
            "readOnlyHint": False,
            "destructiveHint": False,
            "idempotentHint": False,
            "openWorldHint": False,
        },
    },
]

TOOL_NAMES = frozenset(tool["name"] for tool in TOOLS)


class UnknownToolError(Exception):
    pass


class ToolInputError(Exception):
    pass


def _tool_result(payload: dict[str, Any], *, is_error: bool = False) -> dict[str, Any]:
    return {
        "content": [{"type": "text", "text": json.dumps(payload, ensure_ascii=False)}],
        "structuredContent": payload,
        "isError": is_error,
    }


def _fold(value: str) -> str:
    decomposed = unicodedata.normalize("NFKD", value.strip().casefold())
    return "".join(ch for ch in decomposed if not unicodedata.combining(ch))


def _is_exact_food_match(food: Food, query: str) -> bool:
    folded = _fold(query)
    if not folded:
        return False
    candidates = [food.name_de, food.name_en, food.short_de, food.short_en, *food.aliases]
    return any(_fold(name) == folded for name in candidates)


def _int_arg(args: Mapping[str, Any], key: str, default: int, *, minimum: int, maximum: int) -> int:
    raw = args.get(key, default)
    if isinstance(raw, bool) or not isinstance(raw, int):
        raise ToolInputError(f"'{key}' must be an integer")
    if raw < minimum or raw > maximum:
        raise ToolInputError(f"'{key}' must be between {minimum} and {maximum}")
    return raw


def _bool_arg(args: Mapping[str, Any], key: str, default: bool) -> bool:
    raw = args.get(key, default)
    if not isinstance(raw, bool):
        raise ToolInputError(f"'{key}' must be a boolean")
    return raw


def _opt_str_arg(args: Mapping[str, Any], key: str, *, max_length: int) -> str | None:
    raw = args.get(key)
    if raw is None:
        return None
    if not isinstance(raw, str):
        raise ToolInputError(f"'{key}' must be a string")
    cleaned = raw.strip()
    if not cleaned:
        return None
    if len(cleaned) > max_length:
        raise ToolInputError(f"'{key}' must be at most {max_length} characters")
    return cleaned


def _opt_uuid_arg(args: Mapping[str, Any], key: str) -> UUID | None:
    raw = args.get(key)
    if raw is None:
        return None
    if not isinstance(raw, str):
        raise ToolInputError(f"'{key}' must be a UUID string")
    try:
        return UUID(raw.strip())
    except ValueError as exc:
        raise ToolInputError(f"'{key}' must be a valid UUID") from exc


def _opt_date_arg(args: Mapping[str, Any], key: str) -> date | None:
    raw = args.get(key)
    if raw is None:
        return None
    if not isinstance(raw, str):
        raise ToolInputError(f"'{key}' must be an ISO date string (YYYY-MM-DD)")
    try:
        return date.fromisoformat(raw.strip())
    except ValueError as exc:
        raise ToolInputError(f"'{key}' must be a valid ISO date (YYYY-MM-DD)") from exc


async def _household_context(
    db: AsyncSession, household_id: UUID
) -> tuple[Household, ZoneInfo, date, dict[UUID, Location]]:
    household = await db.get(Household, household_id)
    assert household is not None
    zone = ZoneInfo(household.timezone)
    today = datetime.now(zone).date()
    locations = {loc.id: loc for loc in await household_locations(db, household_id)}
    return household, zone, today, locations


async def _foods_by_id(
    db: AsyncSession, household_id: UUID, food_ids: set[UUID]
) -> dict[UUID, Food]:
    if not food_ids:
        return {}
    rows = await db.scalars(
        select(Food).where(Food.visible_to(household_id), Food.id.in_(food_ids))
    )
    return {food.id: food for food in rows}


def _lot_dict(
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


async def _list_expiring_soon(
    db: AsyncSession, household_id: UUID, args: Mapping[str, Any]
) -> dict[str, Any]:
    days = _int_arg(args, "days", 7, minimum=0, maximum=365)
    include_overdue = _bool_arg(args, "include_overdue", True)
    household, _, today, locations = await _household_context(db, household_id)
    stock = await load_stock(db, household_id)
    cutoff = today + timedelta(days=days)
    expiring = [
        lot
        for lot in stock.lots
        if lot.expires_on is not None
        and lot.expires_on <= cutoff
        and (include_overdue or lot.expires_on >= today)
    ]
    foods = await _foods_by_id(db, household_id, {lot.food_id for lot in expiring})
    expiring.sort(
        key=lambda lot: (
            lot.expires_on or date.max,
            lot.date_kind != "use_by",
            foods[lot.food_id].name_de if lot.food_id in foods else "",
        )
    )
    items = [
        _lot_dict(lot, foods.get(lot.food_id), locations.get(lot.location_id), today)
        for lot in expiring
    ]
    return _tool_result(
        {
            "household": household.name,
            "today": today.isoformat(),
            "days": days,
            "include_overdue": include_overdue,
            "count": len(items),
            "items": items,
        }
    )


async def _search_stock(
    db: AsyncSession, household_id: UUID, args: Mapping[str, Any]
) -> dict[str, Any]:
    query = _opt_str_arg(args, "query", max_length=60)
    if not query:
        raise ToolInputError("'query' is required")
    household, zone, today, locations = await _household_context(db, household_id)
    ranked = await search_foods(db, household_id, query, SEARCH_LIMIT, preferred=brand_food(query))
    stock = await load_stock(db, household_id)
    foods = await _foods_by_id(db, household_id, set(ranked))
    lots_by_food: dict[UUID, list[Lot]] = {}
    for lot in stock.lots:
        lots_by_food.setdefault(lot.food_id, []).append(lot)
    shopping_food_ids = {
        entry.food_id
        for entry in stock.shopping
        if entry.food_id is not None and entry.checked_at is None
    }

    ordered = sorted(
        (foods[food_id] for food_id in ranked if food_id in foods),
        key=lambda food: (
            0 if _is_exact_food_match(food, query) else 2,
            0 if food.id in lots_by_food else 1,
            ranked.index(food.id),
        ),
    )

    matches: list[dict[str, Any]] = []
    for food in ordered:
        food_lots = lots_by_food.get(food.id, [])
        if not food_lots:
            status = "no"
            confirmed_on = None
        else:
            latest_confirmed = max(
                lot.last_confirmed_at.astimezone(zone).date() for lot in food_lots
            )
            confirmed_on = latest_confirmed.isoformat()
            status = "unsure" if today - latest_confirmed > UNSURE_AFTER else "yes"
        matches.append(
            {
                "food_id": str(food.id),
                "name_de": food.name_de,
                "name_en": food.name_en,
                "status": status,
                "total_units": sum(lot.units for lot in food_lots),
                "last_confirmed_on": confirmed_on,
                "on_shopping_list": food.id in shopping_food_ids,
                "lots": [
                    _lot_dict(lot, food, locations.get(lot.location_id), today) for lot in food_lots
                ],
            }
        )
    return _tool_result(
        {
            "household": household.name,
            "query": query,
            "today": today.isoformat(),
            "count": len(matches),
            "matches": matches,
        }
    )


async def _list_shopping_list(
    db: AsyncSession, household_id: UUID, args: Mapping[str, Any]
) -> dict[str, Any]:
    include_checked = _bool_arg(args, "include_checked", True)
    household, _, _, _ = await _household_context(db, household_id)
    stock = await load_stock(db, household_id)
    entries = [entry for entry in stock.shopping if include_checked or entry.checked_at is None]
    foods = await _foods_by_id(
        db, household_id, {entry.food_id for entry in entries if entry.food_id is not None}
    )
    items = []
    for entry in entries:
        food = foods.get(entry.food_id) if entry.food_id is not None else None
        items.append(
            {
                "id": str(entry.id),
                "food_id": str(entry.food_id) if entry.food_id is not None else None,
                "name_de": food.name_de if food else None,
                "name_en": food.name_en if food else None,
                "variant": entry.variant,
                "text": entry.text,
                "quantity": entry.quantity,
                "auto": entry.auto,
                "checked": entry.checked_at is not None,
                "checked_at": entry.checked_at.isoformat() if entry.checked_at else None,
            }
        )
    return _tool_result(
        {
            "household": household.name,
            "count": len(items),
            "items": items,
        }
    )


async def _add_to_shopping_list(
    db: AsyncSession, household_id: UUID, user_id: UUID, args: Mapping[str, Any]
) -> dict[str, Any]:
    food_id = _opt_uuid_arg(args, "food_id")
    item = _opt_str_arg(args, "item", max_length=80)
    variant = normalize_variant(_opt_str_arg(args, "variant", max_length=VARIANT_LENGTH))
    quantity = _int_arg(args, "quantity", 1, minimum=1, maximum=MAX_UNITS)
    if food_id is None and item is None:
        raise ToolInputError("Provide either 'item' or 'food_id'")

    matched_food: Food | None = None
    text_entry: str | None = None

    if food_id is not None:
        matched_food = (await _foods_by_id(db, household_id, {food_id})).get(food_id)
        if matched_food is None:
            return _tool_result({"error": "food_not_found", "food_id": str(food_id)}, is_error=True)
    else:
        assert item is not None
        ranked = await search_foods(db, household_id, item, 5, preferred=brand_food(item))
        foods = await _foods_by_id(db, household_id, set(ranked))
        for candidate_id in ranked:
            candidate = foods.get(candidate_id)
            if candidate is not None and _is_exact_food_match(candidate, item):
                matched_food = candidate
                break
        if matched_food is None:
            text_entry = f"{item} ({variant})"[:80] if variant else item
            variant = None

    now = datetime.now().astimezone()
    command = ShoppingAdd(
        id=uuid4(),
        occurred_at=now,
        food_id=matched_food.id if matched_food else None,
        variant=variant,
        text=text_entry,
        quantity=quantity,
    )
    results = await run_commands(db, household_id, user_id, [command], source="mcp")
    result = results[0]
    if result.status == "rejected":
        return _tool_result({"error": result.reason or "rejected"}, is_error=True)
    return _tool_result(
        {
            "status": result.status,
            "event_id": str(command.id),
            "food_id": str(matched_food.id) if matched_food else None,
            "name_de": matched_food.name_de if matched_food else None,
            "name_en": matched_food.name_en if matched_food else None,
            "text": text_entry,
            "variant": variant,
            "quantity_added": quantity,
        }
    )


async def _consume_item(
    db: AsyncSession, household_id: UUID, user_id: UUID, args: Mapping[str, Any]
) -> dict[str, Any]:
    food_id = _opt_uuid_arg(args, "food_id")
    query = _opt_str_arg(args, "query", max_length=60)
    location_id = _opt_uuid_arg(args, "location_id")
    expires_on = _opt_date_arg(args, "expires_on")
    variant = normalize_variant(_opt_str_arg(args, "variant", max_length=VARIANT_LENGTH))
    units = _int_arg(args, "units", 1, minimum=1, maximum=MAX_UNITS)

    if food_id is None and query is None:
        raise ToolInputError("Provide either 'food_id' or 'query'")

    _, _, _, locations = await _household_context(db, household_id)
    stock = await load_stock(db, household_id)

    target_food: Food | None = None
    if food_id is not None:
        target_food = (await _foods_by_id(db, household_id, {food_id})).get(food_id)
        if target_food is None:
            return _tool_result({"error": "food_not_found", "food_id": str(food_id)}, is_error=True)
    else:
        assert query is not None
        ranked = await search_foods(
            db, household_id, query, SEARCH_LIMIT, preferred=brand_food(query)
        )
        foods = await _foods_by_id(db, household_id, set(ranked))
        in_stock_ids = {lot.food_id for lot in stock.lots}
        ordered = sorted(
            (foods[fid] for fid in ranked if fid in foods and fid in in_stock_ids),
            key=lambda food: (0 if _is_exact_food_match(food, query) else 1, ranked.index(food.id)),
        )
        if not ordered:
            return _tool_result(
                {"error": "not_in_stock", "message": f"No matching stock found for '{query}'."},
                is_error=True,
            )
        target_food = ordered[0]

    candidates = [lot for lot in stock.lots if lot.food_id == target_food.id]
    if location_id is not None:
        candidates = [lot for lot in candidates if lot.location_id == location_id]
    if expires_on is not None:
        candidates = [lot for lot in candidates if lot.expires_on == expires_on]
    if variant is not None:
        exact_var = [lot for lot in candidates if lot.variant == variant]
        candidates = exact_var or [
            lot for lot in candidates if lot.variant and _fold(lot.variant) == _fold(variant)
        ]

    if not candidates:
        return _tool_result(
            {
                "error": "lot_not_found",
                "food_id": str(target_food.id),
                "name_de": target_food.name_de,
                "name_en": target_food.name_en,
            },
            is_error=True,
        )

    lot = candidates[0]
    now = datetime.now().astimezone()
    command = UseUp(id=uuid4(), occurred_at=now, lot=lot.key, units=units)
    results = await run_commands(db, household_id, user_id, [command], source="mcp")
    result = results[0]
    if result.status == "rejected":
        return _tool_result({"error": result.reason or "rejected"}, is_error=True)

    updated = await load_stock(db, household_id)
    on_shopping = any(
        entry.food_id == target_food.id and entry.checked_at is None for entry in updated.shopping
    )
    location = locations.get(lot.location_id)
    consumed = min(lot.units, units)
    remaining = max(0, lot.units - units)
    return _tool_result(
        {
            "status": result.status,
            "event_id": str(command.id),
            "food_id": str(target_food.id),
            "name_de": target_food.name_de,
            "name_en": target_food.name_en,
            "variant": lot.variant,
            "location_id": str(lot.location_id),
            "location_name": location.name if location else None,
            "expires_on": lot.expires_on.isoformat() if lot.expires_on else None,
            "consumed_units": consumed,
            "remaining_units": remaining,
            "on_shopping_list": on_shopping,
        }
    )


async def call_tool(
    db: AsyncSession,
    household_id: UUID,
    user_id: UUID,
    name: str,
    arguments: Mapping[str, Any],
) -> dict[str, Any]:
    if name not in TOOL_NAMES:
        raise UnknownToolError(name)
    try:
        match name:
            case "list_expiring_soon":
                return await _list_expiring_soon(db, household_id, arguments)
            case "search_stock":
                return await _search_stock(db, household_id, arguments)
            case "list_shopping_list":
                return await _list_shopping_list(db, household_id, arguments)
            case "add_to_shopping_list":
                return await _add_to_shopping_list(db, household_id, user_id, arguments)
            case "consume_item":
                return await _consume_item(db, household_id, user_id, arguments)
            case _:
                raise UnknownToolError(name)
    except ToolInputError as err:
        return _tool_result({"error": "invalid_arguments", "message": str(err)}, is_error=True)
