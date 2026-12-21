"""Stock read and consume MCP tools."""

from datetime import date, datetime, timedelta
from typing import Annotated, Any
from uuid import UUID, uuid4

from msgspec import Meta, Struct
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import Food, FoodHabit, pack_size
from speis.domain import Level, NormalizesVariant, Variant
from speis.foods.routes import SEARCH_LIMIT
from speis.households.service import lock_household
from speis.mcp.context import (
    MAX_BATCH_ADD,
    clean_opt_str,
    find_exact_food,
    fold_text,
    foods_by_id,
    foods_with_habits_by_id,
    is_exact_food_match,
    load_household_context,
    lot_dict,
)
from speis.mcp.registry import ToolInputError, ToolSpec, tool_result
from speis.notifications.digest import UNSURE_AFTER
from speis.stock.apply import MAX_UNITS, Lot, SetLevel, UseUp
from speis.stock.commands import Command, SetMinQuantity
from speis.stock.service import run_commands
from speis.stock.shopping import counted_units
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
    units: (
        Annotated[
            int,
            Meta(
                ge=1,
                le=MAX_UNITS,
                description="Number of whole units eaten/used (defaults to 1 if level is omitted).",
            ),
        ]
        | None
    ) = None
    level: (
        Annotated[
            Level,
            Meta(
                description=(
                    "Optional remaining fill level ('half', 'low', or 'full') for a partially-used "
                    "container instead of removing it. Setting 'low' triggers auto-restock if "
                    "below minimum."
                )
            ),
        ]
        | None
    ) = None


class ReduceInventoryInput(Struct, forbid_unknown_fields=True, kw_only=True):
    items: Annotated[
        list[ConsumeItemInput],
        Meta(
            min_length=1,
            max_length=MAX_BATCH_ADD,
            description=(
                "Ingredients to book out from inventory. Use `units` to remove finished items "
                "or `level` ('half' / 'low') to lower partially-used containers."
            ),
        ),
    ]


