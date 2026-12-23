"""Shared helpers for MCP protocol, OAuth, and tool tests."""

import base64
import hashlib
from typing import Any

from litestar.testing import AsyncTestClient

from speis.foods.catalog import built_in_food_id

OATS = str(built_in_food_id("oats"))


async def create_mcp_token(
    client: AsyncTestClient, household_id: str, name: str = "Claude Desktop"
) -> dict[str, Any]:
    response = await client.post(
        f"/api/households/{household_id}/mcp-tokens",
        json={"name": name},
    )
    assert response.status_code == 201, response.text
    return response.json()


async def mcp_rpc(
    client: AsyncTestClient,
    token: str | None,
    payload: Any,
    *,
    headers: dict[str, str] | None = None,
) -> Any:
    req_headers: dict[str, str] = {}
    if token is not None:
        req_headers["Authorization"] = f"Bearer {token}"
    if headers:
        req_headers.update(headers)
    return await client.post("/api/mcp", json=payload, headers=req_headers)


async def call_tool(
    client: AsyncTestClient, token: str, name: str, arguments: dict[str, Any] | None = None
) -> dict[str, Any]:
    """The result of the tool `name`: its `structuredContent`, and `isError` when it refused."""
    response = await mcp_rpc(
        client,
        token,
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": name, "arguments": arguments or {}},
        },
    )
    assert response.status_code == 200, response.text
    return response.json()["result"]


def pkce_challenge(verifier: str) -> str:
    return (
        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest())
        .rstrip(b"=")
        .decode("ascii")
    )
