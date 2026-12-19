"""Stock read and consume MCP tools."""

from datetime import date, datetime, timedelta
from typing import Annotated, Any
from uuid import UUID, uuid4

from msgspec import Meta, Struct
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import Food
from speis.domain import NormalizesVariant, Variant
from speis.foods.routes import SEARCH_LIMIT
from speis.mcp.context import (
    clean_opt_str,
    find_exact_food,
    fold_text,
    foods_by_id,
    is_exact_food_match,
    load_household_context,
    lot_dict,
)
from speis.mcp.registry import ToolInputError, ToolSpec, tool_result
from speis.notifications.digest import UNSURE_AFTER
from speis.stock.apply import MAX_UNITS, Lot, UseUp
from speis.stock.service import run_commands
from speis.stock.storage import load_lots, load_shopping


class ListExpiringSoonInput(Struct, forbid_unknown_fields=True, kw_only=True):
    days: Annotated[
        int,
        Meta(
            ge=0,
            le=365,
            description="Look ahead this many days from today (household local time).",
        ),
    ] = 7
    include_overdue: Annotated[
        bool,
        Meta(description="Include items whose expiry date has already passed."),
    ] = True


class SearchStockInput(Struct, forbid_unknown_fields=True, kw_only=True):
    query: Annotated[
        str,
        Meta(
            min_length=1,
            max_length=60,
            description="Food name or search term in German or English.",
        ),
    ]


class ConsumeItemInput(NormalizesVariant, Struct, forbid_unknown_fields=True, kw_only=True):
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
    location_id: (
        Annotated[
            UUID,
            Meta(description="Optional storage location UUID to narrow which lot to consume."),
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
    units: Annotated[
        int,
        Meta(ge=1, le=MAX_UNITS, description="Number of units eaten/used."),
    ] = 1


async def _list_expiring_soon(
    db: AsyncSession, household_id: UUID, _user_id: UUID, data: ListExpiringSoonInput
) -> dict[str, Any]:
    ctx = await load_household_context(db, household_id)
    lots = await load_lots(db, household_id)
    cutoff = ctx.today + timedelta(days=data.days)
    expiring = [
        lot
        for lot in lots
        if lot.expires_on is not None
        and lot.expires_on <= cutoff
        and (data.include_overdue or lot.expires_on >= ctx.today)
    ]
    foods = await foods_by_id(db, household_id, {lot.food_id for lot in expiring})
    expiring.sort(
        key=lambda lot: (
            lot.expires_on or date.max,
            lot.date_kind != "use_by",
            foods[lot.food_id].name_de if lot.food_id in foods else "",
        )
    )
    items = [
        lot_dict(lot, foods.get(lot.food_id), ctx.locations.get(lot.location_id), ctx.today)
        for lot in expiring
    ]
    return tool_result(
        {
            "household": ctx.household.name,
            "today": ctx.today.isoformat(),
            "days": data.days,
            "include_overdue": data.include_overdue,
            "count": len(items),
            "items": items,
        }
    )


async def _search_stock(
    db: AsyncSession, household_id: UUID, _user_id: UUID, data: SearchStockInput
) -> dict[str, Any]:
    query = clean_opt_str(data.query)
    if not query:
        raise ToolInputError("'query' is required")
    ctx = await load_household_context(db, household_id)
    _, candidates = await find_exact_food(db, household_id, query, limit=SEARCH_LIMIT)
    lots = await load_lots(db, household_id)
    shopping = await load_shopping(db, household_id)
    lots_by_food: dict[UUID, list[Lot]] = {}
    for lot in lots:
        lots_by_food.setdefault(lot.food_id, []).append(lot)
    shopping_food_ids = {
        entry.food_id
        for entry in shopping
        if entry.food_id is not None and entry.checked_at is None
    }

    rank_index = {food.id: idx for idx, food in enumerate(candidates)}
    ordered = sorted(
        candidates,
        key=lambda food: (
            0 if is_exact_food_match(food, query) else 2,
            0 if food.id in lots_by_food else 1,
            rank_index[food.id],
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
                lot.last_confirmed_at.astimezone(ctx.zone).date() for lot in food_lots
            )
            confirmed_on = latest_confirmed.isoformat()
            status = "unsure" if ctx.today - latest_confirmed > UNSURE_AFTER else "yes"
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
                    lot_dict(lot, food, ctx.locations.get(lot.location_id), ctx.today)
                    for lot in food_lots
                ],
            }
        )
    return tool_result(
        {
            "household": ctx.household.name,
            "query": query,
            "today": ctx.today.isoformat(),
            "count": len(matches),
            "matches": matches,
        }
    )


