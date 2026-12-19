"""Household-scoped MCP tools backed directly by Speis's queries and event log."""

import json
import unicodedata
from collections.abc import Mapping, Sequence
from datetime import date, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.barcodes.rules import is_valid_barcode
from speis.db.models import Food, FoodCategory, FoodHabit, Household, Location
from speis.domain import VARIANT_LENGTH, DateKind, LocationKind, normalize_variant
from speis.foods.catalog import built_in_categories
from speis.foods.predict import resolve, shelf_life_layers
from speis.foods.product_names import brand_food
from speis.foods.routes import SEARCH_LIMIT, default_location, household_locations
from speis.foods.terms import search_foods
from speis.notifications.digest import UNSURE_AFTER
from speis.receipts.lines import receipt_text as normalize_receipt_text
from speis.stock.apply import MAX_UNIT_PRICE_CENTS, MAX_UNITS, Add, Lot, UseUp
from speis.stock.commands import (
    RECEIPT_TEXT_LENGTH,
    Command,
    CreateCategory,
    CreateFood,
    LinkBarcode,
    LinkReceiptText,
    ShoppingAdd,
    ShoppingRemove,
    ShoppingSetQuantity,
)
from speis.stock.routes import load_stock
from speis.stock.service import run_commands
from speis.stock.state import ShoppingEntry

