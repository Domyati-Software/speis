"""Food catalog, category, shelf-life, and link management MCP tools."""

from datetime import datetime
from typing import Annotated, Any
from uuid import UUID, uuid4

from msgspec import Meta, Struct
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import Food, FoodCategory
from speis.domain import FoodName, LocationName
from speis.foods.catalog import built_in_categories
from speis.mcp.context import (
    clean_opt_str,
    load_household_context,
    resolve_food_ref,
    resolve_location,
)
from speis.mcp.registry import ToolInputError, ToolSpec, tool_result
from speis.stock.apply import MAX_UNITS
from speis.stock.commands import (
    Command,
    DeleteFood,
    ForgetLink,
    ForgetShelfLife,
    LinkSource,
    ReceiptText,
    RenameFood,
    SetFoodIcon,
    SetMinQuantity,
    SetPackSize,
    SetShelfLife,
)
from speis.stock.service import run_commands


class ListCategoriesInput(Struct, forbid_unknown_fields=True, kw_only=True):
    pass


class UpdateFoodInput(Struct, forbid_unknown_fields=True, kw_only=True):
    food_id: Annotated[UUID, Meta(description="Exact Speis food UUID (preferred).")] | None = None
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
    name: Annotated[FoodName, Meta(description="New display name (custom foods only).")] | None = (
        None
    )
    pack_size: (
        Annotated[
            int,
            Meta(
                ge=1,
                le=MAX_UNITS,
                description="Pieces per pack for piece-counted custom foods.",
            ),
        ]
        | None
    ) = None
    clear_pack_size: Annotated[
        bool, Meta(description="Switch a custom food back to pack/fill-level counting.")
    ] = False
    icon: Annotated[str, Meta(min_length=1, max_length=60, description="Food icon key.")] | None = (
        None
    )
    clear_icon: Annotated[bool, Meta(description="Restore the food's default icon.")] = False
    min_quantity: (
        Annotated[
            int,
            Meta(
                ge=0,
                le=MAX_UNITS,
                description="Minimum units to keep at home (0 disables auto-restock).",
            ),
        ]
        | None
    ) = None
    location_id: (
        Annotated[
            UUID,
            Meta(description="Storage location UUID when setting or forgetting shelf life."),
        ]
        | None
    ) = None
    location_name: (
        Annotated[
            LocationName,
            Meta(
                description=(
                    "Storage location name (case-insensitive) when setting or forgetting "
                    "shelf life."
                )
            ),
        ]
        | None
    ) = None
    shelf_life_days: (
        Annotated[
            int,
            Meta(
                ge=1,
                le=3650,
                description="Fix shelf life in days for this food in the chosen location.",
            ),
        ]
        | None
    ) = None
    clear_shelf_life: Annotated[
        bool,
        Meta(description="Clear the fixed shelf-life override for this food in the location."),
    ] = False
    forget_learned_shelf_life: Annotated[
        bool,
        Meta(description="Forget learned shelf lives for this food in the location."),
    ] = False


class DeleteFoodInput(Struct, forbid_unknown_fields=True, kw_only=True):
    food_id: Annotated[UUID, Meta(description="UUID of the household custom food to delete.")]
    replacement_id: (
        Annotated[
            UUID,
            Meta(
                description=(
                    "Optional catalog or custom food UUID to migrate existing lots, recipes, "
                    "and shopping entries to before deleting."
                )
            ),
        ]
        | None
    ) = None


class ForgetLinkInput(Struct, forbid_unknown_fields=True, kw_only=True):
    source: Annotated[
        LinkSource, Meta(description="Link type to forget: 'barcode' or 'receipt_line'.")
    ]
    key: Annotated[
        ReceiptText, Meta(description="The barcode string or normalized receipt line text.")
    ]


