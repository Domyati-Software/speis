"""Streamable HTTP / JSON-RPC 2.0 MCP endpoint for Speis households."""

import json
from typing import Any

from litestar import Controller, Request, Response, delete, get, post
from litestar.datastructures import State
from litestar.di import NamedDependency
from sqlalchemy.ext.asyncio import AsyncSession

from speis.auth.origin import SKIP_ORIGIN_CHECK
from speis.config import Settings
from speis.mcp.households import McpPrincipal
from speis.mcp.oauth import resource_metadata_url
from speis.mcp.tokens import authenticate_mcp_token
from speis.mcp.tools import TOOLS, UnknownToolError, call_tool

SUPPORTED_PROTOCOL_VERSIONS = frozenset({"2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"})
DEFAULT_PROTOCOL_VERSION = "2025-11-25"

SERVER_INSTRUCTIONS = (
    "Speis tracks the food stock, expiry dates, recipes, and shopping list of one or more "
    "households. This connection may reach several of the user's households: list_households "
    "returns them, and every other tool takes an optional `household` (id or exact name). With "
    "one connected household you can leave it out. With several, tools that change something "
    "need `household`, and tools that only read answer for every connected household when you "
    "leave it out, grouped by household and cut to a shared number of rows. Take the household "
    "from what the user said. If it is unclear which one they mean, ask before you change "
    "anything, never guess, and do not assume the last one still applies. Food, location, "
    "recipe, shopping, and event ids belong to the household they were read from, so pass that "
    "same `household` along with them. Say which household an answer is about when several are "
    "connected. The user connects more households in Speis under Speis Intelligence. "
    "Use list_expiring_soon to see what needs to be eaten soon, list_stock to browse stocked "
    "inventory (optionally filtered by category or storage location), search_stock to check "
    "whether a food is at home and look up exact Speis food_ids and min_quantity, "
    "list_locations, create_location, update_location, reorder_locations, delete_location, and "
    "move_inventory to manage storage locations and move stock lots between them, "
    "list_shopping_list, add_to_shopping_list, update_shopping_item "
    "(check/claim/quantity/variant), "
    "and remove_from_shopping_list for groceries, consume_item for a single eaten/reduced item, "
    "reduce_inventory to book out multiple ingredients at once, discard_item for spoiled/gone "
    "stock, freeze_item to move items to a freezer, update_lot to open/confirm/re-date/re-variant/"
    "reassign lots, list_events and undo_event to inspect and undo recent actions, "
    "get_impact_report for food-saving and waste statistics, set_min_quantity to edit minimum "
    "stock levels, list_categories, create_food, update_food, delete_food, and forget_link to "
    "manage custom foods/categories/settings, list_recipes, save_recipe, and delete_recipe for "
    "household recipes, and add_to_inventory (up to 300 items per receipt, with optional "
    "create_if_missing=true) to unpack groceries, food packages, or receipt photos (include "
    "printed expiry dates, barcodes, receipt_text, store, and unit_price_cents when visible so "
    "Speis Intelligence learns them). When you suggest a recipe using household ingredients, "
    "always ask if the user wants to book out the used ingredients with reduce_inventory "
    "(removing finished items via units and lowering partially-used containers via level='half' "
    "or 'low'). For pack-counted items with an unspecified count (counted_by='pack', such as "
    "onions, potatoes, bags, cartons, or jars), ask the user about the remaining fill status "
    "('full', 'half', 'low', or empty) before booking them out instead of assuming the whole pack "
    "is gone. When the user ate or used an item that is not in Speis (or reduce_inventory / "
    "consume_item reports not_in_stock, lot_not_found, or missing_from_inventory), always reply "
    "and ask if they want to add it to Speis and how full it is ('full', 'half', or 'low'), then "
    "call add_to_inventory with the reported level. After reading a receipt and unpacking food "
    "with add_to_inventory, always review "
    "the returned remaining_shopping_list (or call list_shopping_list) and call "
    "remove_from_shopping_list for any remaining bought items on the receipt (such as non-food "
    "household items, free-text entries, or similar foods/variants)."
)


def _unauthorized(settings: Settings) -> Response[dict[str, Any]]:
    meta = resource_metadata_url(settings)
    return Response(
        {"error": "unauthorized", "detail": "Valid Bearer token required"},
        status_code=401,
        headers={"WWW-Authenticate": f'Bearer realm="Speis MCP", resource_metadata="{meta}"'},
    )


def _rpc_ok(rpc_id: Any, result: dict[str, Any]) -> Response[dict[str, Any]]:
    return Response(
        {"jsonrpc": "2.0", "id": rpc_id, "result": result},
        status_code=200,
        media_type="application/json",
    )


