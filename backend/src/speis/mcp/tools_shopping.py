"""Shopping list MCP tools."""

from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import Annotated, Any
from uuid import UUID, uuid4

from msgspec import Meta, Struct, structs
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import Food
from speis.domain import NormalizesVariant, Variant, normalize_variant
from speis.mcp.context import (
    MAX_BATCH_ADD,
    clean_opt_str,
    find_exact_food,
    fold_text,
    foods_by_id,
    is_exact_food_match,
    load_household_context,
    run_atomic_commands,
    serialize_shopping_entries,
)
from speis.mcp.registry import ToolInputError, ToolSpec, tool_result
from speis.stock.apply import MAX_UNITS
from speis.stock.commands import (
    Command,
    ShoppingAdd,
    ShoppingCheck,
    ShoppingClaim,
    ShoppingRemove,
    ShoppingSetQuantity,
    ShoppingSetVariant,
)
from speis.stock.service import run_commands
from speis.stock.state import ShoppingEntry
from speis.stock.storage import load_shopping


class ListShoppingListInput(Struct, forbid_unknown_fields=True, kw_only=True):
    include_checked: Annotated[
        bool,
        Meta(description="Include items already checked off in the basket."),
    ] = True


class AddToShoppingListInput(NormalizesVariant, Struct, forbid_unknown_fields=True, kw_only=True):
    item: (
        Annotated[
            str,
            Meta(
                min_length=1,
                max_length=80,
                description="Food name or free-text item (e.g. 'oats', 'Haferflocken').",
            ),
        ]
        | None
    ) = None
    food_id: (
        Annotated[
            UUID,
            Meta(description="Exact Speis food UUID from search_stock or list_expiring_soon."),
        ]
        | None
    ) = None
    variant: (
        Annotated[
            Variant,
            Meta(description="Optional variety or flavor (e.g. '3,5 %', 'Schoko')."),
        ]
        | None
    ) = None
    quantity: Annotated[
        int,
        Meta(ge=1, le=MAX_UNITS, description="Number of packs/units to add."),
    ] = 1


class RemoveShoppingItemInput(NormalizesVariant, Struct, forbid_unknown_fields=True, kw_only=True):
    id: (
        Annotated[
            UUID,
            Meta(
                description=(
                    "Exact shopping entry UUID from `list_shopping_list` or "
                    "`add_to_inventory`'s `remaining_shopping_list` (preferred)."
                )
            ),
        ]
        | None
    ) = None
    food_id: Annotated[UUID, Meta(description="Catalog food UUID if `id` is omitted.")] | None = (
        None
    )
    item: (
        Annotated[
            str,
            Meta(
                min_length=1,
                max_length=80,
                description=(
                    "Free-text entry or food name to match on the shopping list "
                    "if `id` and `food_id` are omitted."
                ),
            ),
        ]
        | None
    ) = None
    variant: (
        Annotated[Variant, Meta(description="Optional variety to narrow a catalog food match.")]
        | None
    ) = None
    quantity: (
        Annotated[
            int,
            Meta(
                ge=1,
                le=MAX_UNITS,
                description=(
                    "Number of packs bought. If omitted or >= the entry's quantity, removes the "
                    "entry completely; otherwise lowers its remaining quantity."
                ),
            ),
        ]
        | None
    ) = None


class RemoveFromShoppingListInput(Struct, forbid_unknown_fields=True, kw_only=True):
    items: Annotated[
        list[RemoveShoppingItemInput],
        Meta(
            min_length=1,
            max_length=MAX_BATCH_ADD,
            description="Shopping list entries to remove or reduce.",
        ),
    ]


class UpdateShoppingItemInput(NormalizesVariant, Struct, forbid_unknown_fields=True, kw_only=True):
    id: (
        Annotated[UUID, Meta(description="Exact shopping entry UUID from list_shopping_list.")]
        | None
    ) = None
    food_id: Annotated[UUID, Meta(description="Food UUID if `id` is omitted.")] | None = None
    item: (
        Annotated[
            str,
            Meta(
                min_length=1,
                max_length=80,
                description="Free-text entry or food name if `id` and `food_id` are omitted.",
            ),
        ]
        | None
    ) = None
    variant: Annotated[Variant, Meta(description="Current variety to match.")] | None = None
    checked: (
        Annotated[bool, Meta(description="Mark item checked in basket (true) or unchecked.")] | None
    ) = None
    claimed: (
        Annotated[bool, Meta(description="Claim item for a shopping trip (true) or unclaim.")]
        | None
    ) = None
    quantity: (
        Annotated[int, Meta(ge=1, le=MAX_UNITS, description="Set exact quantity to buy.")] | None
    ) = None
    new_variant: (
        Annotated[Variant, Meta(description="Set a new variety/flavor on a food shopping entry.")]
        | None
    ) = None
    clear_variant: Annotated[
        bool, Meta(description="Clear the variety/flavor on a food shopping entry.")
    ] = False


