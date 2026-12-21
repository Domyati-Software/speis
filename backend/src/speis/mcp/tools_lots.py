"""Lot lifecycle, undo, event history, and impact analytics MCP tools."""

from datetime import date, datetime, timedelta
from typing import Annotated, Any, Literal
from uuid import UUID, uuid4

from msgspec import Meta, Struct, structs
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import Food
from speis.domain import (
    DateKind,
    Level,
    LocationName,
    NormalizesVariant,
    Variant,
    normalize_variant,
)
from speis.foods.predict import resolve, shelf_life_layers
from speis.mcp.context import (
    clean_opt_str,
    foods_by_id,
    foods_with_habits_by_id,
    load_household_context,
    resolve_location,
    resolve_target_lot,
)
from speis.mcp.registry import ToolInputError, ToolSpec, tool_result
from speis.stock.apply import (
    MAX_UNITS,
    Confirm,
    Discard,
    Freeze,
    Gone,
    Open,
    SetExpiry,
    SetFood,
    SetLevel,
    SetVariant,
)
from speis.stock.commands import UNDOABLE, Command, Undo
from speis.stock.routes import ImpactRange, load_events, load_impact, load_stats
from speis.stock.service import run_commands
from speis.stock.storage import load_lots, load_shopping


class DiscardItemInput(NormalizesVariant, Struct, forbid_unknown_fields=True, kw_only=True):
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
        Annotated[UUID, Meta(description="Optional storage location UUID to narrow the lot.")]
        | None
    ) = None
    expires_on: (
        Annotated[date, Meta(description="Optional expiry date (YYYY-MM-DD) to target a lot.")]
        | None
    ) = None
    variant: Annotated[Variant, Meta(description="Optional variety to target a lot.")] | None = None
    units: (
        Annotated[
            int,
            Meta(
                ge=1,
                le=MAX_UNITS,
                description="Number of units to remove (defaults to 1 unless all_units=true).",
            ),
        ]
        | None
    ) = None
    all_units: Annotated[
        bool,
        Meta(description="If true, remove every unit in the matched lot."),
    ] = False
    reason: Annotated[
        Literal["discard", "gone"],
        Meta(
            description=(
                "'discard' records food waste (thrown away); 'gone' removes stock without "
                "counting it as eaten or wasted."
            )
        ),
    ] = "discard"


class FreezeItemInput(NormalizesVariant, Struct, forbid_unknown_fields=True, kw_only=True):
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
    from_location_id: (
        Annotated[UUID, Meta(description="Optional source storage location UUID.")] | None
    ) = None
    expires_on: (
        Annotated[date, Meta(description="Optional source lot expiry date (YYYY-MM-DD).")] | None
    ) = None
    variant: Annotated[Variant, Meta(description="Optional variety to target a lot.")] | None = None
    units: (
        Annotated[
            int,
            Meta(
                ge=1,
                le=MAX_UNITS,
                description="Optional units to freeze (omit to freeze the whole lot).",
            ),
        ]
        | None
    ) = None
    to_location_id: (
        Annotated[
            UUID,
            Meta(description="Optional target freezer location UUID (defaults to first freezer)."),
        ]
        | None
    ) = None
    to_location_name: (
        Annotated[
            LocationName,
            Meta(description="Optional target freezer location name (case-insensitive)."),
        ]
        | None
    ) = None
    frozen_expires_on: (
        Annotated[
            date,
            Meta(
                description=(
                    "Optional new best-before date in the freezer (YYYY-MM-DD). If omitted, "
                    "Speis predicts it from freezer shelf-life rules."
                )
            ),
        ]
        | None
    ) = None