async def _list_categories(
    db: AsyncSession, household_id: UUID, _user_id: UUID, _data: ListCategoriesInput
) -> dict[str, Any]:
    ctx = await load_household_context(db, household_id)
    custom_cats = list(
        await db.scalars(
            select(FoodCategory)
            .where(FoodCategory.household_id == household_id)
            .order_by(FoodCategory.name)
        )
    )
    categories: list[dict[str, Any]] = [
        {
            "key": key,
            "name_de": cat.name.de,
            "name_en": cat.name.en,
            "custom": False,
            "location_kind": cat.location,
            "date_kind": cat.date_kind,
        }
        for key, cat in built_in_categories().items()
    ]
    categories.extend(
        {
            "key": cat.key,
            "name_de": cat.name,
            "name_en": cat.name,
            "custom": True,
            "location_kind": "pantry",
            "date_kind": "best_before",
        }
        for cat in custom_cats
    )
    return tool_result(
        {
            "household": ctx.household.name,
            "count": len(categories),
            "categories": categories,
        }
    )


async def _update_food(
    db: AsyncSession, household_id: UUID, user_id: UUID, data: UpdateFoodInput
) -> dict[str, Any]:
    query = clean_opt_str(data.query)
    if data.food_id is None and query is None:
        raise ToolInputError("Provide either 'food_id' or 'query'")
    new_name = clean_opt_str(data.name)
    if data.name is not None and new_name is None:
        raise ToolInputError("'name' cannot be blank")
    if data.pack_size is not None and data.clear_pack_size:
        raise ToolInputError("Cannot set both 'pack_size' and 'clear_pack_size'")
    if data.icon is not None and data.clear_icon:
        raise ToolInputError("Cannot set both 'icon' and 'clear_icon'")
    if data.shelf_life_days is not None and data.clear_shelf_life:
        raise ToolInputError("Cannot set both 'shelf_life_days' and 'clear_shelf_life'")

    wants_shelf_life = (
        data.shelf_life_days is not None or data.clear_shelf_life or data.forget_learned_shelf_life
    )
    if (
        new_name is None
        and data.pack_size is None
        and not data.clear_pack_size
        and data.icon is None
        and not data.clear_icon
        and data.min_quantity is None
        and not wants_shelf_life
    ):
        raise ToolInputError("Provide at least one field to update on the food")

    ctx = await load_household_context(db, household_id)
    target_food, err = await resolve_food_ref(db, household_id, data.food_id, query)
    if err is not None or target_food is None:
        return tool_result(err or {"error": "food_not_found"}, is_error=True)

    target_loc = None
    if wants_shelf_life:
        if data.location_id is None and clean_opt_str(data.location_name) is None:
            raise ToolInputError(
                "Provide 'location_id' or 'location_name' when updating shelf life"
            )
        target_loc, loc_err = resolve_location(
            ctx.locations, location_id=data.location_id, location_name=data.location_name
        )
        if loc_err is not None or target_loc is None:
            return tool_result(loc_err or {"error": "location_not_found"}, is_error=True)

    now = datetime.now().astimezone()
    commands: list[Command] = []
    actions: list[str] = []

    if new_name is not None:
        commands.append(
            RenameFood(id=uuid4(), occurred_at=now, food_id=target_food.id, name=new_name)
        )
        actions.append("rename_food")
    if data.pack_size is not None or data.clear_pack_size:
        commands.append(
            SetPackSize(
                id=uuid4(),
                occurred_at=now,
                food_id=target_food.id,
                pack_size=None if data.clear_pack_size else data.pack_size,
            )
        )
        actions.append("set_pack_size")
    if data.icon is not None or data.clear_icon:
        commands.append(
            SetFoodIcon(
                id=uuid4(),
                occurred_at=now,
                food_id=target_food.id,
                icon=None if data.clear_icon else clean_opt_str(data.icon),
            )
        )
        actions.append("set_food_icon")
    if data.min_quantity is not None:
        commands.append(
            SetMinQuantity(
                id=uuid4(),
                occurred_at=now,
                food_id=target_food.id,
                min_quantity=data.min_quantity,
            )
        )
        actions.append("set_min_quantity")
    if target_loc is not None:
        if data.forget_learned_shelf_life:
            commands.append(
                ForgetShelfLife(
                    id=uuid4(),
                    occurred_at=now,
                    food_id=target_food.id,
                    location_id=target_loc.id,
                )
            )
            actions.append("forget_shelf_life")
        if data.shelf_life_days is not None or data.clear_shelf_life:
            commands.append(
                SetShelfLife(
                    id=uuid4(),
                    occurred_at=now,
                    food_id=target_food.id,
                    location_id=target_loc.id,
                    days=None if data.clear_shelf_life else data.shelf_life_days,
                )
            )
            actions.append("set_shelf_life")

    results = await run_commands(db, household_id, user_id, commands, source="mcp")
    rejected = next((r for r in results if r.status == "rejected"), None)
    if rejected is not None:
        return tool_result({"error": rejected.reason or "rejected"}, is_error=True)

    refreshed = await db.get_one(Food, target_food.id)
    return tool_result(
        {
            "status": "applied",
            "actions": actions,
            "event_ids": [str(cmd.id) for cmd in commands],
            "food_id": str(refreshed.id),
            "name_de": refreshed.name_de,
            "name_en": refreshed.name_en,
            "pack_size": refreshed.pack_size,
        }
    )


