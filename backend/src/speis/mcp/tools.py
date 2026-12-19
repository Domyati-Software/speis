"""Public facade registering all Speis MCP tools in canonical order."""

from collections.abc import Mapping
from typing import Any
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from speis.mcp.registry import UnknownToolError, registry
from speis.mcp.tools_inventory import ADD_TO_INVENTORY_SPEC, CREATE_FOOD_SPEC
from speis.mcp.tools_shopping import (
    ADD_TO_SHOPPING_LIST_SPEC,
    LIST_SHOPPING_LIST_SPEC,
    REMOVE_FROM_SHOPPING_LIST_SPEC,
)
from speis.mcp.tools_stock import (
    CONSUME_ITEM_SPEC,
    LIST_EXPIRING_SOON_SPEC,
    REDUCE_INVENTORY_SPEC,
    SEARCH_STOCK_SPEC,
    SET_MIN_QUANTITY_SPEC,
)

for _spec in (
    LIST_EXPIRING_SOON_SPEC,
    SEARCH_STOCK_SPEC,
    LIST_SHOPPING_LIST_SPEC,
    ADD_TO_SHOPPING_LIST_SPEC,
    REMOVE_FROM_SHOPPING_LIST_SPEC,
    CONSUME_ITEM_SPEC,
    REDUCE_INVENTORY_SPEC,
    SET_MIN_QUANTITY_SPEC,
    ADD_TO_INVENTORY_SPEC,
    CREATE_FOOD_SPEC,
):
    registry.add(_spec)

TOOLS: list[dict[str, Any]] = registry.schemas()


async def call_tool(
    db: AsyncSession,
    household_id: UUID,
    user_id: UUID,
    name: str,
    arguments: Mapping[str, Any],
) -> dict[str, Any]:
    return await registry.call(db, household_id, user_id, name, arguments)


__all__ = ["TOOLS", "UnknownToolError", "call_tool"]