class UpdateLotInput(NormalizesVariant, Struct, forbid_unknown_fields=True, kw_only=True):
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
        Annotated[UUID, Meta(description="Optional storage location UUID to narrow the lot.")]
        | None
    ) = None
    expires_on: (
        Annotated[date, Meta(description="Optional current expiry date to target the lot.")] | None
    ) = None
    variant: Annotated[Variant, Meta(description="Optional current variety to target.")] | None = (
        None
    )
    open: Annotated[bool, Meta(description="Mark one unit in this lot as opened.")] = False
    opened_expires_on: (
        Annotated[
            date,
            Meta(
                description=(
                    "Optional earlier expiry date for the opened unit (splits it off if earlier)."
                )
            ),
        ]
        | None
    ) = None
    confirm: Annotated[
        bool, Meta(description="Confirm this lot is still present (refreshes freshness).")
    ] = False
    level: (
        Annotated[Level, Meta(description="Set remaining fill level ('full'/'half'/'low').")] | None
    ) = None
    new_expires_on: (
        Annotated[date, Meta(description="Set a new expiry date (YYYY-MM-DD) on this lot.")] | None
    ) = None
    clear_expiry: Annotated[
        bool, Meta(description="Clear the lot's expiry date (sets expires_on to null).")
    ] = False
    date_kind: (
        Annotated[
            DateKind,
            Meta(description="Optional date kind ('use_by' or 'best_before') when setting expiry."),
        ]
        | None
    ) = None
    estimated: Annotated[
        bool, Meta(description="Whether new_expires_on is an estimate rather than printed.")
    ] = False
    confirm_date_kind: Annotated[
        bool, Meta(description="Confirm date_kind even when estimated=true.")
    ] = False
    expiry_units: (
        Annotated[
            int,
            Meta(
                ge=1,
                le=MAX_UNITS,
                description="Optional subset of units to apply new_expires_on to.",
            ),
        ]
        | None
    ) = None
    new_variant: (
        Annotated[Variant, Meta(description="Set a new variety/flavor on this lot.")] | None
    ) = None
    clear_variant: Annotated[bool, Meta(description="Clear the lot's variety/flavor.")] = False
    new_food_id: (
        Annotated[
            UUID,
            Meta(description="Reassign this lot to a different food UUID (merges if matching)."),
        ]
        | None
    ) = None
    remove_as_non_food: Annotated[
        bool, Meta(description="Remove this lot from stock because it was not food.")
    ] = False


class UndoEventInput(Struct, forbid_unknown_fields=True, kw_only=True):
    event_id: Annotated[UUID, Meta(description="UUID of the earlier event to undo.")]


class ListEventsInput(Struct, forbid_unknown_fields=True, kw_only=True):
    food_id: (
        Annotated[UUID, Meta(description="Optional food UUID to filter history to one food.")]
        | None
    ) = None
    before: (
        Annotated[UUID, Meta(description="Optional event UUID cursor for pagination.")] | None
    ) = None
    limit: Annotated[int, Meta(ge=1, le=200, description="Maximum number of events to return.")] = (
        25
    )


class GetImpactReportInput(Struct, forbid_unknown_fields=True, kw_only=True):
    range: Annotated[
        ImpactRange,
        Meta(description="Timeframe for the impact report: 'month', '3m', or 'year'."),
    ] = "month"
    month: (
        Annotated[
            date,
            Meta(description="Optional anchor month (YYYY-MM-DD, defaults to current month)."),
        ]
        | None
    ) = None