def _pick_by_variant(
    candidates: Sequence[ShoppingEntry], variant: str | None
) -> ShoppingEntry | None:
    exact = next((e for e in candidates if e.variant == variant), None)
    if exact is not None:
        return exact
    if variant is not None:
        return next((e for e in candidates if e.variant is None), None)
    return candidates[0] if len(candidates) == 1 else None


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
        return _pick_by_variant([e for e in entries if e.food_id == food_id], variant)
    if item is not None:
        folded = fold_text(item)
        text_match = next(
            (e for e in entries if e.text is not None and fold_text(e.text) == folded), None
        )
        if text_match is not None:
            return text_match
        food_matches = [
            e
            for e in entries
            if e.food_id is not None
            and (food := foods.get(e.food_id)) is not None
            and is_exact_food_match(food, item)
        ]
        return _pick_by_variant(food_matches, variant)
    return None


async def _list_shopping_list(
    db: AsyncSession, household_id: UUID, _user_id: UUID, data: ListShoppingListInput
) -> dict[str, Any]:
    ctx = await load_household_context(db, household_id)
    shopping = await load_shopping(db, household_id)
    entries = [entry for entry in shopping if data.include_checked or entry.checked_at is None]
    items = await serialize_shopping_entries(db, household_id, entries)
    return tool_result(
        {
            "household": ctx.household.name,
            "count": len(items),
            "items": items,
        }
    )


async def _add_to_shopping_list(
    db: AsyncSession, household_id: UUID, user_id: UUID, data: AddToShoppingListInput
) -> dict[str, Any]:
    item = clean_opt_str(data.item)
    variant = data.variant
    if data.food_id is None and item is None:
        raise ToolInputError("Provide either 'item' or 'food_id'")

    matched_food: Food | None = None
    text_entry: str | None = None

    if data.food_id is not None:
        matched_food = (await foods_by_id(db, household_id, {data.food_id})).get(data.food_id)
        if matched_food is None:
            return tool_result(
                {"error": "food_not_found", "food_id": str(data.food_id)}, is_error=True
            )
    else:
        assert item is not None
        matched_food, _ = await find_exact_food(db, household_id, item, limit=5)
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
        quantity=data.quantity,
    )
    results = await run_commands(db, household_id, user_id, [command], source="mcp")
    result = results[0]
    if result.status == "rejected":
        return tool_result({"error": result.reason or "rejected"}, is_error=True)
    return tool_result(
        {
            "status": result.status,
            "event_id": str(command.id),
            "food_id": str(matched_food.id) if matched_food else None,
            "name_de": matched_food.name_de if matched_food else None,
            "name_en": matched_food.name_en if matched_food else None,
            "text": text_entry,
            "variant": variant,
            "quantity_added": data.quantity,
        }
    )


async def _remove_from_shopping_list(
    db: AsyncSession, household_id: UUID, user_id: UUID, data: RemoveFromShoppingListInput
) -> dict[str, Any]:
    cleaned_items: list[tuple[RemoveShoppingItemInput, str | None]] = []
    for idx, entry in enumerate(data.items):
        item_text = clean_opt_str(entry.item)
        if entry.id is None and entry.food_id is None and item_text is None:
            raise ToolInputError(f"items[{idx}] must provide 'id', 'food_id', or 'item'")
        cleaned_items.append((entry, item_text))

    ctx = await load_household_context(db, household_id)
    shopping = await load_shopping(db, household_id)
    working: dict[UUID, ShoppingEntry] = {entry.id: entry for entry in shopping}
    foods = await foods_by_id(
        db,
        household_id,
        {entry.food_id for entry in shopping if entry.food_id is not None},
    )

    now = datetime.now().astimezone()
    commands: list[Command] = []
    pending_results: list[tuple[dict[str, Any], int | None]] = []

    for idx, (entry, item_text) in enumerate(cleaned_items):
        matched = _match_shopping_entry(
            list(working.values()),
            foods,
            entry_id=entry.id,
            food_id=entry.food_id,
            item=item_text,
            variant=entry.variant,
        )
        if matched is None:
            pending_results.append(
                (
                    {
                        "index": idx,
                        "status": "not_found",
                        "id": str(entry.id) if entry.id else None,
                        "food_id": str(entry.food_id) if entry.food_id else None,
                        "item": item_text,
                        "variant": entry.variant,
                    },
                    None,
                )
            )
            continue

        food = foods.get(matched.food_id) if matched.food_id is not None else None
        remaining = matched.quantity - entry.quantity if entry.quantity is not None else 0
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
            working[matched.id] = structs.replace(matched, quantity=remaining, auto=False)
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
    for payload, cmd_idx in pending_results:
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

    after_shopping = await load_shopping(db, household_id)
    remaining_list = await serialize_shopping_entries(db, household_id, after_shopping)
    return tool_result(
        {
            "household": ctx.household.name,
            "removed_count": removed_count,
            "updated_count": updated_count,
            "total_requested": len(data.items),
            "results": results_out,
            "remaining_shopping_list": remaining_list,
        }
    )