def _rpc_error(
    rpc_id: Any, code: int, message: str, *, status_code: int = 200
) -> Response[dict[str, Any]]:
    return Response(
        {"jsonrpc": "2.0", "id": rpc_id, "error": {"code": code, "message": message}},
        status_code=status_code,
        media_type="application/json",
    )


async def _authenticate(
    request: Request[Any, Any, State],
    settings: Settings,
    db: AsyncSession,
) -> McpPrincipal | Response[dict[str, Any]]:
    principal = await authenticate_mcp_token(db, request.headers.get("authorization"))
    return principal if principal is not None else _unauthorized(settings)


class McpController(Controller):
    path = "/mcp"
    include_in_schema = False

    @post("", opt={SKIP_ORIGIN_CHECK: True})
    async def handle_rpc(
        self,
        request: Request[Any, Any, State],
        settings: NamedDependency[Settings],
        db_session: NamedDependency[AsyncSession],
    ) -> Response[Any]:
        auth = await _authenticate(request, settings, db_session)
        if isinstance(auth, Response):
            return auth
        principal = auth

        raw = await request.body()
        try:
            payload = json.loads(raw)
        except (ValueError, UnicodeDecodeError):
            return _rpc_error(None, -32700, "Parse error", status_code=400)

        if not isinstance(payload, dict) or payload.get("jsonrpc") != "2.0":
            return _rpc_error(None, -32600, "Invalid Request", status_code=400)

        method = payload.get("method")
        if not isinstance(method, str) or not method:
            return _rpc_error(payload.get("id"), -32600, "Invalid Request", status_code=400)

        # JSON-RPC notification (no id): acknowledge with 202 Accepted per MCP Streamable HTTP.
        if "id" not in payload:
            return Response(b"", status_code=202)

        rpc_id = payload["id"]
        if isinstance(rpc_id, bool) or (rpc_id is not None and not isinstance(rpc_id, str | int)):
            return _rpc_error(None, -32600, "Invalid Request", status_code=400)

        params = payload.get("params")
        if params is None:
            params = {}
        elif not isinstance(params, dict):
            return _rpc_error(rpc_id, -32602, "Invalid params")

        match method:
            case "initialize":
                requested = params.get("protocolVersion")
                version = (
                    requested
                    if isinstance(requested, str) and requested in SUPPORTED_PROTOCOL_VERSIONS
                    else DEFAULT_PROTOCOL_VERSION
                )
                return _rpc_ok(
                    rpc_id,
                    {
                        "protocolVersion": version,
                        "capabilities": {"tools": {"listChanged": False}},
                        "serverInfo": {
                            "name": "speis",
                            "title": "Speis",
                            "version": "0.1.0",
                            "icons": [
                                {
                                    "src": f"{settings.public_url}/pwa-192x192.png",
                                    "mimeType": "image/png",
                                    "sizes": ["192x192"],
                                }
                            ],
                        },
                        "instructions": SERVER_INSTRUCTIONS,
                    },
                )
            case "ping":
                return _rpc_ok(rpc_id, {})
            case "tools/list":
                return _rpc_ok(rpc_id, {"tools": TOOLS})
            case "tools/call":
                tool_name = params.get("name")
                raw_arguments = params.get("arguments")
                arguments = {} if raw_arguments is None else raw_arguments
                if not isinstance(tool_name, str) or not isinstance(arguments, dict):
                    return _rpc_error(rpc_id, -32602, "Invalid params")
                try:
                    result = await call_tool(
                        db_session,
                        principal,
                        tool_name,
                        arguments,
                    )
                except UnknownToolError:
                    return _rpc_error(rpc_id, -32602, f"Unknown tool: {tool_name}")
                return _rpc_ok(rpc_id, result)
            case _:
                return _rpc_error(rpc_id, -32601, f"Method not found: {method}")

    @get("", opt={SKIP_ORIGIN_CHECK: True})
    async def handle_get(
        self,
        request: Request[Any, Any, State],
        settings: NamedDependency[Settings],
        db_session: NamedDependency[AsyncSession],
    ) -> Response[dict[str, Any]]:
        auth = await _authenticate(request, settings, db_session)
        if isinstance(auth, Response):
            return auth
        return Response(
            {"detail": "Server-initiated SSE streams are not supported; use POST."},
            status_code=405,
            headers={"Allow": "POST"},
        )

    @delete("", status_code=405, opt={SKIP_ORIGIN_CHECK: True})
    async def handle_delete(
        self,
        request: Request[Any, Any, State],
        settings: NamedDependency[Settings],
        db_session: NamedDependency[AsyncSession],
    ) -> Response[dict[str, Any]]:
        auth = await _authenticate(request, settings, db_session)
        if isinstance(auth, Response):
            return auth
        return Response(
            {"detail": "Stateless MCP endpoint has no session to terminate."},
            status_code=405,
            headers={"Allow": "POST"},
        )
