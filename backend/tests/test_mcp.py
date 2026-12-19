"""Tests for household-scoped MCP tokens and Streamable HTTP / JSON-RPC 2.0 MCP endpoint."""

import base64
import hashlib
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import parse_qs, urlsplit
from uuid import UUID

from litestar.testing import AsyncTestClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import create_async_engine

from speis.config import Settings
from speis.db.models import EventRow
from speis.foods.catalog import built_in_food_id
from tests.conftest import PUBLIC_URL, MakeUser
from tests.stock_helpers import MILK, SALT, Home, command

OATS = str(built_in_food_id("oats"))


async def _create_token(
    client: AsyncTestClient, household_id: str, name: str = "Claude Desktop"
) -> dict[str, Any]:
    response = await client.post(
        f"/api/households/{household_id}/mcp-tokens",
        json={"name": name},
    )
    assert response.status_code == 201, response.text
    return response.json()


async def _rpc(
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


async def test_mcp_auth_and_protocol_handshake(make_user: MakeUser, client: AsyncTestClient):
    alice = await make_user("Alice")
    home = await Home.of(alice)
    created = await _create_token(alice, home.id, "Claude")
    token = created["token"]
    assert token.startswith("speis_mcp_")
    assert created["token_prefix"] == token[:16]
    assert created["mcp_url"] == f"{PUBLIC_URL}/api/mcp"

    # Listing tokens never exposes the plaintext secret.
    listed = await alice.get(f"/api/households/{home.id}/mcp-tokens")
    assert listed.status_code == 200
    body = listed.json()
    assert body["mcp_url"] == f"{PUBLIC_URL}/api/mcp"
    assert len(body["tokens"]) == 1
    assert "token" not in body["tokens"][0]
    assert body["tokens"][0]["token_prefix"] == created["token_prefix"]
    assert body["tokens"][0]["last_used_at"] is None

    # Missing, malformed, or unknown tokens are rejected with 401 + WWW-Authenticate.
    for bad_header in [None, "Basic abc", "Bearer wrong_prefix", "Bearer speis_mcp_invalid"]:
        hdrs = {"Authorization": bad_header} if bad_header else {}
        res = await client.post(
            "/api/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "ping"}, headers=hdrs
        )
        assert res.status_code == 401
        assert "Bearer" in res.headers.get("www-authenticate", "")

    # Unauthenticated GET/DELETE -> 401; authenticated -> 405 Method Not Allowed.
    assert (await client.get("/api/mcp")).status_code == 401
    assert (await client.delete("/api/mcp")).status_code == 401
    auth_hdr = {"Authorization": f"Bearer {token}"}
    assert (await client.get("/api/mcp", headers=auth_hdr)).status_code == 405
    assert (await client.delete("/api/mcp", headers=auth_hdr)).status_code == 405

    # Works even from a foreign Origin (MCP clients do not send Speis's origin).
    init_res = await _rpc(
        client,
        token,
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {"protocolVersion": "2025-03-26", "capabilities": {}},
        },
        headers={"Origin": "https://claude.ai"},
    )
    assert init_res.status_code == 200
    init_body = init_res.json()
    assert init_body["jsonrpc"] == "2.0"
    assert init_body["id"] == 1
    assert init_body["result"]["protocolVersion"] == "2025-03-26"
    assert init_body["result"]["serverInfo"]["name"] == "speis"
    assert "tools" in init_body["result"]["capabilities"]

    # Notification without `id` -> 202 Accepted.
    notif_res = await _rpc(client, token, {"jsonrpc": "2.0", "method": "notifications/initialized"})
    assert notif_res.status_code == 202

    # Ping and tools/list.
    init_2025_06 = await _rpc(
        client,
        token,
        {
            "jsonrpc": "2.0",
            "id": "v2",
            "method": "initialize",
            "params": {"protocolVersion": "2025-06-18", "capabilities": {}},
        },
    )
    assert init_2025_06.json()["result"]["protocolVersion"] == "2025-06-18"

    ping_res = await _rpc(client, token, {"jsonrpc": "2.0", "id": "p1", "method": "ping"})
    assert ping_res.status_code == 200
    assert ping_res.json()["result"] == {}

    tools_res = await _rpc(client, token, {"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
    assert tools_res.status_code == 200
    tool_names = [t["name"] for t in tools_res.json()["result"]["tools"]]
    assert tool_names == [
        "list_expiring_soon",
        "search_stock",
        "list_shopping_list",
        "add_to_shopping_list",
        "remove_from_shopping_list",
        "consume_item",
        "add_to_inventory",
        "create_food",
    ]

    # Error handling: invalid JSON, unknown method, unknown tool.
    bad_json = await client.post(
        "/api/mcp", content=b"{not-json", headers={**auth_hdr, "Content-Type": "application/json"}
    )
    assert bad_json.status_code == 400
    assert bad_json.json()["error"]["code"] == -32700

    unknown_method = await _rpc(client, token, {"jsonrpc": "2.0", "id": 3, "method": "nope"})
    assert unknown_method.json()["error"]["code"] == -32601

    unknown_tool = await _rpc(
        client,
        token,
        {"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "drop_table"}},
    )
    assert unknown_tool.json()["error"]["code"] == -32602

    # last_used_at is recorded after use.
    listed_after = (await alice.get(f"/api/households/{home.id}/mcp-tokens")).json()
    assert listed_after["tokens"][0]["last_used_at"] is not None


async def test_mcp_token_revocation_and_member_cascade(
    make_user: MakeUser, client: AsyncTestClient
):
    owner = await make_user("Owner")
    member = await make_user("Member")
    home = await Home.of(owner)
    invite = (await owner.post(f"/api/households/{home.id}/invites")).json()
    assert (await member.post(f"/api/invites/{invite['code']}/accept")).status_code == 201

    # A member can create, list, and revoke tokens in their household.
    member_tok = await _create_token(member, home.id, "Member ChatGPT")
    ping_ok = await _rpc(client, member_tok["token"], {"jsonrpc": "2.0", "id": 1, "method": "ping"})
    assert ping_ok.status_code == 200

    # Revoking immediately invalidates the token.
    del_res = await member.delete(f"/api/households/{home.id}/mcp-tokens/{member_tok['id']}")
    assert del_res.status_code == 204
    assert (
        await _rpc(client, member_tok["token"], {"jsonrpc": "2.0", "id": 2, "method": "ping"})
    ).status_code == 401
    # Revoking an already-revoked token returns 404.
    assert (
        await member.delete(f"/api/households/{home.id}/mcp-tokens/{member_tok['id']}")
    ).status_code == 404

    # Removing a member cascades and invalidates any active tokens they created.
    member_tok_2 = await _create_token(member, home.id, "Member Phone")
    member_id = (await member.get("/api/me")).json()["id"]
    assert (await owner.delete(f"/api/households/{home.id}/members/{member_id}")).status_code == 204
    assert (
        await _rpc(client, member_tok_2["token"], {"jsonrpc": "2.0", "id": 3, "method": "ping"})
    ).status_code == 401


async def test_mcp_household_scoping_isolation(make_user: MakeUser, client: AsyncTestClient):
    today = datetime.now(UTC).date()
    soon = (today + timedelta(days=2)).isoformat()

    alice = await make_user("Alice")
    bob = await make_user("Bob")
    alice_home = await Home.of(alice)
    bob_home = await Home.of(bob)

    # Non-member cannot access another household's token endpoints.
    assert (await bob.get(f"/api/households/{alice_home.id}/mcp-tokens")).status_code == 404
    assert (
        await bob.post(f"/api/households/{alice_home.id}/mcp-tokens", json={"name": "Sneaky"})
    ).status_code == 404

    await alice_home.send(
        command(
            "add",
            food_id=MILK,
            location_id=alice_home.fridge,
            expires_on=soon,
            date_kind="use_by",
            units=2,
        ),
        command("shopping_add", text="Alice Secret Bread", quantity=1),
    )
    await bob_home.send(
        command(
            "add",
            food_id=SALT,
            location_id=bob_home.pantry,
            expires_on=soon,
            date_kind="best_before",
            units=1,
        ),
        command("shopping_add", text="Bob Secret Coffee", quantity=1),
    )

    alice_token = (await _create_token(alice, alice_home.id))["token"]
    bob_token = (await _create_token(bob, bob_home.id))["token"]

    # Alice sees only Milk and Alice's shopping list.
    alice_exp = await _rpc(
        client,
        alice_token,
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": "list_expiring_soon", "arguments": {"days": 7}},
        },
    )
    alice_items = alice_exp.json()["result"]["structuredContent"]["items"]
    assert [item["food_id"] for item in alice_items] == [MILK]

    alice_shop = await _rpc(
        client,
        alice_token,
        {
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": {"name": "list_shopping_list", "arguments": {}},
        },
    )
    assert [i["text"] for i in alice_shop.json()["result"]["structuredContent"]["items"]] == [
        "Alice Secret Bread"
    ]

    # Bob's token cannot consume Alice's milk.
    bob_consume_milk = await _rpc(
        client,
        bob_token,
        {
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {"name": "consume_item", "arguments": {"food_id": MILK}},
        },
    )
    assert bob_consume_milk.json()["result"]["isError"] is True
    assert (await alice_home.lots())[0]["units"] == 2


async def test_mcp_tools_end_to_end(
    make_user: MakeUser, client: AsyncTestClient, settings: Settings
):
    today = datetime.now(UTC).date()
    overdue_day = (today - timedelta(days=2)).isoformat()
    soon_day = (today + timedelta(days=3)).isoformat()
    later_day = (today + timedelta(days=20)).isoformat()

    alice = await make_user("Alice")
    home = await Home.of(alice)
    await home.send(
        command(
            "add",
            food_id=MILK,
            location_id=home.fridge,
            expires_on=overdue_day,
            date_kind="use_by",
            units=1,
        ),
        command(
            "add",
            food_id=MILK,
            location_id=home.fridge,
            expires_on=soon_day,
            date_kind="best_before",
            units=2,
        ),
        command(
            "add",
            food_id=SALT,
            location_id=home.pantry,
            expires_on=later_day,
            date_kind="best_before",
            units=1,
        ),
    )
    token = (await _create_token(alice, home.id))["token"]

    # 1. list_expiring_soon (with and without overdue)
    exp_all = (
        await _rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {"name": "list_expiring_soon", "arguments": {"days": 7}},
            },
        )
    ).json()["result"]["structuredContent"]
    assert exp_all["count"] == 2
    assert [i["expires_on"] for i in exp_all["items"]] == [overdue_day, soon_day]
    assert exp_all["items"][0]["overdue"] is True
    assert exp_all["items"][1]["overdue"] is False

    exp_no_overdue = (
        await _rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": "list_expiring_soon",
                    "arguments": {"days": 7, "include_overdue": False},
                },
            },
        )
    ).json()["result"]["structuredContent"]
    assert [i["expires_on"] for i in exp_no_overdue["items"]] == [soon_day]

    # 2. search_stock (English & German)
    milk_search = (
        await _rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {"name": "search_stock", "arguments": {"query": "milk"}},
            },
        )
    ).json()["result"]["structuredContent"]
    top_milk = milk_search["matches"][0]
    assert top_milk["food_id"] == MILK
    assert top_milk["status"] == "yes"
    assert top_milk["total_units"] == 3

    oats_search = (
        await _rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {"name": "search_stock", "arguments": {"query": "Haferflocken"}},
            },
        )
    ).json()["result"]["structuredContent"]
    assert oats_search["matches"][0]["food_id"] == OATS
    assert oats_search["matches"][0]["status"] == "no"

    # 3. add_to_shopping_list (catalog match + free text)
    add_oats = (
        await _rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": {
                    "name": "add_to_shopping_list",
                    "arguments": {"item": "Haferflocken", "quantity": 2},
                },
            },
        )
    ).json()["result"]["structuredContent"]
    assert add_oats["status"] == "applied"
    assert add_oats["food_id"] == OATS
    assert add_oats["quantity_added"] == 2

    add_free = (
        await _rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 6,
                "method": "tools/call",
                "params": {
                    "name": "add_to_shopping_list",
                    "arguments": {"item": "Parchment paper"},
                },
            },
        )
    ).json()["result"]["structuredContent"]
    assert add_free["food_id"] is None
    assert add_free["text"] == "Parchment paper"

    # 4. list_shopping_list
    shopping_res = (
        await _rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 7,
                "method": "tools/call",
                "params": {"name": "list_shopping_list", "arguments": {}},
            },
        )
    ).json()["result"]["structuredContent"]
    assert shopping_res["count"] == 2
    assert {i["food_id"] or i["text"] for i in shopping_res["items"]} == {
        OATS,
        "Parchment paper",
    }

    # 5. consume_item (consumes earliest-expiring Milk lot first via event log)
    consume_res = (
        await _rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 8,
                "method": "tools/call",
                "params": {"name": "consume_item", "arguments": {"query": "milk", "units": 1}},
            },
        )
    ).json()["result"]["structuredContent"]
    assert consume_res["status"] == "applied"
    assert consume_res["food_id"] == MILK
    assert consume_res["expires_on"] == overdue_day
    assert consume_res["consumed_units"] == 1
    assert consume_res["remaining_units"] == 0

    # Remaining milk lot is the later one (2 units).
    milk_lots = [lot for lot in await home.lots() if lot["food_id"] == MILK]
    assert len(milk_lots) == 1
    assert milk_lots[0]["expires_on"] == soon_day
    assert milk_lots[0]["units"] == 2

    # Consuming all remaining salt (min_quantity=1) auto-restocks it on the shopping list.
    consume_salt = (
        await _rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 9,
                "method": "tools/call",
                "params": {"name": "consume_item", "arguments": {"food_id": SALT, "units": 1}},
            },
        )
    ).json()["result"]["structuredContent"]
    assert consume_salt["on_shopping_list"] is True

    # Invalid arguments return tool-level isError=True rather than crashing.
    bad_args = (
        await _rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 10,
                "method": "tools/call",
                "params": {"name": "list_expiring_soon", "arguments": {"days": -1}},
            },
        )
    ).json()["result"]
    assert bad_args["isError"] is True

    # Events written by MCP are tagged with source="mcp" in the event log.
    engine = create_async_engine(settings.database_url)
    try:
        async with engine.connect() as conn:
            sources = list(
                await conn.scalars(
                    select(EventRow.source).where(
                        EventRow.household_id == UUID(home.id),
                        EventRow.id.in_(
                            [
                                UUID(add_oats["event_id"]),
                                UUID(consume_res["event_id"]),
                            ]
                        ),
                    )
                )
            )
        assert sources == ["mcp", "mcp"]
    finally:
        await engine.dispose()