async def _discard_item(
    db: AsyncSession, household_id: UUID, user_id: UUID, data: DiscardItemInput
) -> dict[str, Any]:
    query = clean_opt_str(data.query)
    if data.food_id is None and query is None:
        raise ToolInputError("Provide either 'food_id' or 'query'")

    ctx = await load_household_context(db, household_id)
    lots = await load_lots(db, household_id)
    target_food, lot, err = await resolve_target_lot(
        db,
        household_id,
        lots,
        food_id=data.food_id,
        query=query,
        location_id=data.location_id,
        expires_on=data.expires_on,
        variant=data.variant,
    )
    if err is not None or target_food is None or lot is None:
        return tool_result(err or {"error": "lot_not_found"}, is_error=True)

    units_to_remove = lot.units if data.all_units else (data.units or 1)
    now = datetime.now().astimezone()
    cmd: Command = (
        Discard(id=uuid4(), occurred_at=now, lot=lot.key, units=units_to_remove)
        if data.reason == "discard"
        else Gone(id=uuid4(), occurred_at=now, lot=lot.key, units=units_to_remove)
    )
    results = await run_commands(db, household_id, user_id, [cmd], source="mcp")
    result = results[0]
    if result.status == "rejected":
        return tool_result({"error": result.reason or "rejected"}, is_error=True)

    shopping_after = await load_shopping(db, household_id)
    on_shopping = any(
        entry.food_id == target_food.id and entry.checked_at is None for entry in shopping_after
    )
    location = ctx.locations.get(lot.location_id)
    removed_units = min(lot.units, units_to_remove)
    remaining = max(0, lot.units - units_to_remove)
    return tool_result(
        {
            "status": result.status,
            "reason": data.reason,
            "event_id": str(cmd.id),
            "food_id": str(target_food.id),
            "name_de": target_food.name_de,
            "name_en": target_food.name_en,
            "variant": lot.variant,
            "location_id": str(lot.location_id),
            "location_name": location.name if location else None,
            "expires_on": lot.expires_on.isoformat() if lot.expires_on else None,
            "removed_units": removed_units,
            "remaining_units": remaining,
            "removed": remaining == 0,
            "on_shopping_list": on_shopping,
        }
    )


async def _freeze_item(
    db: AsyncSession, household_id: UUID, user_id: UUID, data: FreezeItemInput
) -> dict[str, Any]:
    query = clean_opt_str(data.query)
    if data.food_id is None and query is None:
        raise ToolInputError("Provide either 'food_id' or 'query'")

    ctx = await load_household_context(db, household_id)
    if data.to_location_id is not None or clean_opt_str(data.to_location_name) is not None:
        freezer, loc_err = resolve_location(
            ctx.locations, location_id=data.to_location_id, location_name=data.to_location_name
        )
        if loc_err is not None or freezer is None:
            return tool_result(loc_err or {"error": "location_not_found"}, is_error=True)
    else:
        ordered = sorted(ctx.locations.values(), key=lambda loc: loc.sort_order)
        freezer = next((loc for loc in ordered if loc.kind == "freezer"), None)
        if freezer is None:
            return tool_result(
                {
                    "error": "no_freezer_location",
                    "message": "This household has no location with kind='freezer'.",
                },
                is_error=True,
            )

    lots = await load_lots(db, household_id)
    target_food, lot, err = await resolve_target_lot(
        db,
        household_id,
        lots,
        food_id=data.food_id,
        query=query,
        location_id=data.from_location_id,
        expires_on=data.expires_on,
        variant=data.variant,
    )
    if err is not None or target_food is None or lot is None:
        return tool_result(err or {"error": "lot_not_found"}, is_error=True)

    new_expires_on = data.frozen_expires_on
    if new_expires_on is None:
        pair = (await foods_with_habits_by_id(db, household_id, {target_food.id})).get(
            target_food.id
        )
        habit = pair[1] if pair is not None else None
        prediction = resolve(shelf_life_layers(target_food, habit, freezer))
        if prediction is not None:
            new_expires_on = ctx.today + timedelta(days=prediction.days)

    now = datetime.now().astimezone()
    cmd = Freeze(
        id=uuid4(),
        occurred_at=now,
        lot=lot.key,
        to_location_id=freezer.id,
        expires_on=new_expires_on,
        units=data.units,
    )
    results = await run_commands(db, household_id, user_id, [cmd], source="mcp")
    result = results[0]
    if result.status == "rejected":
        return tool_result({"error": result.reason or "rejected"}, is_error=True)

    frozen_units = lot.units if data.units is None else min(lot.units, data.units)
    remaining = lot.units - frozen_units
    from_loc = ctx.locations.get(lot.location_id)
    return tool_result(
        {
            "status": result.status,
            "event_id": str(cmd.id),
            "food_id": str(target_food.id),
            "name_de": target_food.name_de,
            "name_en": target_food.name_en,
            "variant": lot.variant,
            "from_location_id": str(lot.location_id),
            "from_location_name": from_loc.name if from_loc else None,
            "to_location_id": str(freezer.id),
            "to_location_name": freezer.name,
            "frozen_units": frozen_units,
            "remaining_in_source": remaining,
            "expires_on": new_expires_on.isoformat() if new_expires_on else None,
        }
    )


