"""Storage location management and inventory move MCP tools."""

from datetime import date, datetime
from typing import Annotated, Any
from uuid import UUID, uuid4

from msgspec import Meta, Struct
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import Location
from speis.domain import LocationKind, LocationName, NormalizesVariant, Variant
from speis.households.service import (
    LocationOperationError,
    create_household_location,
    delete_household_location,
    lock_household,
    reorder_household_locations,
    update_household_location,
)
from speis.mcp.context import (
    MAX_BATCH_ADD,
    clean_opt_str,
    fold_text,
    load_household_context,
    resolve_location,
    resolve_target_lot,
)
from speis.mcp.registry import ToolInputError, ToolSpec, tool_result
from speis.stock.apply import MAX_UNITS, LotKey, Move
from speis.stock.commands import Command
from speis.stock.service import run_commands
from speis.stock.storage import load_lots


class ListLocationsInput(Struct, forbid_unknown_fields=True, kw_only=True):
    pass


class CreateLocationInput(Struct, forbid_unknown_fields=True, kw_only=True):
    name: Annotated[
        LocationName,
        Meta(description="Display name for the storage location (e.g. 'Gewürzregal', 'Keller')."),
    ]
    kind: Annotated[
        LocationKind,
        Meta(
            description=(
                "Storage type ('fridge', 'freezer', 'pantry', or 'other'). Defaults to 'pantry'."
            )
        ),
    ] = "pantry"


class UpdateLocationInput(Struct, forbid_unknown_fields=True, kw_only=True):
    location_id: (
        Annotated[UUID, Meta(description="UUID of the storage location to update.")] | None
    ) = None
    location_name: (
        Annotated[
            LocationName,
            Meta(description="Current name of the storage location (case-insensitive)."),
        ]
        | None
    ) = None
    name: Annotated[LocationName, Meta(description="New display name for the location.")] | None = (
        None
    )
    kind: (
        Annotated[
            LocationKind,
            Meta(description="New storage type ('fridge', 'freezer', 'pantry', or 'other')."),
        ]
        | None
    ) = None


class ReorderLocationsInput(Struct, forbid_unknown_fields=True, kw_only=True):
    location_ids: Annotated[
        list[UUID],
        Meta(
            min_length=1,
            description="All household storage location UUIDs in their desired display order.",
        ),
    ]


class DeleteLocationInput(Struct, forbid_unknown_fields=True, kw_only=True):
    location_id: (
        Annotated[UUID, Meta(description="UUID of the empty storage location to delete.")] | None
    ) = None
    location_name: (
        Annotated[
            LocationName,
            Meta(description="Name of the empty storage location to delete (case-insensitive)."),
        ]
        | None
    ) = None


class MoveItemInput(NormalizesVariant, Struct, forbid_unknown_fields=True, kw_only=True):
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
        Annotated[
            UUID,
            Meta(description="Optional source storage location UUID to narrow which lot to move."),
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
                description="Optional number of units to move (omit to move the entire lot).",
            ),
        ]
        | None
    ) = None
    to_location_id: (
        Annotated[
            UUID,
            Meta(description="Optional per-item destination storage location UUID override."),
        ]
        | None
    ) = None
    to_location_name: (
        Annotated[
            LocationName,
            Meta(
                description=(
                    "Optional per-item destination storage location name override "
                    "(case-insensitive)."
                )
            ),
        ]
        | None
    ) = None


class MoveInventoryInput(Struct, forbid_unknown_fields=True, kw_only=True):
    items: Annotated[
        list[MoveItemInput],
        Meta(
            min_length=1,
            max_length=MAX_BATCH_ADD,
            description="Stocked items/lots to move to a destination storage location.",
        ),
    ]
    to_location_id: (
        Annotated[
            UUID,
            Meta(description="Default destination storage location UUID for all items."),
        ]
        | None
    ) = None
    to_location_name: (
        Annotated[
            LocationName,
            Meta(
                description=(
                    "Default destination storage location name (case-insensitive) for all items."
                )
            ),
        ]
        | None
    ) = None