async def test_mcp_oauth_discovery_dcr_and_pkce_flow(make_user: MakeUser, client: AsyncTestClient):
    # 1. RFC 9728 Protected Resource Metadata & RFC 8414 Authorization Server Metadata.
    prm = await client.get("/.well-known/oauth-protected-resource")
    assert prm.status_code == 200
    assert prm.json()["resource"] == f"{PUBLIC_URL}/api/mcp"
    assert prm.json()["authorization_servers"] == [PUBLIC_URL]

    prm_mcp = await client.get("/.well-known/oauth-protected-resource/api/mcp")
    assert prm_mcp.status_code == 200
    assert prm_mcp.json() == prm.json()

    asm = await client.get("/.well-known/oauth-authorization-server")
    assert asm.status_code == 200
    asm_body = asm.json()
    assert asm_body["issuer"] == PUBLIC_URL
    assert asm_body["authorization_endpoint"] == f"{PUBLIC_URL}/oauth/authorize"
    assert asm_body["token_endpoint"] == f"{PUBLIC_URL}/api/oauth/token"
    assert asm_body["registration_endpoint"] == f"{PUBLIC_URL}/api/oauth/register"
    assert "S256" in asm_body["code_challenge_methods_supported"]

    # 401 on /api/mcp advertises resource_metadata for automatic OAuth discovery.
    unauth = await client.post("/api/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "ping"})
    assert unauth.status_code == 401
    assert (
        f'resource_metadata="{PUBLIC_URL}/.well-known/oauth-protected-resource"'
        in unauth.headers["www-authenticate"]
    )

    # 2. RFC 7591 Dynamic Client Registration rejects unsafe redirect URIs.
    bad_dcr = await client.post(
        "/api/oauth/register",
        json={"client_name": "Evil", "redirect_uris": ["http://evil.example/cb"]},
    )
    assert bad_dcr.status_code == 400
    assert bad_dcr.json()["error"] == "invalid_redirect_uri"

    # Public PKCE client registration succeeds (both https and localhost http allowed).
    redirect_uri = "https://claude.ai/api/mcp/auth_callback"
    dcr = await client.post(
        "/api/oauth/register",
        json={
            "client_name": "Claude",
            "redirect_uris": [redirect_uri, "http://127.0.0.1:4321/cb"],
            "token_endpoint_auth_method": "none",
        },
        headers={"Origin": "https://claude.ai"},
    )
    assert dcr.status_code == 201, dcr.text
    reg = dcr.json()
    client_id = reg["client_id"]
    assert client_id.startswith("speis_client_")
    assert reg["client_name"] == "Claude"
    assert "client_secret" not in reg

    # 3. Signed-in household member previews and approves the authorization request.
    alice = await make_user("Alice")
    bob = await make_user("Bob")
    alice_home = await Home.of(alice)
    bob_home = await Home.of(bob)

    preview = await alice.get(
        f"/api/oauth/clients/{client_id}", params={"redirect_uri": redirect_uri}
    )
    assert preview.status_code == 200
    assert preview.json()["client_name"] == "Claude"

    # Unregistered redirect_uri is rejected.
    assert (
        await alice.get(
            f"/api/oauth/clients/{client_id}",
            params={"redirect_uri": "https://other.example/cb"},
        )
    ).status_code == 400

    verifier = "speis-pkce-verifier-with-sufficient-entropy-0123456789"
    challenge = (
        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest())
        .rstrip(b"=")
        .decode("ascii")
    )

    # Alice cannot authorize access to Bob's household.
    assert (
        await alice.post(
            "/api/oauth/authorize",
            json={
                "client_id": client_id,
                "redirect_uri": redirect_uri,
                "household_id": bob_home.id,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
            },
        )
    ).status_code == 404

    approve = await alice.post(
        "/api/oauth/authorize",
        json={
            "client_id": client_id,
            "redirect_uri": redirect_uri,
            "household_id": alice_home.id,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "state": "xyz-state",
        },
    )
    assert approve.status_code == 200, approve.text
    redirect_to = approve.json()["redirect_to"]
    parsed = urlsplit(redirect_to)
    assert f"{parsed.scheme}://{parsed.netloc}{parsed.path}" == redirect_uri
    qs = parse_qs(parsed.query)
    assert qs["state"] == ["xyz-state"]
    auth_code = qs["code"][0]

    # 4. Wrong PKCE verifier fails and consumes the single-use code.
    bad_exchange = await client.post(
        "/api/oauth/token",
        data={
            "grant_type": "authorization_code",
            "code": auth_code,
            "client_id": client_id,
            "redirect_uri": redirect_uri,
            "code_verifier": "wrong-verifier-value-that-does-not-match-challenge",
        },
    )
    assert bad_exchange.status_code == 400
    assert bad_exchange.json()["error"] == "invalid_grant"

    # Reusing the same code after failed attempt also fails.
    replay = await client.post(
        "/api/oauth/token",
        data={
            "grant_type": "authorization_code",
            "code": auth_code,
            "client_id": client_id,
            "redirect_uri": redirect_uri,
            "code_verifier": verifier,
        },
    )
    assert replay.status_code == 400

    # 5. Fresh authorization code exchanges cleanly for a household-scoped MCP Bearer token.
    approve2 = await alice.post(
        "/api/oauth/authorize",
        json={
            "client_id": client_id,
            "redirect_uri": redirect_uri,
            "household_id": alice_home.id,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
        },
    )
    auth_code_2 = parse_qs(urlsplit(approve2.json()["redirect_to"]).query)["code"][0]

    token_res = await client.post(
        "/api/oauth/token",
        data={
            "grant_type": "authorization_code",
            "code": auth_code_2,
            "client_id": client_id,
            "redirect_uri": redirect_uri,
            "code_verifier": verifier,
        },
    )
    assert token_res.status_code == 200, token_res.text
    token_body = token_res.json()
    assert token_body["token_type"] == "Bearer"
    access_token = token_body["access_token"]
    assert access_token.startswith("speis_mcp_")

    # The minted token works on /api/mcp and appears in Alice's active MCP tokens list.
    ping_res = await _rpc(client, access_token, {"jsonrpc": "2.0", "id": 1, "method": "ping"})
    assert ping_res.status_code == 200
    listed = (await alice.get(f"/api/households/{alice_home.id}/mcp-tokens")).json()["tokens"]
    assert len(listed) == 1
    assert listed[0]["name"] == "Claude"

    # Confidential client (client_secret_post) requires matching client_secret.
    conf_dcr = await client.post(
        "/api/oauth/register",
        json={
            "client_name": "ChatGPT",
            "redirect_uris": [redirect_uri],
            "token_endpoint_auth_method": "client_secret_post",
        },
    )
    assert conf_dcr.status_code == 201
    conf_reg = conf_dcr.json()
    assert conf_reg["client_secret"].startswith("speis_secret_")

    approve3 = await alice.post(
        "/api/oauth/authorize",
        json={
            "client_id": conf_reg["client_id"],
            "redirect_uri": redirect_uri,
            "household_id": alice_home.id,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
        },
    )
    auth_code_3 = parse_qs(urlsplit(approve3.json()["redirect_to"]).query)["code"][0]

    # Missing secret -> 401 invalid_client.
    no_secret = await client.post(
        "/api/oauth/token",
        data={
            "grant_type": "authorization_code",
            "code": auth_code_3,
            "client_id": conf_reg["client_id"],
            "redirect_uri": redirect_uri,
            "code_verifier": verifier,
        },
    )
    assert no_secret.status_code == 401
    assert no_secret.json()["error"] == "invalid_client"

    # Valid secret -> 200 OK.
    with_secret = await client.post(
        "/api/oauth/token",
        data={
            "grant_type": "authorization_code",
            "code": auth_code_3,
            "client_id": conf_reg["client_id"],
            "client_secret": conf_reg["client_secret"],
            "redirect_uri": redirect_uri,
            "code_verifier": verifier,
        },
    )
    assert with_secret.status_code == 200
    assert with_secret.json()["access_token"].startswith("speis_mcp_")

    # Confidential client (client_secret_basic) authenticates via HTTP Basic header.
    basic_dcr = await client.post(
        "/api/oauth/register",
        json={
            "client_name": "Orca MCP",
            "redirect_uris": ["http://127.0.0.1:4321/cb"],
            "token_endpoint_auth_method": "client_secret_basic",
        },
    )
    assert basic_dcr.status_code == 201
    basic_reg = basic_dcr.json()
    approve4 = await alice.post(
        "/api/oauth/authorize",
        json={
            "client_id": basic_reg["client_id"],
            "redirect_uri": "http://127.0.0.1:4321/cb",
            "household_id": alice_home.id,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
        },
    )
    auth_code_4 = parse_qs(urlsplit(approve4.json()["redirect_to"]).query)["code"][0]

    # Missing Basic header -> 401 invalid_client.
    no_basic = await client.post(
        "/api/oauth/token",
        data={
            "grant_type": "authorization_code",
            "code": auth_code_4,
            "client_id": basic_reg["client_id"],
            "redirect_uri": "http://127.0.0.1:4321/cb",
            "code_verifier": verifier,
        },
    )
    assert no_basic.status_code == 401
    assert no_basic.json()["error"] == "invalid_client"

    # Valid Basic header (even without client_id in form body) -> 200 OK.
    basic_token = base64.b64encode(
        f"{basic_reg['client_id']}:{basic_reg['client_secret']}".encode()
    ).decode("ascii")
    with_basic = await client.post(
        "/api/oauth/token",
        headers={"Authorization": f"Basic {basic_token}"},
        data={
            "grant_type": "authorization_code",
            "code": auth_code_4,
            "redirect_uri": "http://127.0.0.1:4321/cb",
            "code_verifier": verifier,
        },
    )
    assert with_basic.status_code == 200
    assert with_basic.json()["access_token"].startswith("speis_mcp_")