async def _update_lot(
    db: AsyncSession, household_id: UUID, user_id: UUID, data: UpdateLotInput
) -> dict[str, Any]:
    query = clean_opt_str(data.query)
    if data.food_id is None and query is None:
        raise ToolInputError("Provide either 'food_id' or 'query'")
    if data.new_expires_on is not None and data.clear_expiry:
        raise ToolInputError("Cannot set both 'new_expires_on' and 'clear_expiry'")
    if data.new_variant is not None and data.clear_variant:
        raise ToolInputError("Cannot set both 'new_variant' and 'clear_variant'")
    if data.new_food_id is not None and data.remove_as_non_food:
        raise ToolInputError("Cannot set both 'new_food_id' and 'remove_as_non_food'")

    has_action = any(
        (
            data.open,
            data.confirm,
            data.level is not None,
            data.new_expires_on is not None,
            data.clear_expiry,
            data.new_variant is not None,
            data.clear_variant,
            data.new_food_id is not None,
            data.remove_as_non_food,
        )
    )
    if not has_action:
        raise ToolInputError(
            "Provide at least one update action (open, confirm, level, new_expires_on, "
            "clear_expiry, new_variant, clear_variant, new_food_id, or remove_as_non_food)"
        )

    ctx = await load_household_context(db, household_id)
    lots = await load_lots(db, household_id)
    target_food, lot, err = await resolve_target_lot(
        db,
        household_id,
        lots,
        food_id=data.food_id,
        query=query,
        location_id=data.location_id,
        expires_on=data.expires_on,
        variant=data.variant,
    )
    if err is not None or target_food is None or lot is None:
        return tool_result(err or {"error": "lot_not_found"}, is_error=True)

    now = datetime.now().astimezone()
    current_key = lot.key
    commands: list[Command] = []
    actions: list[str] = []

    if data.level is not None:
        commands.append(SetLevel(id=uuid4(), occurred_at=now, lot=current_key, level=data.level))
        actions.append("set_level")
    if data.confirm:
        commands.append(Confirm(id=uuid4(), occurred_at=now, lot=current_key))
        actions.append("confirm")
    if data.open:
        commands.append(
            Open(
                id=uuid4(),
                occurred_at=now,
                lot=current_key,
                opened_expires_on=data.opened_expires_on,
            )
        )
        actions.append("open")
        if (
            data.opened_expires_on is not None
            and lot.units == 1
            and (lot.expires_on is None or data.opened_expires_on < lot.expires_on)
        ):
            current_key = structs.replace(current_key, expires_on=data.opened_expires_on)
    if data.new_expires_on is not None or data.clear_expiry:
        target_expiry = None if data.clear_expiry else data.new_expires_on
        commands.append(
            SetExpiry(
                id=uuid4(),
                occurred_at=now,
                lot=current_key,
                expires_on=target_expiry,
                date_kind=data.date_kind or lot.date_kind,
                estimated=data.estimated,
                confirm_date_kind=data.confirm_date_kind,
                units=data.expiry_units,
            )
        )
        actions.append("set_expiry")
        if data.expiry_units is None or data.expiry_units >= lot.units:
            current_key = structs.replace(current_key, expires_on=target_expiry)
    if data.new_variant is not None or data.clear_variant:
        target_variant = None if data.clear_variant else normalize_variant(data.new_variant)
        commands.append(
            SetVariant(id=uuid4(), occurred_at=now, lot=current_key, variant=target_variant)
        )
        actions.append("set_variant")
        current_key = structs.replace(current_key, variant=target_variant)
    if data.new_food_id is not None or data.remove_as_non_food:
        target_food_id = None if data.remove_as_non_food else data.new_food_id
        commands.append(
            SetFood(id=uuid4(), occurred_at=now, lot=current_key, food_id=target_food_id)
        )
        actions.append("set_food")
        if target_food_id is not None:
            current_key = structs.replace(current_key, food_id=target_food_id)

    results = await run_commands(db, household_id, user_id, commands, source="mcp")
    rejected = next((r for r in results if r.status == "rejected"), None)
    if rejected is not None:
        return tool_result({"error": rejected.reason or "rejected"}, is_error=True)

    display_food: Food | None = None if data.remove_as_non_food else target_food
    if data.new_food_id is not None and not data.remove_as_non_food:
        display_food = (await foods_by_id(db, household_id, {data.new_food_id})).get(
            data.new_food_id
        )

    location = ctx.locations.get(current_key.location_id)
    return tool_result(
        {
            "status": "applied",
            "actions": actions,
            "event_ids": [str(cmd.id) for cmd in commands],
            "food_id": None if data.remove_as_non_food else str(current_key.food_id),
            "name_de": display_food.name_de if display_food is not None else None,
            "name_en": display_food.name_en if display_food is not None else None,
            "location_id": str(current_key.location_id),
            "location_name": location.name if location else None,
            "expires_on": current_key.expires_on.isoformat() if current_key.expires_on else None,
            "variant": current_key.variant,
            "removed": data.remove_as_non_food,
        }
    )