def _location_summary(loc: Location) -> dict[str, Any]:
    return {
        "id": str(loc.id),
        "name": loc.name,
        "kind": loc.kind,
        "sort_order": loc.sort_order,
    }


async def _list_locations(
    db: AsyncSession, household_id: UUID, _user_id: UUID, _data: ListLocationsInput
) -> dict[str, Any]:
    ctx = await load_household_context(db, household_id)
    lots = await load_lots(db, household_id)
    lot_counts: dict[UUID, int] = {}
    unit_totals: dict[UUID, int] = {}
    for lot in lots:
        if lot.units > 0:
            lot_counts[lot.location_id] = lot_counts.get(lot.location_id, 0) + 1
            unit_totals[lot.location_id] = unit_totals.get(lot.location_id, 0) + lot.units

    ordered = sorted(ctx.locations.values(), key=lambda loc: loc.sort_order)
    locations = [
        {
            **_location_summary(loc),
            "lot_count": lot_counts.get(loc.id, 0),
            "total_units": unit_totals.get(loc.id, 0),
        }
        for loc in ordered
    ]
    return tool_result(
        {
            "household": ctx.household.name,
            "count": len(locations),
            "locations": locations,
        }
    )


async def _create_location(
    db: AsyncSession, household_id: UUID, _user_id: UUID, data: CreateLocationInput
) -> dict[str, Any]:
    name = clean_opt_str(data.name)
    if not name:
        raise ToolInputError("'name' is required")

    await lock_household(db, household_id)
    existing = list(
        await db.scalars(
            select(Location)
            .where(Location.household_id == household_id)
            .order_by(Location.sort_order)
        )
    )
    folded = fold_text(name)
    match = next((loc for loc in existing if fold_text(loc.name) == folded), None)
    if match is not None:
        return tool_result(
            {
                "status": "already_exists",
                "created": False,
                "location": _location_summary(match),
            }
        )

    location = await create_household_location(db, household_id, name=name, kind=data.kind)
    return tool_result(
        {
            "status": "created",
            "created": True,
            "location": _location_summary(location),
        }
    )


async def _update_location(
    db: AsyncSession, household_id: UUID, _user_id: UUID, data: UpdateLocationInput
) -> dict[str, Any]:
    if data.location_id is None and clean_opt_str(data.location_name) is None:
        raise ToolInputError("Provide either 'location_id' or 'location_name'")
    new_name = clean_opt_str(data.name)
    if data.name is not None and new_name is None:
        raise ToolInputError("'name' cannot be blank")
    if new_name is None and data.kind is None:
        raise ToolInputError("Provide at least one of 'name' or 'kind' to update")

    await lock_household(db, household_id)
    ctx = await load_household_context(db, household_id)
    location, err = resolve_location(
        ctx.locations, location_id=data.location_id, location_name=data.location_name
    )
    if err is not None or location is None:
        return tool_result(err or {"error": "location_not_found"}, is_error=True)

    try:
        updated = await update_household_location(
            db, household_id, location.id, name=new_name, kind=data.kind
        )
    except LocationOperationError as op_err:
        return tool_result({"error": op_err.code, "location_id": str(location.id)}, is_error=True)
    return tool_result({"status": "updated", "location": _location_summary(updated)})


async def _reorder_locations(
    db: AsyncSession, household_id: UUID, _user_id: UUID, data: ReorderLocationsInput
) -> dict[str, Any]:
    await lock_household(db, household_id)
    try:
        ordered = await reorder_household_locations(db, household_id, data.location_ids)
    except LocationOperationError as op_err:
        ctx = await load_household_context(db, household_id)
        return tool_result(
            {
                "error": op_err.code,
                "message": "location_ids must contain every household location UUID exactly once.",
                "expected_ids": [
                    str(loc.id)
                    for loc in sorted(ctx.locations.values(), key=lambda loc: loc.sort_order)
                ],
            },
            is_error=True,
        )
    return tool_result(
        {
            "status": "reordered",
            "count": len(ordered),
            "locations": [_location_summary(loc) for loc in ordered],
        }
    )