async def _delete_food(
    db: AsyncSession, household_id: UUID, user_id: UUID, data: DeleteFoodInput
) -> dict[str, Any]:
    now = datetime.now().astimezone()
    cmd = DeleteFood(
        id=uuid4(),
        occurred_at=now,
        food_id=data.food_id,
        replacement_id=data.replacement_id,
    )
    results = await run_commands(db, household_id, user_id, [cmd], source="mcp")
    result = results[0]
    if result.status == "rejected":
        return tool_result(
            {"error": result.reason or "rejected", "food_id": str(data.food_id)},
            is_error=True,
        )
    return tool_result(
        {
            "status": result.status,
            "event_id": str(cmd.id),
            "food_id": str(data.food_id),
            "replacement_id": str(data.replacement_id) if data.replacement_id else None,
        }
    )


async def _forget_link(
    db: AsyncSession, household_id: UUID, user_id: UUID, data: ForgetLinkInput
) -> dict[str, Any]:
    key = clean_opt_str(data.key)
    if not key:
        raise ToolInputError("'key' is required")
    now = datetime.now().astimezone()
    cmd = ForgetLink(id=uuid4(), occurred_at=now, source=data.source, key=key)
    results = await run_commands(db, household_id, user_id, [cmd], source="mcp")
    result = results[0]
    if result.status == "rejected":
        return tool_result({"error": result.reason or "rejected"}, is_error=True)
    return tool_result(
        {
            "status": result.status,
            "event_id": str(cmd.id),
            "source": data.source,
            "key": key,
        }
    )


LIST_CATEGORIES_SPEC = ToolSpec(
    name="list_categories",
    description="List all built-in and household custom food categories with their keys and names.",
    input_type=ListCategoriesInput,
    handler=_list_categories,
    read_only=True,
)

UPDATE_FOOD_SPEC = ToolSpec(
    name="update_food",
    description=(
        "Update food settings via Speis's event log: rename a custom food (`name`), change "
        "`pack_size`, set/clear `icon`, update `min_quantity`, or set/clear/forget shelf life "
        "in a storage location."
    ),
    input_type=UpdateFoodInput,
    handler=_update_food,
)

DELETE_FOOD_SPEC = ToolSpec(
    name="delete_food",
    description=(
        "Delete a household custom food, optionally migrating its lots, recipes, and shopping "
        "entries to `replacement_id` first."
    ),
    input_type=DeleteFoodInput,
    handler=_delete_food,
)

FORGET_LINK_SPEC = ToolSpec(
    name="forget_link",
    description=(
        "Forget a previously learned barcode or receipt-line link so future scans or receipts "
        "do not reuse an incorrect food match."
    ),
    input_type=ForgetLinkInput,
    handler=_forget_link,
)