async def _undo_event(
    db: AsyncSession, household_id: UUID, user_id: UUID, data: UndoEventInput
) -> dict[str, Any]:
    now = datetime.now().astimezone()
    cmd = Undo(id=uuid4(), occurred_at=now, event_id=data.event_id)
    results = await run_commands(db, household_id, user_id, [cmd], source="mcp")
    result = results[0]
    if result.status == "rejected":
        return tool_result(
            {"error": result.reason or "rejected", "event_id": str(data.event_id)},
            is_error=True,
        )
    return tool_result(
        {
            "status": result.status,
            "undo_event_id": str(cmd.id),
            "undone_event_id": str(data.event_id),
        }
    )


_INTELLIGENCE_EVENT_KINDS = frozenset(
    {"link_barcode", "link_receipt_text", "forget_link", "set_shelf_life", "forget_shelf_life"}
)


async def _list_events(
    db: AsyncSession, household_id: UUID, _user_id: UUID, data: ListEventsInput
) -> dict[str, Any]:
    ctx = await load_household_context(db, household_id)
    page = await load_events(
        db,
        household_id,
        food_id=data.food_id,
        before=data.before,
        limit=data.limit,
        exclude_kinds=_INTELLIGENCE_EVENT_KINDS,
    )
    foods = await foods_by_id(
        db, household_id, {ev.food_id for ev in page.events if ev.food_id is not None}
    )
    items = [
        {
            "id": str(ev.id),
            "kind": ev.kind,
            "occurred_at": ev.occurred_at.isoformat(),
            "food_id": str(ev.food_id) if ev.food_id is not None else None,
            "name_de": foods[ev.food_id].name_de
            if ev.food_id is not None and ev.food_id in foods
            else None,
            "name_en": foods[ev.food_id].name_en
            if ev.food_id is not None and ev.food_id in foods
            else None,
            "units": ev.units,
            "undone": ev.undone,
            "undoable": (not ev.undone) and ev.kind in UNDOABLE,
        }
        for ev in page.events
    ]
    return tool_result(
        {
            "household": ctx.household.name,
            "count": len(items),
            "next_before": str(page.next_before) if page.next_before is not None else None,
            "events": items,
        }
    )