async def _delete_location(
    db: AsyncSession, household_id: UUID, _user_id: UUID, data: DeleteLocationInput
) -> dict[str, Any]:
    if data.location_id is None and clean_opt_str(data.location_name) is None:
        raise ToolInputError("Provide either 'location_id' or 'location_name'")

    await lock_household(db, household_id)
    ctx = await load_household_context(db, household_id)
    location, err = resolve_location(
        ctx.locations, location_id=data.location_id, location_name=data.location_name
    )
    if err is not None or location is None:
        return tool_result(err or {"error": "location_not_found"}, is_error=True)

    summary = _location_summary(location)
    try:
        await delete_household_location(db, household_id, location.id)
    except LocationOperationError as op_err:
        messages = {
            "location_not_empty": (
                "Move or consume all stocked lots in this location before deleting it."
            ),
            "last_location": "Cannot delete the household's only remaining storage location.",
        }
        payload: dict[str, Any] = {"error": op_err.code, "location_id": str(location.id)}
        if op_err.code in messages:
            payload["message"] = messages[op_err.code]
        return tool_result(payload, is_error=True)
    return tool_result({"status": "deleted", "location": summary})


async def _move_inventory(
    db: AsyncSession, household_id: UUID, user_id: UUID, data: MoveInventoryInput
) -> dict[str, Any]:
    has_default_dest = (
        data.to_location_id is not None or clean_opt_str(data.to_location_name) is not None
    )
    for idx, entry in enumerate(data.items):
        if entry.food_id is None and clean_opt_str(entry.query) is None:
            raise ToolInputError(f"items[{idx}] must provide 'food_id' or 'query'")
        has_item_dest = (
            entry.to_location_id is not None or clean_opt_str(entry.to_location_name) is not None
        )
        if not has_item_dest and not has_default_dest:
            raise ToolInputError(
                f"items[{idx}] must provide 'to_location_id' or 'to_location_name' "
                "(or set a top-level destination)"
            )

    await lock_household(db, household_id)
    ctx = await load_household_context(db, household_id)
    default_target, default_err = resolve_location(
        ctx.locations, location_id=data.to_location_id, location_name=data.to_location_name
    )
    if default_err is not None:
        return tool_result(default_err, is_error=True)

    lots = await load_lots(db, household_id)
    now = datetime.now().astimezone()
    working_units: dict[LotKey, int] = {lot.key: lot.units for lot in lots}

    commands: list[Command] = []
    planned: list[tuple[dict[str, Any], int | None]] = []

    for idx, entry in enumerate(data.items):
        if entry.to_location_id is not None or clean_opt_str(entry.to_location_name) is not None:
            target, dest_err = resolve_location(
                ctx.locations,
                location_id=entry.to_location_id,
                location_name=entry.to_location_name,
            )
            if dest_err is not None or target is None:
                planned.append(
                    (
                        {"index": idx, "status": "error", **(dest_err or {})},
                        None,
                    )
                )
                continue
        else:
            assert default_target is not None
            target = default_target

        query = clean_opt_str(entry.query)
        active_lots = [lot for lot in lots if working_units.get(lot.key, 0) > 0]
        target_food, lot, err = await resolve_target_lot(
            db,
            household_id,
            active_lots,
            food_id=entry.food_id,
            query=query,
            location_id=entry.from_location_id,
            expires_on=entry.expires_on,
            variant=entry.variant,
        )
        if err is not None or target_food is None or lot is None:
            planned.append(({"index": idx, "status": "error", **(err or {})}, None))
            continue

        from_loc = ctx.locations.get(lot.location_id)
        current_units = working_units[lot.key]
        if lot.location_id == target.id:
            planned.append(
                (
                    {
                        "index": idx,
                        "status": "already_in_location",
                        "food_id": str(target_food.id),
                        "name_de": target_food.name_de,
                        "name_en": target_food.name_en,
                        "variant": lot.variant,
                        "from_location_id": str(lot.location_id),
                        "from_location_name": from_loc.name if from_loc else None,
                        "to_location_id": str(target.id),
                        "to_location_name": target.name,
                        "expires_on": lot.expires_on.isoformat() if lot.expires_on else None,
                        "moved_units": 0,
                        "remaining_in_source": current_units,
                    },
                    None,
                )
            )
            continue

        moved_units = current_units if entry.units is None else min(current_units, entry.units)
        remaining = current_units - moved_units
        working_units[lot.key] = remaining

        cmd_idx = len(commands)
        move_cmd = Move(
            id=uuid4(),
            occurred_at=now,
            lot=lot.key,
            to_location_id=target.id,
            units=entry.units,
        )
        commands.append(move_cmd)
        planned.append(
            (
                {
                    "index": idx,
                    "status": "moved",
                    "event_id": str(move_cmd.id),
                    "food_id": str(target_food.id),
                    "name_de": target_food.name_de,
                    "name_en": target_food.name_en,
                    "variant": lot.variant,
                    "from_location_id": str(lot.location_id),
                    "from_location_name": from_loc.name if from_loc else None,
                    "to_location_id": str(target.id),
                    "to_location_name": target.name,
                    "expires_on": lot.expires_on.isoformat() if lot.expires_on else None,
                    "moved_units": moved_units,
                    "remaining_in_source": remaining,
                },
                cmd_idx,
            )
        )

    cmd_results = (
        await run_commands(db, household_id, user_id, commands, source="mcp") if commands else []
    )
    results_out: list[dict[str, Any]] = []
    moved_count = 0
    already_in_location_count = 0
    for payload, cmd_idx in planned:
        if cmd_idx is not None:
            res = cmd_results[cmd_idx]
            if res.status == "rejected":
                payload = {
                    "index": payload["index"],
                    "status": "error",
                    "error": res.reason or "rejected",
                    "food_id": payload["food_id"],
                }
            else:
                moved_count += 1
        elif payload.get("status") == "already_in_location":
            already_in_location_count += 1
        results_out.append(payload)

    return tool_result(
        {
            "household": ctx.household.name,
            "moved_count": moved_count,
            "already_in_location_count": already_in_location_count,
            "total_requested": len(data.items),
            "results": results_out,
        },
        is_error=(moved_count == 0 and already_in_location_count == 0),
    )


