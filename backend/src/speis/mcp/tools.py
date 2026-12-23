"""Public facade registering all Speis MCP tools in canonical order."""

from collections.abc import Mapping
from typing import Any

import msgspec
from sqlalchemy.ext.asyncio import AsyncSession

from speis.mcp.households import McpPrincipal
from speis.mcp.registry import ConnectionToolSpec, UnknownToolError, registry, tool_result
from speis.mcp.tools_foods import (
    DELETE_FOOD_SPEC,
    FORGET_LINK_SPEC,
    LIST_CATEGORIES_SPEC,
    UPDATE_FOOD_SPEC,
)
from speis.mcp.tools_inventory import ADD_TO_INVENTORY_SPEC, CREATE_FOOD_SPEC
from speis.mcp.tools_locations import (
    CREATE_LOCATION_SPEC,
    DELETE_LOCATION_SPEC,
    LIST_LOCATIONS_SPEC,
    MOVE_INVENTORY_SPEC,
    REORDER_LOCATIONS_SPEC,
    UPDATE_LOCATION_SPEC,
)
from speis.mcp.tools_lots import (
    DISCARD_ITEM_SPEC,
    FREEZE_ITEM_SPEC,
    GET_IMPACT_REPORT_SPEC,
    LIST_EVENTS_SPEC,
    UNDO_EVENT_SPEC,
    UPDATE_LOT_SPEC,
)
from speis.mcp.tools_recipes import (
    DELETE_RECIPE_SPEC,
    LIST_RECIPES_SPEC,
    SAVE_RECIPE_SPEC,
)
from speis.mcp.tools_shopping import (
    ADD_TO_SHOPPING_LIST_SPEC,
    LIST_SHOPPING_LIST_SPEC,
    REMOVE_FROM_SHOPPING_LIST_SPEC,
    UPDATE_SHOPPING_ITEM_SPEC,
)
from speis.mcp.tools_stock import (
    CONSUME_ITEM_SPEC,
    LIST_EXPIRING_SOON_SPEC,
    LIST_STOCK_SPEC,
    REDUCE_INVENTORY_SPEC,
    SEARCH_STOCK_SPEC,
    SET_MIN_QUANTITY_SPEC,
)

LIST_HOUSEHOLDS_SPEC = ConnectionToolSpec(
    name="list_households",
    description=(
        "List the Speis households this connection reaches, with id, name, and member count. "
        "Pass an id or exact name as `household` to the other tools. If several are connected "
        "and it is unclear which one the user means, ask."
    ),
    answer=lambda principal: tool_result(
        {
            "count": len(principal.households),
            "households": msgspec.to_builtins(principal.households),
        }
    ),
)

for _spec in (
    LIST_HOUSEHOLDS_SPEC,
    LIST_EXPIRING_SOON_SPEC,
    LIST_STOCK_SPEC,
    SEARCH_STOCK_SPEC,
    LIST_LOCATIONS_SPEC,
    CREATE_LOCATION_SPEC,
    UPDATE_LOCATION_SPEC,
    REORDER_LOCATIONS_SPEC,
    DELETE_LOCATION_SPEC,
    MOVE_INVENTORY_SPEC,
    LIST_SHOPPING_LIST_SPEC,
    ADD_TO_SHOPPING_LIST_SPEC,
    UPDATE_SHOPPING_ITEM_SPEC,
    REMOVE_FROM_SHOPPING_LIST_SPEC,
    CONSUME_ITEM_SPEC,
    REDUCE_INVENTORY_SPEC,
    DISCARD_ITEM_SPEC,
    FREEZE_ITEM_SPEC,
    UPDATE_LOT_SPEC,
    UNDO_EVENT_SPEC,
    LIST_EVENTS_SPEC,
    GET_IMPACT_REPORT_SPEC,
    SET_MIN_QUANTITY_SPEC,
    ADD_TO_INVENTORY_SPEC,
    LIST_CATEGORIES_SPEC,
    CREATE_FOOD_SPEC,
    UPDATE_FOOD_SPEC,
    DELETE_FOOD_SPEC,
    FORGET_LINK_SPEC,
    LIST_RECIPES_SPEC,
    SAVE_RECIPE_SPEC,
    DELETE_RECIPE_SPEC,
):
    registry.add(_spec)

TOOLS: list[dict[str, Any]] = registry.schemas()


async def call_tool(
    db: AsyncSession,
    principal: McpPrincipal,
    name: str,
    arguments: Mapping[str, Any],
) -> dict[str, Any]:
    return await registry.call(db, principal, name, arguments)


__all__ = ["TOOLS", "UnknownToolError", "call_tool"]