MAX_BATCH_ADD = 300
DEFAULT_CATEGORY_KEY = "pantry"
DATE_KINDS = frozenset({"use_by", "best_before"})
LOCATION_KINDS = frozenset({"fridge", "freezer", "pantry", "other"})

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
        "name": "remove_from_shopping_list",
        "description": (
            "Remove bought or unneeded items from this household's shopping list (or lower their "
            "quantity) via the event log. After reading a receipt and calling `add_to_inventory`, "
            "inspect `remaining_shopping_list` and call this tool to remove any remaining bought "
            "items (such as non-food household items, free-text entries, or similar "
            "foods/variants)."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "items": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": MAX_BATCH_ADD,
                    "description": "Shopping list entries to remove or reduce.",
                    "items": {
                        "type": "object",
                        "properties": {
                            "id": {
                                "type": "string",
                                "format": "uuid",
                                "description": (
                                    "Exact shopping entry UUID from `list_shopping_list` or "
                                    "`add_to_inventory`'s `remaining_shopping_list` (preferred)."
                                ),
                            },
                            "food_id": {
                                "type": "string",
                                "format": "uuid",
                                "description": "Catalog food UUID if `id` is omitted.",
                            },
                            "item": {
                                "type": "string",
                                "minLength": 1,
                                "maxLength": 80,
                                "description": (
                                    "Free-text entry or food name to match on the shopping list "
                                    "if `id` and `food_id` are omitted."
                                ),
                            },
                            "variant": {
                                "type": "string",
                                "maxLength": VARIANT_LENGTH,
                                "description": "Optional variety to narrow a catalog food match.",
                            },
                            "quantity": {
                                "type": "integer",
                                "minimum": 1,
                                "maximum": MAX_UNITS,
                                "description": (
                                    "Number of packs bought. If omitted or >= the entry's "
                                    "quantity, removes the entry completely; otherwise lowers "
                                    "its remaining quantity."
                                ),
                            },
                        },
                        "additionalProperties": False,
                    },
                },
            },
            "required": ["items"],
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
    {
        "name": "add_to_inventory",
        "description": (
            "Add one or more grocery items to this household's inventory (fridge, freezer, or "
            "pantry) via Speis's event log. Designed for unpacking groceries, packages, or receipt "
            "photos parsed by your vision model: predicts missing expiry dates, automatically "
            "fulfils exact matching shopping-list items, teaches Speis Intelligence (shelf lives, "
            "prices, barcode links, and receipt-line links), and returns `shopping_list_removed` "
            "plus `remaining_shopping_list` so you can remove any remaining bought items "
            "(non-food items, free-text entries, or similar foods/variants) via "
            "`remove_from_shopping_list`."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "items": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": MAX_BATCH_ADD,
                    "description": "Items to add to inventory.",
                    "items": {
                        "type": "object",
                        "properties": {
                            "food_id": {
                                "type": "string",
                                "format": "uuid",
                                "description": (
                                    "Exact Speis food UUID from search_stock (preferred)."
                                ),
                            },
                            "query": {
                                "type": "string",
                                "minLength": 1,
                                "maxLength": 60,
                                "description": (
                                    "Food name in German or English if food_id is omitted. "
                                    "If no exact catalog match exists, returns candidate "
                                    "suggestions so you can pick the right food_id."
                                ),
                            },
                            "units": {
                                "type": "integer",
                                "minimum": 1,
                                "maximum": MAX_UNITS,
                                "default": 1,
                                "description": "Number of packs/containers (or pieces for eggs).",
                            },
                            "location_id": {
                                "type": "string",
                                "format": "uuid",
                                "description": "Optional exact storage location UUID.",
                            },
                            "location_kind": {
                                "type": "string",
                                "enum": ["fridge", "freezer", "pantry", "other"],
                                "description": (
                                    "Optional storage type; if omitted, uses the household's "
                                    "learned or default location for this food."
                                ),
                            },
                            "expires_on": {
                                "type": "string",
                                "format": "date",
                                "description": (
                                    "Printed expiry date (YYYY-MM-DD) read from the package. "
                                    "If omitted, Speis predicts it from shelf-life rules."
                                ),
                            },
                            "date_kind": {
                                "type": "string",
                                "enum": ["use_by", "best_before"],
                                "description": (
                                    "Optional date kind; defaults to household habit or catalog."
                                ),
                            },
                            "variant": {
                                "type": "string",
                                "maxLength": VARIANT_LENGTH,
                                "description": "Optional variety/flavor (e.g. '3,5 %', 'Schoko').",
                            },
                            "pack_size": {
                                "type": "integer",
                                "minimum": 1,
                                "maximum": MAX_UNITS,
                                "description": "Optional pieces per pack for piece-counted foods.",
                            },
                            "unit_price_cents": {
                                "type": "integer",
                                "minimum": 1,
                                "maximum": MAX_UNIT_PRICE_CENTS,
                                "description": (
                                    "Optional price per unit in cents from a receipt (teaches "
                                    "Speis household price tracking)."
                                ),
                            },
                            "barcode": {
                                "type": "string",
                                "maxLength": 32,
                                "description": (
                                    "Optional EAN/UPC barcode read from the package (teaches "
                                    "Speis Intelligence for future scans)."
                                ),
                            },
                            "receipt_text": {
                                "type": "string",
                                "maxLength": RECEIPT_TEXT_LENGTH,
                                "description": (
                                    "Optional raw printed receipt line (teaches Speis "
                                    "Intelligence for future receipts and eBons)."
                                ),
                            },
                            "store": {
                                "type": "string",
                                "maxLength": 20,
                                "description": (
                                    "Optional store key for receipt learning (e.g. 'rewe', "
                                    "'aldi', 'lidl', 'edeka', 'kaufland', 'dm')."
                                ),
                            },
                            "create_if_missing": {
                                "type": "boolean",
                                "default": False,
                                "description": (
                                    "If true and `query` has no exact catalog match, create a "
                                    "custom food for this household (and custom category if "
                                    "needed) and add it to inventory."
                                ),
                            },
                            "category": {
                                "type": "string",
                                "minLength": 1,
                                "maxLength": 60,
                                "description": (
                                    "Optional category key or name used when creating a custom "
                                    "food (e.g. 'dairy', 'pantry', 'Cheese', or a new custom "
                                    "category name). Defaults to 'pantry'."
                                ),
                            },
                        },
                        "additionalProperties": False,
                    },
                },
            },
            "required": ["items"],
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
        "name": "create_food",
        "description": (
            "Create a custom food (and, if needed, a new custom category) for this household via "
            "Speis's event log when an item does not exist in the built-in catalog."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "name": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 80,
                    "description": "Display name of the custom food.",
                },
                "category": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 60,
                    "description": (
                        "Built-in category key/name (e.g. 'dairy', 'pantry', 'snacks') or a "
                        "custom category name (created automatically if new). Defaults to 'pantry'."
                    ),
                },
                "location_kind": {
                    "type": "string",
                    "enum": ["fridge", "freezer", "pantry", "other"],
                    "default": "pantry",
                    "description": "Default storage location kind for this food.",
                },
                "date_kind": {
                    "type": "string",
                    "enum": ["use_by", "best_before"],
                    "default": "best_before",
                    "description": "Whether dates on this food are use-by or best-before.",
                },
            },
            "required": ["name"],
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