async def _update_shopping_item(
    db: AsyncSession, household_id: UUID, user_id: UUID, data: UpdateShoppingItemInput
) -> dict[str, Any]:
    item_text = clean_opt_str(data.item)
    if data.id is None and data.food_id is None and item_text is None:
        raise ToolInputError("Provide 'id', 'food_id', or 'item'")
    if data.new_variant is not None and data.clear_variant:
        raise ToolInputError("Cannot set both 'new_variant' and 'clear_variant'")
    cleaned_new_variant = normalize_variant(data.new_variant)
    if data.new_variant is not None and cleaned_new_variant is None:
        raise ToolInputError("'new_variant' cannot be blank; use 'clear_variant=true'")
    if (
        data.checked is None
        and data.claimed is None
        and data.quantity is None
        and data.new_variant is None
        and not data.clear_variant
    ):
        raise ToolInputError(
            "Provide at least one update: checked, claimed, quantity, new_variant, or clear_variant"
        )

    shopping = await load_shopping(db, household_id)
    foods = await foods_by_id(
        db,
        household_id,
        {entry.food_id for entry in shopping if entry.food_id is not None},
    )
    matched = _match_shopping_entry(
        shopping,
        foods,
        entry_id=data.id,
        food_id=data.food_id,
        item=item_text,
        variant=data.variant,
    )
    if matched is None:
        return tool_result({"error": "shopping_item_not_found"}, is_error=True)

    if (data.new_variant is not None or data.clear_variant) and matched.food_id is None:
        raise ToolInputError("Variant can only be changed on catalog food shopping entries")

    now = datetime.now().astimezone()
    current_variant = matched.variant
    commands: list[Command] = []
    actions: list[str] = []

    if data.new_variant is not None or data.clear_variant:
        assert matched.food_id is not None
        target_variant = None if data.clear_variant else cleaned_new_variant
        commands.append(
            ShoppingSetVariant(
                id=uuid4(),
                occurred_at=now,
                food_id=matched.food_id,
                variant=current_variant,
                new_variant=target_variant,
            )
        )
        current_variant = target_variant
        actions.append("set_variant")
    if data.quantity is not None:
        commands.append(
            ShoppingSetQuantity(
                id=uuid4(),
                occurred_at=now,
                food_id=matched.food_id,
                variant=current_variant,
                text=matched.text,
                quantity=data.quantity,
            )
        )
        actions.append("set_quantity")
    if data.claimed is not None:
        commands.append(
            ShoppingClaim(
                id=uuid4(),
                occurred_at=now,
                food_id=matched.food_id,
                variant=current_variant,
                text=matched.text,
                claimed=data.claimed,
            )
        )
        actions.append("claim" if data.claimed else "unclaim")
    if data.checked is not None:
        commands.append(
            ShoppingCheck(
                id=uuid4(),
                occurred_at=now,
                food_id=matched.food_id,
                variant=current_variant,
                text=matched.text,
                checked=data.checked,
            )
        )
        actions.append("check" if data.checked else "uncheck")

    _, cmd_err = await run_atomic_commands(db, household_id, user_id, commands)
    if cmd_err is not None:
        return tool_result(cmd_err, is_error=True)

    return tool_result(
        {
            "status": "applied",
            "actions": actions,
            "event_ids": [str(cmd.id) for cmd in commands],
            "id": str(matched.id),
            "food_id": str(matched.food_id) if matched.food_id else None,
            "text": matched.text,
            "variant": current_variant,
        }
    )


LIST_SHOPPING_LIST_SPEC = ToolSpec(
    name="list_shopping_list",
    description="List items currently on this household's shopping list.",
    input_type=ListShoppingListInput,
    handler=_list_shopping_list,
    read_only=True,
)

ADD_TO_SHOPPING_LIST_SPEC = ToolSpec(
    name="add_to_shopping_list",
    description=(
        "Add a food or free-text item to this household's shopping list via the event log. "
        "Provide either `item` (name) or `food_id`."
    ),
    input_type=AddToShoppingListInput,
    handler=_add_to_shopping_list,
)

REMOVE_FROM_SHOPPING_LIST_SPEC = ToolSpec(
    name="remove_from_shopping_list",
    description=(
        "Remove bought or unneeded items from this household's shopping list (or lower their "
        "quantity) via the event log. After reading a receipt and calling `add_to_inventory`, "
        "inspect `remaining_shopping_list` and call this tool to remove any remaining bought "
        "items (such as non-food household items, free-text entries, or similar "
        "foods/variants)."
    ),
    input_type=RemoveFromShoppingListInput,
    handler=_remove_from_shopping_list,
)

UPDATE_SHOPPING_ITEM_SPEC = ToolSpec(
    name="update_shopping_item",
    description=(
        "Update an existing shopping list entry: check/uncheck it in the basket (`checked`), "
        "claim/unclaim it for a shopping trip (`claimed`), set its `quantity`, or change its "
        "`new_variant`."
    ),
    input_type=UpdateShoppingItemInput,
    handler=_update_shopping_item,
)