async def test_mcp_add_to_inventory_and_teaches_intelligence(
    make_user: MakeUser, client: AsyncTestClient
):
    today = datetime.now(UTC).date()
    printed_expiry = (today + timedelta(days=9)).isoformat()

    alice = await make_user("Alice")
    home = await Home.of(alice)
    # Put Milk on the shopping list first so we verify unpacking fulfils it.
    await home.send(command("shopping_add", food_id=MILK, quantity=2))
    token = (await _create_token(alice, home.id, "Claude Vision"))["token"]

    # Batch unpack: one item with printed date, barcode, receipt line & price; one with predicted
    # expiry; one ambiguous query returning catalog suggestions.
    res = await _rpc(
        client,
        token,
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {
                "name": "add_to_inventory",
                "arguments": {
                    "items": [
                        {
                            "food_id": MILK,
                            "units": 2,
                            "variant": "3,5 %",
                            "expires_on": printed_expiry,
                            "unit_price_cents": 119,
                            "barcode": "4388844022911",
                            "receipt_text": "JA! H-VOLLMILCH 3,5%",
                            "store": "rewe",
                        },
                        {
                            "query": "Haferflocken",
                            "units": 1,
                        },
                        {
                            "query": "xyz_unknown_thing_999",
                            "units": 1,
                        },
                    ]
                },
            },
        },
    )
    assert res.status_code == 200
    body = res.json()["result"]
    assert body["isError"] is False
    sc = body["structuredContent"]
    assert sc["added_count"] == 2
    assert sc["total_requested"] == 3

    milk_out, oats_out, unknown_out = sc["results"]
    assert milk_out["status"] == "applied"
    assert milk_out["food_id"] == MILK
    assert milk_out["expires_on"] == printed_expiry
    assert milk_out["estimated"] is False
    assert milk_out["learned_barcode"] is True
    assert milk_out["learned_receipt_line"] is True
    assert milk_out["learned_price"] is True

    assert oats_out["status"] == "applied"
    assert oats_out["food_id"] == OATS
    assert oats_out["estimated"] is True
    assert oats_out["expires_on"] is not None

    assert unknown_out["status"] == "needs_match"
    assert isinstance(unknown_out["suggestions"], list)

    # Stock has both lots and shopping list for Milk was fulfilled.
    lots = await home.lots()
    assert {lot["food_id"] for lot in lots} == {MILK, OATS}
    assert await home.shopping() == []

    # Speis Intelligence ("What Speis remembers") learned both the barcode and the receipt line!
    barcodes = (await alice.get(f"/api/households/{home.id}/barcodes")).json()
    assert any(b["barcode"] == "4388844022911" and b["food_id"] == MILK for b in barcodes)

    receipt_links = (await alice.get(f"/api/households/{home.id}/receipts/links")).json()
    assert any(
        link["food_id"] == MILK and link["store"] == "rewe" and link["picked"] is True
        for link in receipt_links
    )