LIST_LOCATIONS_SPEC = ToolSpec(
    name="list_locations",
    description=(
        "List all storage locations for this household (ordered by sort_order), including each "
        "location's id, name, kind, active lot_count, and total_units."
    ),
    input_type=ListLocationsInput,
    handler=_list_locations,
    read_only=True,
)

CREATE_LOCATION_SPEC = ToolSpec(
    name="create_location",
    description=(
        "Create a new storage location for this household (e.g. 'Gewürzregal', 'Keller'). "
        "Idempotent: if a location with the same name already exists (case-insensitive), returns "
        "the existing location without creating a duplicate."
    ),
    input_type=CreateLocationInput,
    handler=_create_location,
)

UPDATE_LOCATION_SPEC = ToolSpec(
    name="update_location",
    description=(
        "Rename a household storage location or change its kind "
        "('fridge', 'freezer', 'pantry', or 'other')."
    ),
    input_type=UpdateLocationInput,
    handler=_update_location,
)

REORDER_LOCATIONS_SPEC = ToolSpec(
    name="reorder_locations",
    description="Set the display sort order of all household storage locations.",
    input_type=ReorderLocationsInput,
    handler=_reorder_locations,
)

DELETE_LOCATION_SPEC = ToolSpec(
    name="delete_location",
    description=(
        "Delete an empty household storage location (fails if the location still holds stock "
        "or is the household's last remaining location)."
    ),
    input_type=DeleteLocationInput,
    handler=_delete_location,
)

MOVE_INVENTORY_SPEC = ToolSpec(
    name="move_inventory",
    description=(
        "Move one or more stocked lots (whole lots or partial units) between household storage "
        "locations in one atomic call via Speis's event log (no consumption or shopping-list "
        "side effects). Set a top-level destination (`to_location_id` or `to_location_name`) "
        "and/or per-item overrides. Lots already in the destination location are reported as "
        "`already_in_location`."
    ),
    input_type=MoveInventoryInput,
    handler=_move_inventory,
)