class SetMinQuantityInput(Struct, forbid_unknown_fields=True, kw_only=True):
    food_id: (
        Annotated[UUID, Meta(description="Exact Speis food UUID from search_stock (preferred).")]
        | None
    ) = None
    query: (
        Annotated[
            str,
            Meta(
                min_length=1,
                max_length=60,
                description="Food name in German or English if food_id is omitted.",
            ),
        ]
        | None
    ) = None
    min_quantity: Annotated[
        int,
        Meta(
            ge=0,
            le=MAX_UNITS,
            description=(
                "Minimum units/pieces to keep at home (0 disables automatic restocking; >= 1 "
                "immediately auto-adds any shortfall to the shopping list)."
            ),
        ),
    ]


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
    habits = {
        fid: habit
        for fid, (_, habit) in (
            await foods_with_habits_by_id(db, household_id, {food.id for food in candidates})
        ).items()
    }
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
        habit = habits.get(food.id)
        resolved_pack = pack_size(food, habit)
        matches.append(
            {
                "food_id": str(food.id),
                "name_de": food.name_de,
                "name_en": food.name_en,
                "counted_by": "piece" if resolved_pack is not None else "pack",
                "pack_size": resolved_pack,
                "status": status,
                "total_units": sum(lot.units for lot in food_lots),
                "min_quantity": habit.min_quantity if habit is not None else 1,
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


def _select_lot(
    lots: list[Lot],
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


def _missing_stock_payload(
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


async def _resolve_stocked_food(
    db: AsyncSession,
    household_id: UUID,
    lots: list[Lot],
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
        return None, _missing_stock_payload(error="not_in_stock", food=exact, query=query)
    return ordered[0], None


async def _shopping_diff_added(
    db: AsyncSession,
    household_id: UUID,
    before: list[Any],
    after: list[Any],
) -> list[dict[str, Any]]:
    before_by_key = {(e.food_id, e.text, e.variant): e for e in before}
    after_food_ids = {e.food_id for e in after if e.food_id is not None}
    foods = await foods_by_id(db, household_id, after_food_ids)
    added: list[dict[str, Any]] = []
    for entry in after:
        if entry.checked_at is not None:
            continue
        prev = before_by_key.get((entry.food_id, entry.text, entry.variant))
        prev_qty = prev.quantity if prev is not None and prev.checked_at is None else 0
        if entry.quantity > prev_qty:
            food = foods.get(entry.food_id) if entry.food_id is not None else None
            added.append(
                {
                    "id": str(entry.id),
                    "food_id": str(entry.food_id) if entry.food_id is not None else None,
                    "name_de": food.name_de if food else None,
                    "name_en": food.name_en if food else None,
                    "variant": entry.variant,
                    "text": entry.text,
                    "previous_quantity": prev_qty,
                    "quantity": entry.quantity,
                    "auto": entry.auto,
                }
            )
    return added


async def _consume_item(
    db: AsyncSession, household_id: UUID, user_id: UUID, data: ConsumeItemInput
) -> dict[str, Any]:
    query = clean_opt_str(data.query)
    if data.food_id is None and query is None:
        raise ToolInputError("Provide either 'food_id' or 'query'")

    ctx = await load_household_context(db, household_id)
    lots = await load_lots(db, household_id)
    target_food, err = await _resolve_stocked_food(db, household_id, lots, data.food_id, query)
    if err is not None or target_food is None:
        return tool_result(err or {"error": "not_in_stock"}, is_error=True)

    lot = _select_lot(
        lots,
        target_food.id,
        location_id=data.location_id,
        expires_on=data.expires_on,
        variant=data.variant,
    )
    if lot is None:
        return tool_result(
            _missing_stock_payload(error="lot_not_found", food=target_food, query=query),
            is_error=True,
        )

    units_to_use = data.units if data.units is not None else (0 if data.level is not None else 1)
    now = datetime.now().astimezone()
    commands: list[Command] = []
    if units_to_use > 0:
        commands.append(UseUp(id=uuid4(), occurred_at=now, lot=lot.key, units=units_to_use))
    remaining = max(0, lot.units - units_to_use)
    new_level: Level | None = lot.level if remaining > 0 else None
    if data.level is not None and remaining > 0:
        commands.append(SetLevel(id=uuid4(), occurred_at=now, lot=lot.key, level=data.level))
        new_level = data.level

    results = await run_commands(db, household_id, user_id, commands, source="mcp")
    if any(r.status == "rejected" for r in results):
        rejected = next(r for r in results if r.status == "rejected")
        return tool_result({"error": rejected.reason or "rejected"}, is_error=True)

    shopping_after = await load_shopping(db, household_id)
    on_shopping = any(
        entry.food_id == target_food.id and entry.checked_at is None for entry in shopping_after
    )
    location = ctx.locations.get(lot.location_id)
    consumed = min(lot.units, units_to_use)
    return tool_result(
        {
            "status": results[0].status,
            "event_id": str(commands[0].id),
            "food_id": str(target_food.id),
            "name_de": target_food.name_de,
            "name_en": target_food.name_en,
            "variant": lot.variant,
            "location_id": str(lot.location_id),
            "location_name": location.name if location else None,
            "expires_on": lot.expires_on.isoformat() if lot.expires_on else None,
            "consumed_units": consumed,
            "remaining_units": remaining,
            "level": new_level,
            "removed": remaining == 0,
            "on_shopping_list": on_shopping,
        }
    )


async def _reduce_inventory(
    db: AsyncSession, household_id: UUID, user_id: UUID, data: ReduceInventoryInput
) -> dict[str, Any]:
    for idx, entry in enumerate(data.items):
        if entry.food_id is None and clean_opt_str(entry.query) is None:
            raise ToolInputError(f"items[{idx}] must provide 'food_id' or 'query'")

    ctx = await load_household_context(db, household_id)
    await lock_household(db, household_id)
    lots = await load_lots(db, household_id)
    shopping_before = await load_shopping(db, household_id)

    now = datetime.now().astimezone()
    working_units: dict[Any, int] = {lot.key: lot.units for lot in lots}
    working_levels: dict[Any, Level] = {lot.key: lot.level for lot in lots}

    commands: list[Command] = []
    planned: list[tuple[dict[str, Any], list[int]]] = []

    for idx, entry in enumerate(data.items):
        query = clean_opt_str(entry.query)
        active_lots = [lot for lot in lots if working_units.get(lot.key, 0) > 0]
        target_food, err = await _resolve_stocked_food(
            db, household_id, active_lots, entry.food_id, query
        )
        if err is not None or target_food is None:
            planned.append(({"index": idx, "status": "error", **(err or {})}, []))
            continue

        lot = _select_lot(
            active_lots,
            target_food.id,
            location_id=entry.location_id,
            expires_on=entry.expires_on,
            variant=entry.variant,
        )
        if lot is None:
            planned.append(
                (
                    {
                        "index": idx,
                        "status": "error",
                        **_missing_stock_payload(
                            error="lot_not_found", food=target_food, query=query
                        ),
                    },
                    [],
                )
            )
            continue

        current_units = working_units[lot.key]
        units_to_use = (
            entry.units if entry.units is not None else (0 if entry.level is not None else 1)
        )
        cmd_indices: list[int] = []
        if units_to_use > 0:
            cmd_indices.append(len(commands))
            commands.append(UseUp(id=uuid4(), occurred_at=now, lot=lot.key, units=units_to_use))
        consumed = min(current_units, units_to_use)
        remaining = max(0, current_units - units_to_use)
        working_units[lot.key] = remaining

        new_level: Level | None = working_levels[lot.key] if remaining > 0 else None
        if entry.level is not None and remaining > 0:
            cmd_indices.append(len(commands))
            commands.append(SetLevel(id=uuid4(), occurred_at=now, lot=lot.key, level=entry.level))
            working_levels[lot.key] = entry.level
            new_level = entry.level

        location = ctx.locations.get(lot.location_id)
        planned.append(
            (
                {
                    "index": idx,
                    "status": "removed" if remaining == 0 else "reduced",
                    "food_id": str(target_food.id),
                    "name_de": target_food.name_de,
                    "name_en": target_food.name_en,
                    "variant": lot.variant,
                    "location_id": str(lot.location_id),
                    "location_name": location.name if location else None,
                    "expires_on": lot.expires_on.isoformat() if lot.expires_on else None,
                    "consumed_units": consumed,
                    "remaining_units": remaining,
                    "level": new_level,
                    "removed": remaining == 0,
                },
                cmd_indices,
            )
        )

    cmd_results = (
        await run_commands(db, household_id, user_id, commands, source="mcp") if commands else []
    )
    results_out: list[dict[str, Any]] = []
    updated_count = 0
    for payload, cmd_indices in planned:
        if cmd_indices:
            rejected = next(
                (cmd_results[i] for i in cmd_indices if cmd_results[i].status == "rejected"), None
            )
            if rejected is not None:
                payload = {
                    "index": payload["index"],
                    "status": "error",
                    "error": rejected.reason or "rejected",
                    "food_id": payload["food_id"],
                }
            else:
                updated_count += 1
        results_out.append(payload)

    shopping_after = await load_shopping(db, household_id)
    shopping_list_added = await _shopping_diff_added(
        db, household_id, shopping_before, shopping_after
    )
    missing_from_inventory = [
        item for item in results_out if item.get("error") in ("not_in_stock", "lot_not_found")
    ]
    return tool_result(
        {
            "household": ctx.household.name,
            "updated_count": updated_count,
            "total_requested": len(data.items),
            "results": results_out,
            "missing_from_inventory": missing_from_inventory,
            "shopping_list_added": shopping_list_added,
        },
        is_error=updated_count == 0,
    )


async def _set_min_quantity(
    db: AsyncSession, household_id: UUID, user_id: UUID, data: SetMinQuantityInput
) -> dict[str, Any]:
    query = clean_opt_str(data.query)
    if data.food_id is None and query is None:
        raise ToolInputError("Provide either 'food_id' or 'query'")

    target_food: Food | None = None
    if data.food_id is not None:
        target_food = (await foods_by_id(db, household_id, {data.food_id})).get(data.food_id)
        if target_food is None:
            return tool_result(
                {"error": "food_not_found", "food_id": str(data.food_id)}, is_error=True
            )
    else:
        assert query is not None
        exact, candidates = await find_exact_food(db, household_id, query, limit=5)
        if exact is None:
            return tool_result(
                {
                    "status": "needs_match",
                    "error": "no_exact_match",
                    "query": query,
                    "suggestions": [
                        {
                            "food_id": str(food.id),
                            "name_de": food.name_de,
                            "name_en": food.name_en,
                            "variants": food.variants,
                        }
                        for food in candidates
                    ],
                },
                is_error=True,
            )
        target_food = exact

    habit_before = await db.get(FoodHabit, (household_id, target_food.id))
    previous_min = habit_before.min_quantity if habit_before is not None else 1
    shopping_before = await load_shopping(db, household_id)

    now = datetime.now().astimezone()
    cmd = SetMinQuantity(
        id=uuid4(),
        occurred_at=now,
        food_id=target_food.id,
        min_quantity=data.min_quantity,
    )
    results = await run_commands(db, household_id, user_id, [cmd], source="mcp")
    result = results[0]
    if result.status == "rejected":
        return tool_result({"error": result.reason or "rejected"}, is_error=True)

    lots = await load_lots(db, household_id)
    in_stock_units = sum(
        counted_units(lot.units, lot.level) for lot in lots if lot.food_id == target_food.id
    )
    shopping_after = await load_shopping(db, household_id)
    added = await _shopping_diff_added(db, household_id, shopping_before, shopping_after)
    current_entry = next(
        (
            e
            for e in shopping_after
            if e.food_id == target_food.id and e.variant is None and e.checked_at is None
        ),
        None,
    )
    return tool_result(
        {
            "status": result.status,
            "event_id": str(cmd.id),
            "food_id": str(target_food.id),
            "name_de": target_food.name_de,
            "name_en": target_food.name_en,
            "previous_min_quantity": previous_min,
            "min_quantity": data.min_quantity,
            "in_stock_units": in_stock_units,
            "auto_added_to_shopping_list": len(added) > 0,
            "shopping_list_quantity": current_entry.quantity if current_entry is not None else 0,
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
        "Mark one or more units of a stocked item as eaten/used, or lower an opened container's "
        "remaining fill level (`level`: 'half' or 'low'), via Speis's event log (updates rescued "
        "stats and auto-restocks the shopping list if below minimum). For pack-counted items with "
        "an unspecified count (`counted_by='pack'`, e.g. onions, potatoes, cartons), ask the user "
        "about the remaining fill status before booking them out. If the item is not in Speis, "
        "ask the user if they want to add it and how full it is ('full', 'half', or 'low')."
    ),
    input_type=ConsumeItemInput,
    handler=_consume_item,
)

REDUCE_INVENTORY_SPEC = ToolSpec(
    name="reduce_inventory",
    description=(
        "Book out multiple ingredients from inventory in one atomic call (e.g. after cooking a "
        "suggested recipe). For each item, pass `units` to remove finished items directly or "
        "`level` ('half' / 'low') to reduce how much is left in an opened container. For "
        "pack-counted items with an unspecified count (`counted_by='pack'`, e.g. onions, bags, "
        "cartons), ask the user about the remaining fill status before booking them out. If any "
        "items are returned in `missing_from_inventory` (`not_in_stock` / `lot_not_found`), reply "
        "and ask the user if they want to add them to Speis and how full they are ('full', "
        "'half', or 'low'). Automatically restocks the shopping list for any item that drops "
        "below its minimum quantity and returns `shopping_list_added`."
    ),
    input_type=ReduceInventoryInput,
    handler=_reduce_inventory,
)

SET_MIN_QUANTITY_SPEC = ToolSpec(
    name="set_min_quantity",
    description=(
        "Set the household's minimum quantity to keep at home for a food (0 disables automatic "
        "restocking; >= 1 sets the target minimum and immediately auto-adds any shortfall to the "
        "shopping list via Speis's event log)."
    ),
    input_type=SetMinQuantityInput,
    handler=_set_min_quantity,
)