def _opt_int_arg(args: Mapping[str, Any], key: str, *, minimum: int, maximum: int) -> int | None:
    if key not in args or args[key] is None:
        return None
    return _int_arg(args, key, minimum, minimum=minimum, maximum=maximum)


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


async def _serialize_shopping_entries(
    db: AsyncSession, household_id: UUID, entries: Sequence[ShoppingEntry]
) -> list[dict[str, Any]]:
    foods = await _foods_by_id(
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


async def _list_shopping_list(
    db: AsyncSession, household_id: UUID, args: Mapping[str, Any]
) -> dict[str, Any]:
    include_checked = _bool_arg(args, "include_checked", True)
    household, _, _, _ = await _household_context(db, household_id)
    stock = await load_stock(db, household_id)
    entries = [entry for entry in stock.shopping if include_checked or entry.checked_at is None]
    items = await _serialize_shopping_entries(db, household_id, entries)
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


def _match_shopping_entry(
    entries: Sequence[ShoppingEntry],
    foods: Mapping[UUID, Food],
    *,
    entry_id: UUID | None,
    food_id: UUID | None,
    item: str | None,
    variant: str | None,
) -> ShoppingEntry | None:
    if entry_id is not None:
        return next((e for e in entries if e.id == entry_id), None)
    if food_id is not None:
        exact = next((e for e in entries if e.food_id == food_id and e.variant == variant), None)
        if exact is not None:
            return exact
        if variant is not None:
            generic = next((e for e in entries if e.food_id == food_id and e.variant is None), None)
            if generic is not None:
                return generic
        else:
            candidates = [e for e in entries if e.food_id == food_id]
            if len(candidates) == 1:
                return candidates[0]
        return None
    if item is not None:
        folded = _fold(item)
        text_match = next(
            (e for e in entries if e.text is not None and _fold(e.text) == folded), None
        )
        if text_match is not None:
            return text_match
        food_matches = [
            e
            for e in entries
            if e.food_id is not None
            and (food := foods.get(e.food_id)) is not None
            and _is_exact_food_match(food, item)
        ]
        if variant is not None:
            exact_var = next((e for e in food_matches if e.variant == variant), None)
            if exact_var is not None:
                return exact_var
            generic = next((e for e in food_matches if e.variant is None), None)
            if generic is not None:
                return generic
        else:
            generic = next((e for e in food_matches if e.variant is None), None)
            if generic is not None:
                return generic
            if len(food_matches) == 1:
                return food_matches[0]
    return None


async def _remove_from_shopping_list(
    db: AsyncSession, household_id: UUID, user_id: UUID, args: Mapping[str, Any]
) -> dict[str, Any]:
    raw_items = args.get("items")
    if not isinstance(raw_items, list) or not raw_items:
        raise ToolInputError("'items' must be a non-empty list")
    if len(raw_items) > MAX_BATCH_ADD:
        raise ToolInputError(f"'items' can contain at most {MAX_BATCH_ADD} entries")

    household, _, _, _ = await _household_context(db, household_id)
    stock = await load_stock(db, household_id)
    working: dict[UUID, ShoppingEntry] = {entry.id: entry for entry in stock.shopping}
    foods = await _foods_by_id(
        db,
        household_id,
        {entry.food_id for entry in stock.shopping if entry.food_id is not None},
    )

    now = datetime.now().astimezone()
    commands: list[Command] = []
    pending_results: list[tuple[int, dict[str, Any], int | None]] = []

    for idx, raw in enumerate(raw_items):
        if not isinstance(raw, Mapping):
            raise ToolInputError(f"items[{idx}] must be an object")
        entry_id = _opt_uuid_arg(raw, "id")
        food_id = _opt_uuid_arg(raw, "food_id")
        item = _opt_str_arg(raw, "item", max_length=80)
        variant = normalize_variant(_opt_str_arg(raw, "variant", max_length=VARIANT_LENGTH))
        quantity = _opt_int_arg(raw, "quantity", minimum=1, maximum=MAX_UNITS)
        if entry_id is None and food_id is None and item is None:
            raise ToolInputError(f"items[{idx}] must provide 'id', 'food_id', or 'item'")

        matched = _match_shopping_entry(
            list(working.values()),
            foods,
            entry_id=entry_id,
            food_id=food_id,
            item=item,
            variant=variant,
        )
        if matched is None:
            pending_results.append(
                (
                    idx,
                    {
                        "index": idx,
                        "status": "not_found",
                        "id": str(entry_id) if entry_id else None,
                        "food_id": str(food_id) if food_id else None,
                        "item": item,
                        "variant": variant,
                    },
                    None,
                )
            )
            continue

        food = foods.get(matched.food_id) if matched.food_id is not None else None
        remaining = matched.quantity - quantity if quantity is not None else 0
        cmd_idx = len(commands)
        if remaining > 0:
            cmd: Command = ShoppingSetQuantity(
                id=uuid4(),
                occurred_at=now,
                food_id=matched.food_id,
                variant=matched.variant,
                text=matched.text,
                quantity=remaining,
            )
            working[matched.id] = ShoppingEntry(
                id=matched.id,
                food_id=matched.food_id,
                variant=matched.variant,
                text=matched.text,
                quantity=remaining,
                auto=False,
                added_by=matched.added_by,
                added_at=matched.added_at,
                checked_at=matched.checked_at,
                checked_by=matched.checked_by,
                claimed_by=matched.claimed_by,
            )
            action = "reduced"
        else:
            cmd = ShoppingRemove(
                id=uuid4(),
                occurred_at=now,
                food_id=matched.food_id,
                variant=matched.variant,
                text=matched.text,
            )
            del working[matched.id]
            remaining = 0
            action = "removed"

        commands.append(cmd)
        pending_results.append(
            (
                idx,
                {
                    "index": idx,
                    "status": action,
                    "event_id": str(cmd.id),
                    "id": str(matched.id),
                    "food_id": str(matched.food_id) if matched.food_id else None,
                    "name_de": food.name_de if food else None,
                    "name_en": food.name_en if food else None,
                    "text": matched.text,
                    "variant": matched.variant,
                    "previous_quantity": matched.quantity,
                    "remaining_quantity": remaining,
                },
                cmd_idx,
            )
        )

    cmd_results = (
        await run_commands(db, household_id, user_id, commands, source="mcp") if commands else []
    )
    results_out: list[dict[str, Any]] = []
    removed_count = 0
    updated_count = 0
    for _, payload, cmd_idx in pending_results:
        if cmd_idx is not None:
            res = cmd_results[cmd_idx]
            if res.status == "rejected":
                payload = {
                    "index": payload["index"],
                    "status": "error",
                    "error": res.reason or "rejected",
                    "id": payload["id"],
                }
            elif payload["status"] == "removed":
                removed_count += 1
            elif payload["status"] == "reduced":
                updated_count += 1
        results_out.append(payload)

    after_stock = await load_stock(db, household_id)
    remaining_list = await _serialize_shopping_entries(db, household_id, after_stock.shopping)
    return _tool_result(
        {
            "household": household.name,
            "removed_count": removed_count,
            "updated_count": updated_count,
            "total_requested": len(raw_items),
            "results": results_out,
            "remaining_shopping_list": remaining_list,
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


async def _resolve_or_create_category(
    db: AsyncSession,
    household_id: UUID,
    user_id: UUID,
    raw_category: str | None,
    now: datetime,
) -> tuple[str, bool]:
    """Resolves a built-in or household category by key or name, creating a custom category if
    none matches. Returns `(category_key, created)`."""
    if not raw_category:
        return DEFAULT_CATEGORY_KEY, False
    cleaned = " ".join(raw_category.split())
    if not cleaned:
        return DEFAULT_CATEGORY_KEY, False

    folded = _fold(cleaned)
    for key, cat in built_in_categories().items():
        if _fold(key) == folded or _fold(cat.name.de) == folded or _fold(cat.name.en) == folded:
            return key, False

    existing = await db.scalar(
        select(FoodCategory).where(
            FoodCategory.household_id == household_id,
            (FoodCategory.key == cleaned) | (func.lower(FoodCategory.name) == cleaned.lower()),
        )
    )
    if existing is not None:
        return existing.key, False

    cat_id = uuid4()
    cmd = CreateCategory(id=cat_id, occurred_at=now, name=cleaned[:60])
    results = await run_commands(db, household_id, user_id, [cmd], source="mcp")
    if results[0].status == "rejected":
        raise ToolInputError(f"Could not create category '{cleaned}': {results[0].reason}")
    canonical = await db.scalar(
        select(FoodCategory.key).where(
            FoodCategory.household_id == household_id,
            func.lower(FoodCategory.name) == cmd.name.lower(),
        )
    )
    return canonical or str(cat_id), True


async def _create_custom_food(
    db: AsyncSession,
    household_id: UUID,
    user_id: UUID,
    *,
    name: str,
    category: str | None,
    location_kind: LocationKind,
    date_kind: DateKind,
    now: datetime,
) -> tuple[Food, str, bool]:
    """Creates a household custom food (and custom category if needed) via the event log."""
    category_key, created_category = await _resolve_or_create_category(
        db, household_id, user_id, category, now
    )
    food_id = uuid4()
    cmd = CreateFood(
        id=food_id,
        occurred_at=now,
        name=name[:80],
        category=category_key,
        location_kind=location_kind,
        date_kind=date_kind,
    )
    results = await run_commands(db, household_id, user_id, [cmd], source="mcp")
    if results[0].status == "rejected":
        raise ToolInputError(f"Could not create food '{name}': {results[0].reason}")
    food = await db.get(Food, food_id)
    assert food is not None
    return food, category_key, created_category


async def _create_food(
    db: AsyncSession, household_id: UUID, user_id: UUID, args: Mapping[str, Any]
) -> dict[str, Any]:
    name = _opt_str_arg(args, "name", max_length=80)
    if not name:
        raise ToolInputError("'name' is required")
    category = _opt_str_arg(args, "category", max_length=60)
    location_kind_raw = _opt_str_arg(args, "location_kind", max_length=20) or "pantry"
    if location_kind_raw not in LOCATION_KINDS:
        raise ToolInputError("'location_kind' is invalid")
    date_kind_raw = _opt_str_arg(args, "date_kind", max_length=20) or "best_before"
    if date_kind_raw not in DATE_KINDS:
        raise ToolInputError("'date_kind' must be 'use_by' or 'best_before'")

    now = datetime.now().astimezone()
    food, category_key, created_category = await _create_custom_food(
        db,
        household_id,
        user_id,
        name=name,
        category=category,
        location_kind=location_kind_raw,  # type: ignore[arg-type]
        date_kind=date_kind_raw,  # type: ignore[arg-type]
        now=now,
    )
    return _tool_result(
        {
            "status": "applied",
            "food_id": str(food.id),
            "name_de": food.name_de,
            "name_en": food.name_en,
            "category": category_key,
            "created_category": created_category,
            "location_kind": food.location_kind,
            "date_kind": food.date_kind,
        }
    )


async def _add_to_inventory(
    db: AsyncSession, household_id: UUID, user_id: UUID, args: Mapping[str, Any]
) -> dict[str, Any]:
    raw_items = args.get("items")
    if not isinstance(raw_items, list) or not raw_items:
        raise ToolInputError("'items' must be a non-empty list")
    if len(raw_items) > MAX_BATCH_ADD:
        raise ToolInputError(f"'items' can contain at most {MAX_BATCH_ADD} entries")

    household, _, today, locations_by_id = await _household_context(db, household_id)
    location_list = list(locations_by_id.values())
    if not location_list:
        return _tool_result({"error": "no_locations"}, is_error=True)

    shopping_before = (await load_stock(db, household_id)).shopping
    now = datetime.now().astimezone()
    results_out: list[dict[str, Any]] = []
    added_count = 0

    for idx, entry in enumerate(raw_items):
        if not isinstance(entry, Mapping):
            raise ToolInputError(f"items[{idx}] must be an object")

        food_id = _opt_uuid_arg(entry, "food_id")
        query = _opt_str_arg(entry, "query", max_length=60)
        if food_id is None and query is None:
            raise ToolInputError(f"items[{idx}] must provide 'food_id' or 'query'")

        units = _int_arg(entry, "units", 1, minimum=1, maximum=MAX_UNITS)
        location_id = _opt_uuid_arg(entry, "location_id")
        location_kind = _opt_str_arg(entry, "location_kind", max_length=20)
        if location_kind is not None and location_kind not in LOCATION_KINDS:
            raise ToolInputError(f"items[{idx}].location_kind is invalid")
        expires_on = _opt_date_arg(entry, "expires_on")
        date_kind_raw = _opt_str_arg(entry, "date_kind", max_length=20)
        if date_kind_raw is not None and date_kind_raw not in DATE_KINDS:
            raise ToolInputError(f"items[{idx}].date_kind must be 'use_by' or 'best_before'")
        variant = normalize_variant(_opt_str_arg(entry, "variant", max_length=VARIANT_LENGTH))
        item_pack_size = _opt_int_arg(entry, "pack_size", minimum=1, maximum=MAX_UNITS)
        unit_price_cents = _opt_int_arg(
            entry, "unit_price_cents", minimum=1, maximum=MAX_UNIT_PRICE_CENTS
        )
        raw_barcode = _opt_str_arg(entry, "barcode", max_length=32)
        raw_receipt = _opt_str_arg(entry, "receipt_text", max_length=RECEIPT_TEXT_LENGTH)
        store = _opt_str_arg(entry, "store", max_length=20)
        if store is not None:
            store = store.lower()
        create_if_missing = _bool_arg(entry, "create_if_missing", False)
        raw_category = _opt_str_arg(entry, "category", max_length=60)

        matched_food: Food | None = None
        created_food = False
        created_category = False
        if food_id is not None:
            matched_food = (await _foods_by_id(db, household_id, {food_id})).get(food_id)
            if matched_food is None:
                results_out.append(
                    {
                        "index": idx,
                        "status": "error",
                        "error": "food_not_found",
                        "food_id": str(food_id),
                    }
                )
                continue
        else:
            assert query is not None
            ranked = await search_foods(db, household_id, query, 5, preferred=brand_food(query))
            foods = await _foods_by_id(db, household_id, set(ranked))
            for candidate_id in ranked:
                candidate = foods.get(candidate_id)
                if candidate is not None and _is_exact_food_match(candidate, query):
                    matched_food = candidate
                    break
            if matched_food is None and create_if_missing:
                inferred_loc: LocationKind = (
                    location_kind  # type: ignore[assignment]
                    if location_kind is not None
                    else (
                        locations_by_id[location_id].kind
                        if location_id is not None and location_id in locations_by_id
                        else "pantry"
                    )
                )
                inferred_dk: DateKind = (
                    date_kind_raw  # type: ignore[assignment]
                    if date_kind_raw is not None
                    else "best_before"
                )
                matched_food, _, created_category = await _create_custom_food(
                    db,
                    household_id,
                    user_id,
                    name=query,
                    category=raw_category,
                    location_kind=inferred_loc,
                    date_kind=inferred_dk,
                    now=now,
                )
                created_food = True
            elif matched_food is None:
                suggestions = [
                    {
                        "food_id": str(foods[cid].id),
                        "name_de": foods[cid].name_de,
                        "name_en": foods[cid].name_en,
                        "variants": foods[cid].variants,
                    }
                    for cid in ranked
                    if cid in foods
                ]
                results_out.append(
                    {
                        "index": idx,
                        "status": "needs_match",
                        "error": "no_exact_match",
                        "query": query,
                        "suggestions": suggestions,
                    }
                )
                continue

        habit = await db.get(FoodHabit, (household_id, matched_food.id))

        chosen_location: Location | None = None
        if location_id is not None:
            chosen_location = locations_by_id.get(location_id)
            if chosen_location is None:
                results_out.append(
                    {
                        "index": idx,
                        "status": "error",
                        "error": "location_not_found",
                        "location_id": str(location_id),
                    }
                )
                continue
        elif location_kind is not None:
            kind_typed: LocationKind = location_kind  # type: ignore[assignment]
            chosen_location = next((loc for loc in location_list if loc.kind == kind_typed), None)
        if chosen_location is None:
            default_id = default_location(matched_food, habit, location_list)
            chosen_location = locations_by_id.get(default_id) if default_id else location_list[0]
        assert chosen_location is not None

        estimated = False
        if expires_on is None:
            prediction = resolve(shelf_life_layers(matched_food, habit, chosen_location))
            if prediction is not None:
                expires_on = today + timedelta(days=prediction.days)
                estimated = True

        date_kind: DateKind = (
            date_kind_raw  # type: ignore[assignment]
            if date_kind_raw is not None
            else (
                habit.date_kind
                if habit is not None and habit.date_kind is not None
                else matched_food.date_kind
            )
        )

        clean_barcode = (
            raw_barcode if raw_barcode is not None and is_valid_barcode(raw_barcode) else None
        )
        clean_receipt = normalize_receipt_text(raw_receipt) if raw_receipt is not None else None
        if clean_receipt == "":
            clean_receipt = None

        add_cmd = Add(
            id=uuid4(),
            occurred_at=now,
            food_id=matched_food.id,
            location_id=chosen_location.id,
            expires_on=expires_on,
            date_kind=date_kind,
            units=units,
            estimated=estimated,
            variant=variant,
            pack_size=item_pack_size,
            barcode=clean_barcode,
            receipt_text=clean_receipt,
            unit_price_cents=unit_price_cents,
        )
        commands: list[Command] = [add_cmd]
        if clean_barcode is not None:
            commands.append(
                LinkBarcode(
                    id=uuid4(),
                    occurred_at=now,
                    barcode=clean_barcode,
                    food_id=matched_food.id,
                    variant=variant,
                    pack_size=item_pack_size,
                    picked=True,
                )
            )
        if clean_receipt is not None:
            commands.append(
                LinkReceiptText(
                    id=uuid4(),
                    occurred_at=now,
                    text=clean_receipt,
                    food_id=matched_food.id,
                    variant=variant,
                    picked=True,
                    store=store,
                    name=raw_receipt,
                )
            )

        cmd_results = await run_commands(db, household_id, user_id, commands, source="mcp")
        add_result = cmd_results[0]
        if add_result.status == "rejected":
            results_out.append(
                {
                    "index": idx,
                    "status": "error",
                    "error": add_result.reason or "rejected",
                    "food_id": str(matched_food.id),
                }
            )
            continue

        added_count += 1
        results_out.append(
            {
                "index": idx,
                "status": add_result.status,
                "event_id": str(add_cmd.id),
                "food_id": str(matched_food.id),
                "name_de": matched_food.name_de,
                "name_en": matched_food.name_en,
                "variant": variant,
                "location_id": str(chosen_location.id),
                "location_name": chosen_location.name,
                "units": units,
                "expires_on": expires_on.isoformat() if expires_on else None,
                "estimated": estimated,
                "date_kind": date_kind,
                "learned_barcode": clean_barcode is not None,
                "learned_receipt_line": clean_receipt is not None,
                "learned_price": unit_price_cents is not None,
                "created_food": created_food,
                "created_category": created_category,
            }
        )

    shopping_after = (await load_stock(db, household_id)).shopping
    after_by_key = {(e.food_id, e.text, e.variant): e for e in shopping_after}
    before_food_ids = {e.food_id for e in shopping_before if e.food_id is not None}
    before_foods = await _foods_by_id(db, household_id, before_food_ids)
    shopping_list_removed: list[dict[str, Any]] = []
    for entry in shopping_before:
        after_entry = after_by_key.get((entry.food_id, entry.text, entry.variant))
        if after_entry is None or after_entry.quantity < entry.quantity:
            food = before_foods.get(entry.food_id) if entry.food_id is not None else None
            shopping_list_removed.append(
                {
                    "id": str(entry.id),
                    "food_id": str(entry.food_id) if entry.food_id is not None else None,
                    "name_de": food.name_de if food else None,
                    "name_en": food.name_en if food else None,
                    "variant": entry.variant,
                    "text": entry.text,
                    "previous_quantity": entry.quantity,
                    "remaining_quantity": after_entry.quantity if after_entry else 0,
                    "removed": after_entry is None,
                }
            )
    remaining_shopping_list = await _serialize_shopping_entries(db, household_id, shopping_after)

    return _tool_result(
        {
            "household": household.name,
            "today": today.isoformat(),
            "added_count": added_count,
            "total_requested": len(raw_items),
            "results": results_out,
            "shopping_list_removed": shopping_list_removed,
            "remaining_shopping_list": remaining_shopping_list,
        },
        is_error=added_count == 0,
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
            case "remove_from_shopping_list":
                return await _remove_from_shopping_list(db, household_id, user_id, arguments)
            case "consume_item":
                return await _consume_item(db, household_id, user_id, arguments)
            case "add_to_inventory":
                return await _add_to_inventory(db, household_id, user_id, arguments)
            case "create_food":
                return await _create_food(db, household_id, user_id, arguments)
            case _:
                raise UnknownToolError(name)
    except ToolInputError as err:
        return _tool_result({"error": "invalid_arguments", "message": str(err)}, is_error=True)