async def _get_impact_report(
    db: AsyncSession, household_id: UUID, _user_id: UUID, data: GetImpactReportInput
) -> dict[str, Any]:
    ctx = await load_household_context(db, household_id)
    stats = await load_stats(db, household_id)
    impact = await load_impact(db, household_id, period=data.range, month=data.month)

    foods = await foods_by_id(db, household_id, {wasted.food_id for wasted in impact.top_wasted})

    return tool_result(
        {
            "household": ctx.household.name,
            "today": ctx.today.isoformat(),
            "range": impact.range,
            "month": impact.month.isoformat(),
            "stats": {
                "rescued_this_week": stats.rescued_this_week,
                "total_added": stats.total_added,
                "this_month": {
                    "eaten": stats.this_month.eaten,
                    "frozen": stats.this_month.frozen,
                    "thrown_away": stats.this_month.thrown_away,
                },
                "last_month": {
                    "eaten": stats.last_month.eaten,
                    "frozen": stats.last_month.frozen,
                    "thrown_away": stats.last_month.thrown_away,
                },
            },
            "tally": {
                "eaten": impact.tally.eaten,
                "frozen": impact.tally.frozen,
                "thrown_away": impact.tally.thrown_away,
            },
            "rescued_items": impact.rescued_items,
            "months": [
                {
                    "month": m.month.isoformat(),
                    "eaten": m.tally.eaten,
                    "frozen": m.tally.frozen,
                    "thrown_away": m.tally.thrown_away,
                }
                for m in impact.months
            ],
            "top_wasted": [
                {
                    "food_id": str(w.food_id),
                    "name_de": foods[w.food_id].name_de if w.food_id in foods else None,
                    "name_en": foods[w.food_id].name_en if w.food_id in foods else None,
                    "times": w.times,
                    "tip": w.tip,
                    "days": w.days,
                }
                for w in impact.top_wasted
            ],
        }
    )


DISCARD_ITEM_SPEC = ToolSpec(
    name="discard_item",
    description=(
        "Remove spoiled/thrown-away units from a stocked lot (`reason='discard'`, tracked in "
        "waste stats) or mark them as gone without attributing eaten/wasted (`reason='gone'`). "
        "Auto-restocks the shopping list if stock drops below minimum."
    ),
    input_type=DiscardItemInput,
    handler=_discard_item,
)

FREEZE_ITEM_SPEC = ToolSpec(
    name="freeze_item",
    description=(
        "Freeze a stocked lot (or partial `units`) by moving it to a freezer location with a "
        "predicted or explicit best-before date via Speis's event log."
    ),
    input_type=FreezeItemInput,
    handler=_freeze_item,
)

UPDATE_LOT_SPEC = ToolSpec(
    name="update_lot",
    description=(
        "Update an existing stock lot via Speis's event log: mark opened (`open`, optional "
        "`opened_expires_on`), confirm presence (`confirm`), change fill `level`, update or "
        "clear expiry (`new_expires_on` / `clear_expiry`), set/clear `new_variant`, or reassign "
        "the lot to `new_food_id` (or `remove_as_non_food`)."
    ),
    input_type=UpdateLotInput,
    handler=_update_lot,
)

UNDO_EVENT_SPEC = ToolSpec(
    name="undo_event",
    description=(
        "Undo an earlier undoable event by `event_id` (e.g. from a tool response or `list_events`)."
    ),
    input_type=UndoEventInput,
    handler=_undo_event,
)

LIST_EVENTS_SPEC = ToolSpec(
    name="list_events",
    description=(
        "List recent household stock and shopping events (newest first), optionally filtered by "
        "`food_id` and paginated with `before`. Shows which events are undoable."
    ),
    input_type=ListEventsInput,
    handler=_list_events,
    read_only=True,
)

GET_IMPACT_REPORT_SPEC = ToolSpec(
    name="get_impact_report",
    description=(
        "Get household food-saving and waste statistics (eaten, frozen, thrown away tallies, "
        "rescued item counts, monthly trends, and top wasted foods) for a timeframe "
        "('month', '3m', or 'year')."
    ),
    input_type=GetImpactReportInput,
    handler=_get_impact_report,
    read_only=True,
)