async def test_mcp_create_custom_food_and_category_and_batch_limit(
    make_user: MakeUser, client: AsyncTestClient
):
    alice = await make_user("Alice")
    home = await Home.of(alice)
    token = (await _create_token(alice, home.id, "Gemini Vision"))["token"]

    # 1. Inline create_if_missing in add_to_inventory creates a new custom category + custom food.
    res = await _rpc(
        client,
        token,
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {
                "name": "add_to_inventory",
                "arguments": {
                    "items": [
                        {
                            "query": "Gochujang Paste",
                            "units": 1,
                            "location_kind": "fridge",
                            "create_if_missing": True,
                            "category": "Korean Pantry",
                            "receipt_text": "GOCHUJANG PASTE 500G",
                            "store": "rewe",
                        },
                        {
                            "query": "Doenjang Paste",
                            "units": 1,
                            "location_kind": "fridge",
                            "create_if_missing": True,
                            "category": "Korean Pantry",
                        },
                    ]
                },
            },
        },
    )
    assert res.status_code == 200
    sc = res.json()["result"]["structuredContent"]
    assert sc["added_count"] == 2
    first, second = sc["results"]
    assert first["created_food"] is True
    assert first["created_category"] is True
    assert first["learned_receipt_line"] is True
    assert second["created_food"] is True
    # Second item reuses the custom category instead of creating a duplicate.
    assert second["created_category"] is False

    # 2. Dedicated create_food tool resolves built-in categories by German/English name too.
    cf = (
        await _rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": "create_food",
                    "arguments": {
                        "name": "Burrata di Bufala",
                        "category": "Käse",
                        "location_kind": "fridge",
                        "date_kind": "use_by",
                    },
                },
            },
        )
    ).json()["result"]["structuredContent"]
    assert cf["status"] == "applied"
    assert cf["category"] == "cheese"
    assert cf["created_category"] is False

    # Custom foods and custom category appear in the household's catalog.
    catalog = await home.foods()
    assert any(c["name"]["de"] == "Korean Pantry" for c in catalog["categories"])
    assert any(f["id"] == cf["food_id"] and f["custom"] is True for f in catalog["foods"])

    # 3. Up to 300 items accepted on one receipt; 301 rejected cleanly.
    too_many = (
        await _rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": "add_to_inventory",
                    "arguments": {"items": [{"food_id": MILK, "units": 1}] * 301},
                },
            },
        )
    ).json()["result"]
    assert too_many["isError"] is True

    # Schema advertises maxItems=300.
    tools = (await _rpc(client, token, {"jsonrpc": "2.0", "id": 4, "method": "tools/list"})).json()[
        "result"
    ]["tools"]
    add_tool = next(t for t in tools if t["name"] == "add_to_inventory")
    assert add_tool["inputSchema"]["properties"]["items"]["maxItems"] == 300