async def _consume_item(
    db: AsyncSession, household_id: UUID, user_id: UUID, data: ConsumeItemInput
) -> dict[str, Any]:
    query = clean_opt_str(data.query)
    if data.food_id is None and query is None:
        raise ToolInputError("Provide either 'food_id' or 'query'")

    ctx = await load_household_context(db, household_id)
    lots = await load_lots(db, household_id)

    target_food: Food | None = None
    if data.food_id is not None:
        target_food = (await foods_by_id(db, household_id, {data.food_id})).get(data.food_id)
        if target_food is None:
            return tool_result(
                {"error": "food_not_found", "food_id": str(data.food_id)}, is_error=True
            )
    else:
        assert query is not None
        _, ranked_foods = await find_exact_food(db, household_id, query, limit=SEARCH_LIMIT)
        in_stock_ids = {lot.food_id for lot in lots}
        rank_index = {food.id: idx for idx, food in enumerate(ranked_foods)}
        ordered = sorted(
            (food for food in ranked_foods if food.id in in_stock_ids),
            key=lambda food: (0 if is_exact_food_match(food, query) else 1, rank_index[food.id]),
        )
        if not ordered:
            return tool_result(
                {"error": "not_in_stock", "message": f"No matching stock found for '{query}'."},
                is_error=True,
            )
        target_food = ordered[0]

    candidates = [lot for lot in lots if lot.food_id == target_food.id]
    if data.location_id is not None:
        candidates = [lot for lot in candidates if lot.location_id == data.location_id]
    if data.expires_on is not None:
        candidates = [lot for lot in candidates if lot.expires_on == data.expires_on]
    if data.variant is not None:
        exact_var = [lot for lot in candidates if lot.variant == data.variant]
        candidates = exact_var or [
            lot
            for lot in candidates
            if lot.variant and fold_text(lot.variant) == fold_text(data.variant)
        ]

    if not candidates:
        return tool_result(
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
    command = UseUp(id=uuid4(), occurred_at=now, lot=lot.key, units=data.units)
    results = await run_commands(db, household_id, user_id, [command], source="mcp")
    result = results[0]
    if result.status == "rejected":
        return tool_result({"error": result.reason or "rejected"}, is_error=True)

    shopping_after = await load_shopping(db, household_id)
    on_shopping = any(
        entry.food_id == target_food.id and entry.checked_at is None for entry in shopping_after
    )
    location = ctx.locations.get(lot.location_id)
    consumed = min(lot.units, data.units)
    remaining = max(0, lot.units - data.units)
    return tool_result(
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


LIST_EXPIRING_SOON_SPEC = ToolSpec(
    name="list_expiring_soon",
    description=(
        "List items in this household's stock that are overdue or expiring within N days."
    ),
    input_type=ListExpiringSoonInput,
    handler=_list_expiring_soon,
    read_only=True,
)

SEARCH_STOCK_SPEC = ToolSpec(
    name="search_stock",
    description=(
        'Answer "Do we have X?" by searching Speis foods (German or English) and returning '
        "current stock lots, freshness status (yes, unsure, or no), and shopping list presence."
    ),
    input_type=SearchStockInput,
    handler=_search_stock,
    read_only=True,
)

CONSUME_ITEM_SPEC = ToolSpec(
    name="consume_item",
    description=(
        "Mark one or more units of a stocked item as eaten/used via Speis's event log "
        "(also updates rescued stats and auto-restocks the shopping list if below minimum). "
        "Provide `food_id` or `query`; when multiple lots exist, consumes the "
        "earliest-expiring matching lot first."
    ),
    input_type=ConsumeItemInput,
    handler=_consume_item,
)