async def test_mcp_receipt_checks_and_removes_from_shopping_list(
    make_user: MakeUser, client: AsyncTestClient
):
    alice = await make_user("Alice")
    home = await Home.of(alice)
    token = (await _create_token(alice, home.id, "Claude"))["token"]

    # Put a catalog food (qty 2), a free-text non-food item, and another free-text item (qty 3)
    # on the shopping list.
    for idx, args in enumerate(
        [
            {"food_id": MILK, "quantity": 2},
            {"item": "Parchment paper", "quantity": 1},
            {"item": "Dish soap", "quantity": 3},
        ],
        start=1,
    ):
        res = await _rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": idx,
                "method": "tools/call",
                "params": {"name": "add_to_shopping_list", "arguments": args},
            },
        )
        assert res.json()["result"]["isError"] is False

    # 1. Unpacking 2 packs of Milk via add_to_inventory auto-removes Milk and reports both
    #    shopping_list_removed and remaining_shopping_list.
    unpack = (
        await _rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 10,
                "method": "tools/call",
                "params": {
                    "name": "add_to_inventory",
                    "arguments": {"items": [{"food_id": MILK, "units": 2}]},
                },
            },
        )
    ).json()["result"]["structuredContent"]
    assert unpack["added_count"] == 1
    assert len(unpack["shopping_list_removed"]) == 1
    removed_milk = unpack["shopping_list_removed"][0]
    assert removed_milk["food_id"] == MILK
    assert removed_milk["previous_quantity"] == 2
    assert removed_milk["remaining_quantity"] == 0
    assert removed_milk["removed"] is True

    remaining_by_text = {e["text"]: e for e in unpack["remaining_shopping_list"]}
    assert set(remaining_by_text) == {"Parchment paper", "Dish soap"}

    # 2. Remove Parchment paper by exact id, reduce Dish soap by 1 via text, and handle not_found.
    paper_id = remaining_by_text["Parchment paper"]["id"]
    rm = (
        await _rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 11,
                "method": "tools/call",
                "params": {
                    "name": "remove_from_shopping_list",
                    "arguments": {
                        "items": [
                            {"id": paper_id},
                            {"item": "dish soap", "quantity": 1},
                            {"item": "Not on list"},
                        ]
                    },
                },
            },
        )
    ).json()["result"]["structuredContent"]
    assert rm["removed_count"] == 1
    assert rm["updated_count"] == 1
    assert [r["status"] for r in rm["results"]] == ["removed", "reduced", "not_found"]
    assert rm["results"][1]["previous_quantity"] == 3
    assert rm["results"][1]["remaining_quantity"] == 2
    assert len(rm["remaining_shopping_list"]) == 1
    assert rm["remaining_shopping_list"][0]["text"] == "Dish soap"
    assert rm["remaining_shopping_list"][0]["quantity"] == 2
